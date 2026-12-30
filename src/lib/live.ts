/*
 * Live values through the VRM MQTT broker, only for as long as somebody asks for them
 * (https://github.com/victronenergy/dbus-flashmq, "Keep-alive"). The device sends nothing without a request at
 * least once a minute, so a session that ends for whatever reason costs no mobile data any more.
 */
import { brokerUrl, valueOf, type Access, type Connect, type Connection } from './switcher';

/** Values worth showing live; the rest changes slowly and comes with the normal request */
export const LIVE_PATHS: Readonly<Record<string, readonly string[]>> = {
    system: [
        '/Dc/Battery/Soc',
        '/Dc/Battery/Voltage',
        '/Dc/Battery/Current',
        '/Dc/Battery/Power',
        '/Dc/Battery/TimeToGo',
        '/Dc/Pv/Power',
        '/Dc/System/Power',
        '/Ac/ActiveIn/Source',
        '/Ac/Consumption/L1/Power',
        '/Ac/Consumption/L2/Power',
        '/Ac/Consumption/L3/Power',
    ],
    battery: ['/Soc', '/Dc/0/Voltage', '/Dc/0/Current', '/Dc/0/Power', '/Dc/1/Voltage', '/TimeToGo'],
    vebus: [
        '/State',
        '/Mode',
        '/Ac/ActiveIn/Connected',
        '/Ac/ActiveIn/ActiveInput',
        '/Ac/ActiveIn/L1/P',
        '/Ac/ActiveIn/L1/V',
        '/Ac/Out/L1/P',
    ],
    solarcharger: ['/Yield/Power', '/History/Daily/0/Yield'],
};

/** One value from the device */
export interface LiveValue {
    /** Service without "com.victronenergy." */
    service: string;
    /** D-Bus path */
    path: string;
    /** Device instance */
    instance: number;
    /** null = the device does not know it at the moment */
    value: number | null;
    /** Time of arrival (ms) */
    ts: number;
}

/** What the reader needs from the adapter */
export interface LiveHost {
    /** Login, asked for once per connection */
    access(): Promise<Access>;
    /** Opens the connection */
    connect: Connect;
    /** New values, at most every few seconds */
    values(list: LiveValue[]): void;
    /** Live values arrive / do not arrive any more */
    active(on: boolean): void;
    /** One-time timer that ends with the adapter */
    setTimer(callback: () => void, ms: number): unknown;
    /** Cancels a timer */
    clearTimer(timer: unknown): void;
    /** Current time (ms) */
    now(): number;
    /** Log line for the search for problems; the normal requests go on, so this is never a warning */
    debug(text: string): void;
}

/** Device is asked again after this time, it stops after 60 s */
const KEEPALIVE_MS = 30_000;
const COLLECT_MS = 2000;
/** Nothing arrives although it was asked for */
const SILENT_MS = 45_000;
const RETRY_MS = [5000, 15_000, 45_000];

/** Reads live values until the requested time is over */
export class LiveReader {
    private until = 0;
    private running = false;
    private stopped = false;
    private shown = false;
    private failures = 0;
    private connection: Connection | undefined;
    private readonly pending = new Map<string, LiveValue>();
    private readonly timers = new Map<string, unknown>();

    /** @param host - Functions of the adapter */
    public constructor(private readonly host: LiveHost) {}

    /**
     * Asks for live values; a longer request that is already running stays.
     *
     * @param ms - Duration from now
     */
    public request(ms: number): void {
        if (this.stopped) {
            return;
        }
        this.until = Math.max(this.until, this.host.now() + ms);
        this.timer('end', () => this.finish(), this.until - this.host.now());
        if (!this.running) {
            this.running = true;
            this.failures = 0;
            void this.open();
        }
    }

    /** Ends with the adapter */
    public stop(): void {
        this.stopped = true;
        this.disconnect();
        this.clear('end');
        this.running = false;
    }

