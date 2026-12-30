/*
 * Turns the flat list of the VRM "diagnostics" endpoint into the states of the adapter.
 * Values are found by the D-Bus service and path of the Victron device, not by the translated description.
 */

import type { LiveValue } from './live';

/** One usable line of the answer */
interface Line {
    service: string;
    path: string;
    instance: number;
    device: string;
    raw: unknown;
    unit: string;
    ts: number;
}

/** Tank or temperature sensor */
export interface Sensor {
    /** Channel id */
    id: string;
    /** Name given in the GX device */
    name: string;
}

/** Result of one request */
export interface Snapshot {
    /** Time of the newest value (ms), 0 = no values */
    lastUpdate: number;
    /** State id -> value */
    values: Map<string, number | string | boolean>;
    /** Time of the switch position (ms), 0 = no value */
    modeAt: number;
    /** Tanks with a level */
    tanks: Sensor[];
    /** Temperature sensors with a value */
    temperatures: Sensor[];
}

/** Units of the live values; VRM may send the same value in another one */
const LIVE_UNIT: Record<string, string> = { '/TimeToGo': '%s s', '/Dc/Battery/TimeToGo': '%s s' };

/**
 * Puts live values over the stored ones of VRM; the newer value wins, so the display never jumps back to an
 * older value after the live session.
 *
 * @param records - "records" of the diagnostics
 * @param live - Newest live values
 */
export function mergeLive(records: readonly unknown[], live: readonly LiveValue[]): unknown[] {
    const devices = new Map<string, Set<number>>();
    for (const l of live) {
        devices.set(l.service, (devices.get(l.service) ?? new Set()).add(l.instance));
    }
    const used = new Set<LiveValue>();
    const merged = records.map(record => {
        const line = toLine(record);
        // solar chargers are added up: only the very same one may be replaced
        const match =
            line &&
            live.find(
                l =>
                    l.service === line.service &&
                    l.path === line.path &&
                    (l.instance === line.instance ||
                        (l.service !== 'solarcharger' && devices.get(l.service)?.size === 1)),
            );
        if (!match) {
            return record;
        }
        used.add(match);
        return match.ts > line.ts ? toRecord(match, record as Record<string, unknown>) : record;
    });
    return [
        ...merged,
        ...live
            .filter(l => !used.has(l) && l.service !== 'solarcharger')
            .map(l => toRecord(l, { instance: l.instance })),
    ];
}

function toRecord(l: LiveValue, base: Record<string, unknown>): Record<string, unknown> {
    return {
        ...base,
        dbusServiceType: l.service,
        dbusPath: l.path,
        rawValue: l.value,
        timestamp: l.ts / 1000,
        formatWithUnit: LIVE_UNIT[l.path] ?? base.formatWithUnit,
    };
}

/** Values of devices that stopped sending are ignored after this time (relative to the newest value) */
const STALE_MS = 24 * 3600_000;

function toNumber(value: unknown): number | undefined {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : undefined;
    }
    if (typeof value === 'string' && value.trim() !== '') {
        const n = Number(value);
        return Number.isFinite(n) ? n : undefined;
    }
    return undefined;
}

const round = (value: number, digits: number): number => Number(value.toFixed(digits));

function toLine(record: unknown): Line | undefined {
    if (typeof record !== 'object' || record === null) {
        return undefined;
    }
    const r = record as Record<string, unknown>;
    const ts = toNumber(r.timestamp);
    if (typeof r.dbusServiceType !== 'string' || typeof r.dbusPath !== 'string' || !ts || ts < 0) {
        return undefined;
    }
    const format = typeof r.formatWithUnit === 'string' ? r.formatWithUnit : '';
    return {
        service: r.dbusServiceType.replace(/^com\.victronenergy\./, ''),
        path: r.dbusPath.startsWith('/') ? r.dbusPath : `/${r.dbusPath}`,
        instance: Math.max(0, Math.round(toNumber(r.instance) ?? 0)),
        device: typeof r.Device === 'string' ? r.Device : '',
        raw: r.rawValue,
        unit: format
            .replace(/%%/g, '\u0000')
            .replace(/%[\d.]*[a-zA-Z]/, '')
            .replace('\u0000', '%')
            .trim(),
        ts: ts * 1000,
    };
}

