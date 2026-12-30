/*
 * Polls VRM and writes the states. Knows nothing about ioBroker itself, so it can be tested.
 */
import type { VrmConfig } from './config';
import type { LiveValue } from './live';
import { activeAlarms, mapDiagnostics, mapNames, mergeLive, type Snapshot } from './mapping';
import { BASE_OBJECTS, objectsFor, type ObjectDefinition } from './objects';
import { VrmError } from './vrm-client';

const MAX_WAIT_MS = 60 * 60_000;
/** Names change rarely */
const NAMES_MS = 60 * 60_000;
/** VRM stores values every few minutes: positions not clearly newer than the last switching are old */
const MODE_MARGIN_MS = 60_000;

/** What the service needs from the adapter */
export interface ServiceHost {
    /** Creates or updates an object */
    ensureObject(definition: ObjectDefinition): Promise<void>;
    /** Writes with ack */
    write(id: string, value: ioBroker.StateValue): Promise<void>;
    /** State ids below battery, tanks ... that exist from earlier runs */
    knownStates(): Promise<string[]>;
    /** One-time timer that ends with the adapter */
    schedule(callback: () => void, ms: number): void;
    /** Current time (ms) */
    now(): number;
    /** New values have been written (messages); must not throw */
    observe?(snapshot: Snapshot): Promise<void>;
    /** Log line */
    info(text: string): void;
    /** Log line for a problem */
    warn(text: string): void;
}

/** Requests of the client used here */
export interface ServiceClient {
    /** Current values */
    getDiagnostics(): Promise<unknown[]>;
    /** Device list with names */
    getDevices(): Promise<unknown[]>;
    /** Alarm log */
    getAlarmLog(): Promise<unknown[]>;
}

/** Polling of one installation */
export class VrmService {
    private readonly created = new Set<string>();
    private readonly written = new Map<string, ioBroker.StateValue>();
    private failures = 0;
    private lastProblem = '';
    private stopped = false;
    private lastUpdate = 0;
    private names: ReadonlyMap<string, string> = new Map();
    private namesAt = 0;
    private switched: { mode: number; at: number } | undefined;
    private online = false;
    private records: readonly unknown[] = [];
    private readonly live = new Map<string, LiveValue>();
    private queue: Promise<unknown> = Promise.resolve();

    /**
     * @param host - Adapter
     * @param client - VRM client
     * @param config - Settings
     */
    public constructor(
        private readonly host: ServiceHost,
        private readonly client: ServiceClient,
        private readonly config: Pick<VrmConfig, 'intervalMs' | 'offlineAfterMs'>,
    ) {}

    /** Creates the fixed objects and starts polling */
    public async start(): Promise<void> {
        for (const definition of BASE_OBJECTS) {
            await this.ensure(definition);
        }
        for (const id of await this.host.knownStates()) {
            // value unknown: a vanished sensor has to be cleared after a restart, too
            this.written.set(id, undefined as unknown as ioBroker.StateValue);
        }
        await this.poll();
    }

    /** The installation sends data */
    public get isOnline(): boolean {
        return this.online;
    }

    /**
     * Position confirmed by the device; VRM itself follows only minutes later.
     *
     * @param mode - Position
     */
    public async confirmMode(mode: number): Promise<void> {
        this.switched = { mode, at: this.host.now() };
        // always write: a command for the position that is already set needs its confirmation too
        this.written.delete('inverter.mode');
        await this.set('inverter.mode', mode);
    }

    /**
     * New live values. They only refresh the display: messages and alarms stay with the normal requests.
     *
     * @param list - Values from the device
     */
    public async showLive(list: readonly LiveValue[]): Promise<void> {
        for (const l of list) {
            this.live.set(`${l.service}${l.path}#${l.instance}`, l);
        }
        if (this.records.length && !this.stopped) {
            await this.exclusive(() => this.show());
        }
    }

    /**
     * Requests and live values must not write at the same time, an old value could win
     *
     * @param task - Writes the values
     */
    private exclusive<T>(task: () => Promise<T>): Promise<T> {
        const run = this.queue.then(task);
        this.queue = run.catch(() => undefined);
        return run;
    }

    /** Writes the known position again after a command that failed */
    public async restoreMode(): Promise<void> {
        const known = this.written.get('inverter.mode');
        if (known !== undefined && !this.stopped) {
            await this.host.write('inverter.mode', known);
        }
    }

    /** Ends polling */
    public stop(): void {
        this.stopped = true;
    }

