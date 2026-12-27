/*
 * Messages about the battery: 20 %, 10 % and "no contact although the battery was low".
 * Each message comes once; it is armed again above 30 %. Nothing is sent while the battery is charging.
 */

/** Stage 1 */
export const LOW_SOC = 20;
/** Stage 2 */
export const CRITICAL_SOC = 10;
/** Above this the stages are armed again; below it a lost contact is reported */
export const REARM_SOC = 30;
/** Charging power (W) from which the battery counts as charging */
export const CHARGING_W = 10;
/** No contact for this long is reported (a short gap in the mobile network is not) */
export const CONTACT_LOST_MS = 2 * 3600_000;

/** Kinds of messages that can be switched off */
export type MessageKind = 'low' | 'critical' | 'contact';

/** What the notifier looks at after each successful request */
export interface BatteryView {
    /** State of charge (%) */
    soc: number | undefined;
    /** Battery power (W), + = charging */
    power: number | undefined;
    /** Remaining time (h) */
    timeToGo: number | undefined;
    /** Shore power */
    shore: boolean | undefined;
    /** Time of the newest value (ms) */
    lastUpdate: number;
}

/** What has already been sent */
export interface Memory {
    /** Highest stage reported: 0 none, 1 low, 2 critical */
    stage: 0 | 1 | 2;
    /** Lost contact has been reported */
    contact: boolean;
}

/** What the notifier needs from the adapter */
export interface NotifierHost {
    /** Sends a message, rejects when it did not arrive */
    send(text: string): Promise<void>;
    /** Stored memory */
    read(): Promise<unknown>;
    /** Stores the memory */
    write(value: string): Promise<void>;
    /** Current time (ms) */
    now(): number;
    /** Log line */
    info(text: string): void;
    /** Log line for a problem */
    warn(text: string): void;
}

/**
 * Remaining time as text, empty when it says nothing.
 *
 * @param hours - Hours
 * @param german - Language
 */
export function remainingText(hours: number | undefined, german: boolean): string {
    if (hours === undefined || !(hours > 0) || hours > 240) {
        return '';
    }
    const days = Math.round(hours / 24);
    if (hours >= 36) {
        return german ? ` Reicht noch etwa ${days} Tage.` : ` Lasts about ${days} days.`;
    }
    const h = Math.max(1, Math.round(hours));
    return german
        ? ` Reicht noch etwa ${h} ${h === 1 ? 'Stunde' : 'Stunden'}.`
        : ` Lasts about ${h} ${h === 1 ? 'hour' : 'hours'}.`;
}

/**
 * Reads the stored memory, nonsense counts as empty.
 *
 * @param value - Value of the state
 */
export function parseMemory(value: unknown): Memory {
    try {
        const m = JSON.parse(typeof value === 'string' ? value : '{}') as Partial<Memory> | null;
        return { stage: m?.stage === 1 || m?.stage === 2 ? m.stage : 0, contact: m?.contact === true };
    } catch {
        return { stage: 0, contact: false };
    }
}

/** Decides and sends */
export class Notifier {
    private memory: Memory = { stage: 0, contact: false };
    private lastProblem = '';

    /**
     * @param host - Adapter
     * @param options - Settings
     * @param options.kinds - Messages that are switched on
     * @param options.german - Language
     */
    public constructor(
        private readonly host: NotifierHost,
        private readonly options: { kinds: ReadonlySet<MessageKind>; german: boolean },
    ) {}

    /** Loads what has already been sent */
    public async start(): Promise<void> {
        this.memory = parseMemory(await this.host.read());
    }

    /**
     * Looks at new values; never throws.
     *
     * @param view - Values
     */
    public async observe(view: BatteryView): Promise<void> {
        const before = JSON.stringify(this.memory);
        const next = { ...this.memory };
        try {
            await this.decide(view, next);
            this.lastProblem = '';
        } catch (error) {
            // not remembered as sent: tried again with the next values
            const problem = error instanceof Error ? error.message : 'unknown problem';
            if (problem !== this.lastProblem) {
                this.host.warn(`Message not sent: ${problem}`);
                this.lastProblem = problem;
            }
            return;
        }
        this.memory = next;
        const after = JSON.stringify(next);
        if (after !== before) {
            try {
                await this.host.write(after);
            } catch {
                // kept in memory, stored with the next change
            }
        }
    }

    private async decide(view: BatteryView, next: Memory): Promise<void> {
        const { soc } = view;
        const de = this.options.german;
        if (this.host.now() - view.lastUpdate >= CONTACT_LOST_MS) {
            if (soc !== undefined && soc < REARM_SOC && !next.contact) {
                await this.send(
                    'contact',
                    de
                        ? `📵 Wohnmobil: kein Kontakt mehr. Der Akku war zuletzt bei ${Math.round(soc)} %.`
                        : `📵 Camper: no contact any more. The battery was at ${Math.round(soc)} %.`,
                );
                next.contact = true;
            }
            // old values say nothing about the battery now
            return;
        }
        next.contact = false;
        if (soc === undefined) {
            return;
        }
        if (soc > REARM_SOC) {
            next.stage = 0;
            return;
        }
        const stage = soc <= CRITICAL_SOC ? 2 : soc <= LOW_SOC ? 1 : 0;
        if (stage <= next.stage || (view.power ?? 0) >= CHARGING_W) {
            return;
        }
        const shore = view.shore === false ? (de ? ' Kein Landstrom.' : ' No shore power.') : '';
        const rest = remainingText(view.timeToGo, de);
        const percent = Math.round(soc);
        if (stage === 2) {
            await this.send(
                'critical',
                de
                    ? `🚨 Wohnmobil: Akku fast leer, nur noch ${percent} %.${shore}${rest} Bitte bald laden.`
                    : `🚨 Camper: battery almost empty, only ${percent} % left.${shore}${rest} Please charge soon.`,
            );
        } else {
            await this.send(
                'low',
                de
                    ? `🔋 Wohnmobil: Akku bei ${percent} %.${shore}${rest}`
                    : `🔋 Camper: battery at ${percent} %.${shore}${rest}`,
            );
        }
        next.stage = stage;
    }

    private async send(kind: MessageKind, text: string): Promise<void> {
        if (this.options.kinds.has(kind)) {
            await this.host.send(text);
            this.host.info(`Message sent: ${kind}`);
        }
    }
}

/**
 * Checks the messenger instance.
 *
 * @param value - Setting
 */
export function notifyInstance(value: unknown): string | undefined {
    const instance = typeof value === 'string' ? value.trim().replace(/^system\.adapter\./, '') : '';
    if (!instance) {
        return 'telegram.0';
    }
    return /^[a-z0-9][a-z0-9_-]*\.\d{1,3}$/.test(instance) ? instance : undefined;
}

/**
 * Receivers, separated by commas. Empty: the instance sends to all of its users.
 *
 * @param value - Setting
 */
export function notifyUsers(value: unknown): string[] {
    return [
        ...new Set(
            (typeof value === 'string' ? value : '')
                .split(',')
                .map(user => user.trim())
                .filter(Boolean),
        ),
    ];
}