    private timer(name: string, callback: () => void, ms: number): void {
        this.clear(name);
        this.timers.set(
            name,
            this.host.setTimer(() => {
                this.timers.delete(name);
                callback();
            }, ms),
        );
    }

    private clear(name: string): void {
        if (this.timers.has(name)) {
            this.host.clearTimer(this.timers.get(name));
            this.timers.delete(name);
        }
    }

    private show(on: boolean): void {
        if (this.shown !== on) {
            this.shown = on;
            this.host.active(on);
        }
    }

    private disconnect(): void {
        const { connection } = this;
        this.connection = undefined;
        for (const name of ['keepalive', 'collect', 'silent', 'retry']) {
            this.clear(name);
        }
        this.pending.clear();
        connection?.end(true);
    }

    private finish(): void {
        this.flush();
        this.disconnect();
        this.clear('end');
        this.until = 0;
        this.running = false;
        this.show(false);
    }

    private failed(reason: string, final = false): void {
        this.host.debug(`Live values: ${reason}`);
        this.disconnect();
        this.show(false);
        const wait = RETRY_MS[this.failures++];
        if (final || wait === undefined || this.host.now() + wait >= this.until) {
            this.finish();
        } else {
            this.timer('retry', () => void this.open(), wait);
        }
    }

    private async open(): Promise<void> {
        let access: Access;
        try {
            access = await this.host.access();
        } catch {
            if (this.running && !this.stopped) {
                this.failed('no login data');
            }
            return;
        }
        // the time may be over by now
        if (!this.running || this.stopped || this.connection) {
            return;
        }
        const id = access.portalId;
        const connection = this.host.connect(brokerUrl(id), {
            username: access.user,
            password: `Token ${access.token}`,
        });
        this.connection = connection;
        const mine = (): boolean => this.connection === connection;
        const silent = (): void =>
            this.timer('silent', () => this.failed('the installation does not answer'), SILENT_MS);
        silent();

        connection.on('error', error => {
            if (mine()) {
                const refused = error.code === 4 || error.code === 5;
                this.failed(refused ? 'login refused' : 'connection problem', refused);
            }
        });
        connection.on('close', () => {
            if (mine()) {
                this.failed('connection closed');
            }
        });
        connection.on('connect', () => {
            if (!mine()) {
                return;
            }
            const topics = Object.entries(LIVE_PATHS).flatMap(([service, paths]) =>
                paths.map(path => `N/${id}/${service}/+${path}`),
            );
            connection.subscribe(topics, error => {
                if (!mine()) {
                    return;
                }
                if (error) {
                    this.failed('subscription refused');
                    return;
                }
                // first request: all values once, afterwards only what changes
                const ask = (payload: string): void => {
                    connection.publish(`R/${id}/keepalive`, payload, { qos: 0, retain: false });
                    this.timer(
                        'keepalive',
                        () => ask(JSON.stringify({ 'keepalive-options': ['suppress-republish'] })),
                        KEEPALIVE_MS,
                    );
                };
                ask('');
            });
        });
        connection.on('message', (topic, payload) => {
            const [kind, portal, service, instance, ...rest] = topic.split('/');
            const path = `/${rest.join('/')}`;
            const value = valueOf(payload);
            if (
                !mine() ||
                kind !== 'N' ||
                portal !== id ||
                !Object.hasOwn(LIVE_PATHS, service) ||
                !LIVE_PATHS[service].includes(path) ||
                !/^\d{1,9}$/.test(instance) ||
                !(value === null || (typeof value === 'number' && Number.isFinite(value)))
            ) {
                return;
            }
            silent();
            this.failures = 0;
            this.pending.set(`${service}${path}#${instance}`, {
                service,
                path,
                instance: Number(instance),
                value,
                ts: this.host.now(),
            });
            if (!this.timers.has('collect')) {
                this.timer('collect', () => this.flush(), COLLECT_MS);
            }
        });
    }

    private flush(): void {
        if (this.pending.size) {
            const list = [...this.pending.values()];
            this.pending.clear();
            this.host.values(list);
            this.show(true);
        }
    }
}