const deviceKey = (device: string, instance: number): string => `${device.trim().toLowerCase()}#${instance}`;

/**
 * Names given by the user, from the "system-overview" endpoint.
 *
 * @param devices - Device list of the answer
 */
export function mapNames(devices: readonly unknown[]): Map<string, string> {
    const names = new Map<string, string>();
    for (const device of devices) {
        const d = (typeof device === 'object' && device !== null ? device : {}) as Record<string, unknown>;
        const instance = toNumber(d.instance);
        if (typeof d.name === 'string' && instance !== undefined && typeof d.customName === 'string') {
            const name = d.customName.trim();
            if (name) {
                names.set(deviceKey(d.name, instance), name);
            }
        }
    }
    return names;
}

/**
 * Reads all values the adapter shows.
 *
 * @param records - "records" of the answer
 * @param names - Names from mapNames
 */
export function mapDiagnostics(records: readonly unknown[], names: ReadonlyMap<string, string> = new Map()): Snapshot {
    const all = records.map(toLine).filter((l): l is Line => l !== undefined);
    const lastUpdate = all.reduce((max, l) => Math.max(max, l.ts), 0);
    const lines = all.filter(l => l.ts >= lastUpdate - STALE_MS);
    const values: Snapshot['values'] = new Map();

    const find = (service: string, path: string, instance?: number): Line | undefined =>
        lines
            .filter(
                l => l.service === service && l.path === path && (instance === undefined || l.instance === instance),
            )
            .sort((a, b) => b.ts - a.ts)[0];
    const read = (service: string, path: string, instance?: number): number | undefined =>
        toNumber(find(service, path, instance)?.raw);
    const instances = (service: string): number[] =>
        [...new Set(lines.filter(l => l.service === service).map(l => l.instance))].sort((a, b) => a - b);
    const sum = (service: string, path: string): number | undefined => {
        const list = instances(service).map(i => read(service, path, i));
        const known = list.filter((v): v is number => v !== undefined);
        return known.length ? known.reduce((a, b) => a + b, 0) : undefined;
    };
    const put = (id: string, value: number | undefined, digits: number): void => {
        if (value !== undefined) {
            values.set(id, round(value, digits));
        }
    };

    // battery: "system" follows the battery monitor chosen in the GX device
    const voltage = read('system', '/Dc/Battery/Voltage') ?? read('battery', '/Dc/0/Voltage');
    const current = read('system', '/Dc/Battery/Current') ?? read('battery', '/Dc/0/Current');
    put('battery.soc', read('system', '/Dc/Battery/Soc') ?? read('battery', '/Soc'), 1);
    put('battery.voltage', voltage, 2);
    put('battery.current', current, 1);
    put(
        'battery.power',
        read('system', '/Dc/Battery/Power') ??
            read('battery', '/Dc/0/Power') ??
            (voltage !== undefined && current !== undefined ? voltage * current : undefined),
        0,
    );
    const ttg = find('battery', '/TimeToGo') ?? find('system', '/Dc/Battery/TimeToGo');
    const ttgValue = toNumber(ttg?.raw);
    put('battery.timeToGo', ttgValue !== undefined && ttg?.unit === 's' ? ttgValue / 3600 : ttgValue, 1);
    put('starter.voltage', read('battery', '/Dc/1/Voltage'), 2);

    put('solar.power', read('system', '/Dc/Pv/Power') ?? sum('solarcharger', '/Yield/Power'), 0);
    put('solar.yieldToday', sum('solarcharger', '/History/Daily/0/Yield'), 2);

    put('load.dc', read('system', '/Dc/System/Power'), 0);
    const ac = [1, 2, 3]
        .map(p => read('system', `/Ac/Consumption/L${p}/Power`))
        .filter((v): v is number => v !== undefined);
    put('load.ac', ac.length ? ac.reduce((a, b) => a + b, 0) : read('vebus', '/Ac/Out/L1/P'), 0);

    put('inverter.state', read('vebus', '/State'), 0);
    put('inverter.mode', read('vebus', '/Mode'), 0);
    put('shore.power', read('vebus', '/Ac/ActiveIn/L1/P'), 0);
    const connected = read('vebus', '/Ac/ActiveIn/Connected');
    const input = read('vebus', '/Ac/ActiveIn/ActiveInput');
    const source = read('system', '/Ac/ActiveIn/Source');
    const inputVoltage = read('vebus', '/Ac/ActiveIn/L1/V');
    if (connected !== undefined) {
        values.set('shore.connected', connected === 1);
    } else if (input !== undefined) {
        values.set('shore.connected', input === 0 || input === 1);
    } else if (source !== undefined) {
        values.set('shore.connected', source >= 1 && source <= 3);
    } else if (inputVoltage !== undefined) {
        values.set('shore.connected', inputVoltage > 100);
    }

    const nameOf = (service: string, instance: number): string => {
        const custom = find(service, '/CustomName', instance)?.raw;
        if (typeof custom === 'string' && custom.trim()) {
            return custom.trim();
        }
        const device = lines.find(l => l.service === service && l.instance === instance)?.device;
        return names.get(deviceKey(device ?? '', instance)) ?? `${device || service} ${instance}`;
    };

    const tanks: Sensor[] = [];
    for (const i of instances('tank')) {
        const level = read('tank', '/Level', i);
        if (level === undefined) {
            continue;
        }
        const id = `tanks.${i}`;
        const name = nameOf('tank', i);
        tanks.push({ id, name });
        values.set(`${id}.name`, name);
        put(`${id}.level`, level, 0);
        put(`${id}.type`, read('tank', '/FluidType', i), 0);
        const rest = find('tank', '/Remaining', i);
        const amount = toNumber(rest?.raw);
        put(`${id}.remaining`, amount !== undefined && /^m(3|³)$/i.test(rest?.unit ?? '') ? amount * 1000 : amount, 0);
    }

    const temperatures: Sensor[] = [];
    for (const i of instances('temperature')) {
        const value = read('temperature', '/Temperature', i);
        if (value === undefined) {
            continue;
        }
        const id = `temperatures.${i}`;
        const name = nameOf('temperature', i);
        temperatures.push({ id, name });
        values.set(`${id}.name`, name);
        put(`${id}.temperature`, value, 1);
        put(`${id}.humidity`, read('temperature', '/Humidity', i), 0);
    }

    return { lastUpdate, values, modeAt: find('vebus', '/Mode')?.ts ?? 0, tanks, temperatures };
}

/** Alarm that has not been cleared */
export interface ActiveAlarm {
    /** Description from VRM */
    text: string;
    /** Device that raised it */
    device: string;
    /** Start (ms) */
    since: number;
}

/**
 * Picks the alarms that are still active.
 *
 * @param records - "records" of the alarm log
 */
export function activeAlarms(records: readonly unknown[]): ActiveAlarm[] {
    const list: ActiveAlarm[] = [];
    for (const record of records) {
        if (typeof record !== 'object' || record === null) {
            continue;
        }
        const r = record as Record<string, unknown>;
        const started = toNumber(r.started);
        const active =
            r.isActive === undefined ? !toNumber(r.cleared) : r.isActive === true || toNumber(r.isActive) === 1;
        if (active && started) {
            list.push({
                text: typeof r.description === 'string' ? r.description : '',
                device: typeof r.device === 'string' ? r.device : '',
                since: started * 1000,
            });
        }
    }
    return list;
}
