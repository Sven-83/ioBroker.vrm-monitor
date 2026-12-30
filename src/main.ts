/*
 * ioBroker.vrm-monitor - reads a Victron installation from the VRM portal. Switches the inverter/charger only
 * if this is allowed in the settings.
 */
import * as utils from '@iobroker/adapter-core';
import { connect } from 'mqtt';
import { randomBytes } from 'node:crypto';
import { readConfig } from './lib/config';
import { LiveReader } from './lib/live';
import { Notifier, notifyInstance, notifyUsers, type MessageKind } from './lib/notifier';
import { VrmService } from './lib/service';
import { setMode, SwitchError, type Connection, type SwitchProblem } from './lib/switcher';
import { VrmClient, VrmError } from './lib/vrm-client';

/** Longest wait for an answer of the messenger */
const NOTIFY_TIMEOUT_MS = 15_000;
/** Remembers what has been sent */
const NOTIFY_STATE = 'info.notifications';
const MODE_STATE = 'inverter.mode';
const LIVE_REQUEST = 'live.request';
const LIVE_ACTIVE = 'live.active';
/** A display repeats its request while it is open */
const LIVE_MS = 3 * 60_000;
/** Shows what a new switch position causes */
const LIVE_AFTER_SWITCH_MS = 10 * 60_000;

const PROBLEM_TEXT: Record<SwitchProblem, string> = {
    invalid: 'only 1 (charger only), 2 (inverter only), 3 (on) and 4 (off) are possible',
    busy: 'the previous command is still running',
    offline: 'the installation is offline',
    login: 'VRM refused the login or the token may not control the installation',
    network: 'VRM is not reachable',
    noDevice: 'the installation does not answer or has no inverter/charger',
    ambiguous: 'there is more than one inverter/charger',
    locked: 'the device does not allow changing the position',
    timeout: 'no confirmation from the device, its position is unknown',
    aborted: 'the adapter was stopped',
};

class VrmMonitor extends utils.Adapter {
    private client: VrmClient | undefined;
    private service: VrmService | undefined;
    private readonly abort = new AbortController();
    private live: LiveReader | undefined;
    private switching = false;
    private token = '';

