/*
 * Sets the switch position of the inverter/charger through the VRM MQTT broker
 * (https://github.com/victronenergy/dbus-flashmq, "Connecting to the VRM MQTT servers").
 * Connects only for one command. The command is sent exactly once and never repeated later: a switch that
 * happens minutes after the tap would be worse than one that does not happen.
 */

/** Switch positions */
export const MODES = [1, 2, 3, 4] as const;

/** Why a command failed (also the text of the state control.error) */
export type SwitchProblem =
    'invalid' | 'busy' | 'offline' | 'login' | 'network' | 'noDevice' | 'ambiguous' | 'locked' | 'timeout' | 'aborted';

/** Failed command */
export class SwitchError extends Error {
    /**
     * @param problem - Reason
     */
    public constructor(public readonly problem: SwitchProblem) {
        super(problem);
        this.name = 'SwitchError';
    }
}

/** The part of the MQTT client used here */
export interface Connection {
    /** Events */
    on(event: 'connect' | 'close', callback: () => void): unknown;
    /** Events */
    on(event: 'error', callback: (error: Error & { code?: unknown }) => void): unknown;
    /** Events */
    on(event: 'message', callback: (topic: string, payload: Uint8Array) => void): unknown;
    /** Subscribes */
    subscribe(topics: string[], callback: (error: Error | null) => void): unknown;
    /** Publishes, never retained */
    publish(topic: string, payload: string, options: { qos: 0; retain: false }): unknown;
    /** Closes the connection */
    end(force?: boolean): unknown;
}

/** Login */
export interface Access {
    /** VRM portal id of the GX device */
    portalId: string;
    /** User name of VRM (e-mail address) */
    user: string;
    /** Access token */
    token: string;
}

/** Opens a connection */
export type Connect = (url: string, options: { username: string; password: string }) => Connection;

/** Waiting times (ms) */
export interface Times {
    /** Connection and current position */
    find: number;
    /** Time for the "may be changed" flag after the position arrived */
    settle: number;
    /** Answer of the device after the command */
    confirm: number;
}

const TIMES: Times = { find: 25_000, settle: 1500, confirm: 20_000 };

/**
 * Address of the broker: the servers are chosen by the portal id.
 *
 * @param portalId - VRM portal id
 */
export function brokerUrl(portalId: string): string {
    const sum = [...portalId.toLowerCase().trim()].reduce((n, c) => n + c.charCodeAt(0), 0);
    return `wss://webmqtt${sum % 128}.victronenergy.com:443/mqtt`;
}

/**
 * Value of a message, undefined when it cannot be read.
 *
 * @param payload - Message
 */
export function valueOf(payload: Uint8Array): unknown {
    try {
        return (JSON.parse(Buffer.from(payload).toString('utf8')) as { value?: unknown } | null)?.value;
    } catch {
        return undefined;
    }
}

/**
 * Sets the position and waits until the device reports it. Sends nothing when it is already set.
 *
 * @param mode - 1 charger only, 2 inverter only, 3 on, 4 off
 * @param access - Login
 * @param connect - Opens the connection
 * @param signal - Ends the command with the adapter
 * @param times - Waiting times, for tests
 */
export function setMode(
    mode: number,
    access: Access,
    connect: Connect,
    signal: AbortSignal,
    times: Times = TIMES,
): Promise<'switched' | 'unchanged'> {
    return new Promise((resolve, reject) => {
        if (!(MODES as readonly number[]).includes(mode)) {
            reject(new SwitchError('invalid'));
            return;
        }
        if (signal.aborted) {
            reject(new SwitchError('aborted'));
            return;
        }
        const id = access.portalId;
        const modes = new Map<string, unknown>();
        const locked = new Set<string>();
        let sentTo: string | undefined;
        let done = false;
        let timer: NodeJS.Timeout | undefined;
        let settle: NodeJS.Timeout | undefined;
        const cleanup: (() => void)[] = [];
        const connection = connect(brokerUrl(id), { username: access.user, password: `Token ${access.token}` });

        const finish = (result: 'switched' | 'unchanged' | SwitchProblem): void => {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(timer);
            clearTimeout(settle);
            cleanup.forEach(f => f());
            connection.end(true);
            if (result === 'switched' || result === 'unchanged') {
                resolve(result);
            } else {
                reject(new SwitchError(result));
            }
        };
        const onAbort = (): void => finish('aborted');
        timer = setTimeout(() => finish(modes.size ? 'timeout' : 'noDevice'), times.find);
        signal.addEventListener('abort', onAbort);
        cleanup.push(() => signal.removeEventListener('abort', onAbort));

        const command = (): void => {
            if (done || sentTo !== undefined) {
                return;
            }
            const [instance, ...others] = modes.keys();
            if (others.length) {
                finish('ambiguous');
            } else if (modes.get(instance) === mode) {
                finish('unchanged');
            } else if (locked.has(instance)) {
                finish('locked');
            } else {
                sentTo = instance;
                clearTimeout(timer);
                timer = setTimeout(() => finish('timeout'), times.confirm);
                connection.publish(`W/${id}/vebus/${instance}/Mode`, JSON.stringify({ value: mode }), {
                    qos: 0,
                    retain: false,
                });
            }
        };

        connection.on('error', error => {
            // 4/5 (MQTT 3.1.1) = user name or password wrong, not allowed
            finish(error.code === 4 || error.code === 5 ? 'login' : 'network');
        });
        connection.on('close', () => finish('network'));
        connection.on('connect', () => {
            connection.subscribe([`N/${id}/vebus/+/Mode`, `N/${id}/vebus/+/ModeIsAdjustable`], error => {
                if (error) {
                    finish('network');
                } else if (!done) {
                    // asks the device to send its values
                    connection.publish(`R/${id}/keepalive`, '', { qos: 0, retain: false });
                }
            });
        });
        connection.on('message', (topic, payload) => {
            const [kind, portal, service, instance, path, ...more] = topic.split('/');
            if (
                done ||
                kind !== 'N' ||
                portal !== id ||
                service !== 'vebus' ||
                !/^\d+$/.test(instance) ||
                more.length
            ) {
                return;
            }
            const value = valueOf(payload);
            if (path === 'ModeIsAdjustable') {
                if (value === 0) {
                    locked.add(instance);
                } else {
                    locked.delete(instance);
                }
            } else if (path === 'Mode' && typeof value === 'number') {
                modes.set(instance, value);
                if (sentTo === instance && value === mode) {
                    finish('switched');
                } else if (sentTo === undefined && !settle) {
                    settle = setTimeout(command, times.settle);
                }
            }
        });
    });
}
