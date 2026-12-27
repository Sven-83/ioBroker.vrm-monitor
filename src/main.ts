/*
 * ioBroker.vrm-monitor - reads a Victron installation from the VRM portal. Read only: nothing is ever switched.
 */
import * as utils from '@iobroker/adapter-core';
import { readConfig } from './lib/config';
import { Notifier, notifyInstance, notifyUsers, type MessageKind } from './lib/notifier';
import { VrmService } from './lib/service';
import { VrmClient } from './lib/vrm-client';

/** Longest wait for an answer of the messenger */
const NOTIFY_TIMEOUT_MS = 15_000;
/** Remembers what has been sent */
const NOTIFY_STATE = 'info.notifications';

class VrmMonitor extends utils.Adapter {
    private client: VrmClient | undefined;
    private service: VrmService | undefined;

    public constructor(options: Partial<utils.AdapterOptions> = {}) {
        super({ ...options, name: 'vrm-monitor' });
        this.on('ready', this.onReady.bind(this));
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