    public constructor(options: Partial<utils.AdapterOptions> = {}) {
        super({ ...options, name: 'vrm-monitor' });
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    private async onReady(): Promise<void> {
        await this.setState('info.connection', false, true);
        const config = readConfig(this.config as unknown as Record<string, unknown>);
        if ('problem' in config) {
            this.log.warn(config.problem);
            return;
        }
        const notifier = await this.startNotifier();
        this.client = new VrmClient(config.token, config.idSite);
        this.service = new VrmService(
            {
                ensureObject: async ({ id, obj }) => {
                    if (id === MODE_STATE) {
                        const write = this.config.controlEnabled === true;
                        const common = { ...obj.common, write, role: write ? 'level.mode' : 'value' };
                        await this.extendObject(id, { ...obj, common } as ioBroker.SettableObject);
                        return;
                    }
                    await this.extendObject(id, obj);
                },
                write: async (id, value) => {
                    await this.setState(id, value, true);
                },
                knownStates: async () =>
                    Object.keys(await this.getStatesAsync('*')).map(id => id.slice(this.namespace.length + 1)),
                schedule: (callback, ms) => void this.setTimeout(callback, ms),
                now: () => Date.now(),
                observe: async ({ values, lastUpdate }) => {
                    const number = (id: string): number | undefined => {
                        const value = values.get(id);
                        return typeof value === 'number' ? value : undefined;
                    };
                    const shore = values.get('shore.connected');
                    await notifier?.observe({
                        soc: number('battery.soc'),
                        power: number('battery.power'),
                        timeToGo: number('battery.timeToGo'),
                        shore: typeof shore === 'boolean' ? shore : undefined,
                        lastUpdate,
                    });
                },
                info: text => this.log.info(text),
                warn: text => this.log.warn(text),
            },
            this.client,
            config,
        );
        this.log.info(`Reading the installation every ${config.intervalMs / 60_000} minutes`);
        await this.service.start();
        this.token = config.token;
        await this.startLive(this.client, this.service);
        const allowed = this.config.controlEnabled === true;
        await this.setState('control.enabled', allowed, true);
        if (allowed) {
            await this.subscribeStatesAsync(MODE_STATE);
        }
    }

    private onStateChange(id: string, state: ioBroker.State | null | undefined): void {
        if (state && !state.ack && id === `${this.namespace}.${MODE_STATE}`) {
            void this.switchTo(state.val);
        } else if (state && !state.ack && state.val === true && id === `${this.namespace}.${LIVE_REQUEST}`) {
            this.live?.request(LIVE_MS);
        }
    }

    private async startLive(client: VrmClient, service: VrmService): Promise<void> {
        await this.setState(LIVE_ACTIVE, false, true);
        this.live = new LiveReader({
            access: async () => ({ ...(await client.getAccess()), token: this.token }),
            connect: (url, login) => this.connectBroker(url, login),
            values: list => {
                service.showLive(list).catch(() => this.log.debug('Live values could not be written'));
            },
            active: on => {
                this.setState(LIVE_ACTIVE, on, true).catch(() => undefined);
            },
            setTimer: (callback, ms) => this.setTimeout(callback, ms),
            clearTimer: timer => this.clearTimeout(timer as ioBroker.Timeout | undefined),
            now: () => Date.now(),
            debug: text => this.log.debug(text),
        });
        await this.subscribeStatesAsync(LIVE_REQUEST);
    }

    private connectBroker(url: string, login: { username: string; password: string }): Connection {
        return connect(url, {
            ...login,
            clientId: `iobroker_${randomBytes(6).toString('hex')}`,
            protocolVersion: 4,
            clean: true,
            // never send a command again later
            reconnectPeriod: 0,
            connectTimeout: 15_000,
        });
    }

    /**
     * Command for the switch position; the state gets ack only with the position the device confirmed.
     *
     * @param value - Wanted position
     */
    private async switchTo(value: ioBroker.StateValue): Promise<void> {
        const { client, service } = this;
        if (!client || !service || this.config.controlEnabled !== true) {
            return;
        }
        const own = !this.switching;
        let problem: SwitchProblem | '' = '';
        try {
            if (!own) {
                throw new SwitchError('busy');
            }
            this.switching = true;
            if (!service.isOnline) {
                throw new SwitchError('offline');
            }
            const mode = typeof value === 'number' ? value : NaN;
            const access = { ...(await client.getAccess()), token: this.token };
            const result = await setMode(
                mode,
                access,
                (url, login) => this.connectBroker(url, login),
                this.abort.signal,
            );
            await service.confirmMode(mode);
            this.live?.request(LIVE_AFTER_SWITCH_MS);
            this.log.info(`Switch position ${mode}: ${result === 'switched' ? 'confirmed' : 'was already set'}`);
        } catch (error) {
            problem =
                error instanceof SwitchError
                    ? error.problem
                    : error instanceof VrmError && error.kind === 'auth'
                      ? 'login'
                      : error instanceof VrmError && error.kind === 'aborted'
                        ? 'aborted'
                        : 'network';
        } finally {
            if (own) {
                this.switching = false;
            }
        }
        if (problem === 'aborted') {
            return;
        }
        if (problem) {
            this.log.warn(`Switch position not changed: ${PROBLEM_TEXT[problem]}`);
        }
        try {
            await this.setState('control.error', problem, true);
            if (problem) {
                await service.restoreMode();
            }
        } catch {
            // adapter is stopping
        }
    }

    private async isGerman(): Promise<boolean> {
        return (await this.getForeignObjectAsync('system.config'))?.common?.language === 'de';
    }

    /** Messages, only if they are switched on */
    private async startNotifier(): Promise<Notifier | undefined> {
        const { config } = this;
        if (config.notifyEnabled !== true) {
            return undefined;
        }
        const kinds = new Set<MessageKind>();
        for (const [on, kind] of [
            [config.notifyLow, 'low'],
            [config.notifyCritical, 'critical'],
            [config.notifyContact, 'contact'],
        ] as const) {
            if (on !== false) {
                kinds.add(kind);
            }
        }
        const notifier = new Notifier(
            {
                send: text => this.notify(text, config.notifyInstance, config.notifyUsers),
                read: async () => (await this.getStateAsync(NOTIFY_STATE))?.val,
                write: async value => {
                    await this.setState(NOTIFY_STATE, value, true);
                },
                now: () => Date.now(),
                info: text => this.log.info(text),
                warn: text => this.log.warn(text),
            },
            { kinds, german: await this.isGerman() },
        );
        await notifier.start();
        return notifier;
    }

    /**
     * Sends a message, throws when it did not arrive.
     *
     * @param text - Message
     * @param instanceValue - Messenger instance
     * @param usersValue - Receivers
     */
    private async notify(text: string, instanceValue: unknown, usersValue: unknown): Promise<void> {
        const instance = notifyInstance(instanceValue);
        if (!instance) {
            throw new Error('the instance for messages is not valid (example: telegram.0)');
        }
        if (!(await this.getForeignStateAsync(`system.adapter.${instance}.alive`))?.val) {
            throw new Error(`${instance} is not running`);
        }
        const users = notifyUsers(usersValue);
        for (const user of users.length > 0 ? users : [undefined]) {
            const answer: unknown = await this.sendToAsync(instance, 'send', user ? { text, user } : { text }, {
                timeout: NOTIFY_TIMEOUT_MS,
            });
            if (answer && typeof answer === 'object' && 'error' in answer && answer.error) {
                throw new Error(`${instance}: ${typeof answer.error === 'string' ? answer.error : 'error'}`);
            }
            // telegram answers with the number of messages sent: 0 means it knows no receiver
            if (answer === 0) {
                throw new Error(`${instance} sent the message to nobody`);
            }
        }
    }

    /**
     * Button "send a test message" in the instance settings.
     *
     * @param obj - Message from the admin
     */
    private onMessage(obj: ioBroker.Message): void {
        if (obj?.command !== 'notifyTest' || !obj.callback) {
            return;
        }
        const data = (obj.message ?? {}) as Record<string, unknown>;
        void (async () => {
            try {
                const german = await this.isGerman();
                await this.notify(
                    german
                        ? 'Wohnmobil: Testnachricht. Warnungen zum Akku kommen hier an.'
                        : 'Camper: test message. Battery warnings arrive here.',
                    data.instance,
                    data.users,
                );
                this.sendTo(obj.from, obj.command, { result: german ? 'Gesendet' : 'Sent' }, obj.callback);
            } catch (error) {
                this.sendTo(obj.from, obj.command, { error: (error as Error).message }, obj.callback);
            }
        })();
    }

    private onUnload(callback: () => void): void {
        try {
            this.abort.abort();
            this.live?.stop();
            this.service?.stop();
            this.client?.stop();
        } finally {
            callback();
        }
    }
}

if (require.main !== module) {
    // compact mode
    module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new VrmMonitor(options);
} else {
    (() => new VrmMonitor())();
}