    /** One request with everything that follows; never throws */
    public async poll(): Promise<void> {
        if (this.stopped) {
            return;
        }
        let wait = this.config.intervalMs;
        try {
            await this.update();
            if (this.failures) {
                this.host.info('VRM answers again');
            }
            this.failures = 0;
            this.lastProblem = '';
        } catch (error) {
            if (this.stopped || (error instanceof VrmError && error.kind === 'aborted')) {
                return;
            }
            wait = await this.failed(error);
        }
        if (!this.stopped) {
            this.host.schedule(() => void this.poll(), wait);
        }
    }

    private async failed(error: unknown): Promise<number> {
        this.failures++;
        const known = error instanceof VrmError ? error : undefined;
        const problem = known?.message ?? `Unexpected problem: ${error instanceof Error ? error.message : 'unknown'}`;
        // one line per problem, not one per request
        if (problem !== this.lastProblem) {
            this.host.warn(problem);
            this.lastProblem = problem;
        }
        try {
            await this.set('info.connection', false);
            await this.updateOnline();
        } catch {
            // database not available: the next round tries again
        }
        const backoff =
            known?.kind === 'auth'
                ? MAX_WAIT_MS
                : Math.min(MAX_WAIT_MS, this.config.intervalMs * 2 ** Math.min(this.failures - 1, 6));
        return Math.max(backoff, known?.retryAfterMs ?? 0);
    }

    private async update(): Promise<void> {
        const records = await this.client.getDiagnostics();
        await this.updateNames();
        this.records = records;
        const snapshot = await this.exclusive(() => this.show());
        await this.host.observe?.(snapshot);

        const alarms = activeAlarms(await this.client.getAlarmLog());
        await this.set('alarms.active', alarms.length);
        await this.set('alarms.list', JSON.stringify(alarms));
        await this.set('info.connection', true);
    }

    /** Writes the newest known values */
    private async show(): Promise<Snapshot> {
        const snapshot = mapDiagnostics(mergeLive(this.records, [...this.live.values()]), this.names);
        if (!snapshot.lastUpdate) {
            throw new VrmError('response', 'VRM has no values for this installation');
        }
        this.lastUpdate = snapshot.lastUpdate;
        if (this.switched) {
            if (snapshot.modeAt > this.switched.at + MODE_MARGIN_MS) {
                this.switched = undefined;
            } else {
                snapshot.values.set('inverter.mode', this.switched.mode);
            }
        }
        const names = new Map([...snapshot.tanks, ...snapshot.temperatures].map(s => [s.id, s.name]));
        for (const [id, value] of snapshot.values) {
            for (const definition of objectsFor(id, names.get(id.split('.').slice(0, 2).join('.')))) {
                await this.ensure(definition);
            }
            await this.set(id, value);
        }
        // a sensor that is gone must not keep its last value
        for (const id of this.written.keys()) {
            if (objectsFor(id).length && !snapshot.values.has(id)) {
                await this.set(id, null);
            }
        }
        // which sensors exist right now, for displays
        await this.set(
            'sensors',
            JSON.stringify({
                tanks: snapshot.tanks.map(s => s.id),
                temperatures: snapshot.temperatures.map(s => s.id),
            }),
        );
        await this.set('lastUpdate', snapshot.lastUpdate);
        await this.updateOnline();
        return snapshot;
    }

    /** The values do not depend on the names: a failure is ignored and tried again next time */
    private async updateNames(): Promise<void> {
        if (this.namesAt && this.host.now() - this.namesAt < NAMES_MS) {
            return;
        }
        try {
            this.names = mapNames(await this.client.getDevices());
            this.namesAt = this.host.now();
        } catch (error) {
            if (error instanceof VrmError && error.kind === 'aborted') {
                throw error;
            }
        }
    }

    private async updateOnline(): Promise<void> {
        if (this.lastUpdate) {
            this.online = this.host.now() - this.lastUpdate <= this.config.offlineAfterMs;
            await this.set('online', this.online);
        }
    }

    private async ensure(definition: ObjectDefinition): Promise<void> {
        if (!this.created.has(definition.id)) {
            await this.host.ensureObject(definition);
            this.created.add(definition.id);
        }
    }

    private async set(id: string, value: ioBroker.StateValue): Promise<void> {
        if (this.stopped || (this.written.has(id) && this.written.get(id) === value)) {
            return;
        }
        await this.host.write(id, value);
        this.written.set(id, value);
    }
}
