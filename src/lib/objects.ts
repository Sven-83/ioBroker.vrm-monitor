/*
 * Object definitions. Channels of parts the installation does not have are not created.
 */

type Name = { en: string; de: string };

/** Object to be created */
export interface ObjectDefinition {
    /** Relative id */
    id: string;
    /** Object */
    obj: ioBroker.SettableObject;
}

const channel = (id: string, name: Name | string): ObjectDefinition => ({
    id,
    obj: { type: 'channel', common: { name }, native: {} },
});

function state(
    id: string,
    name: Name,
    role: string,
    type: 'number' | 'string' | 'boolean',
    unit?: string,
    states?: Record<string, string>,
): ObjectDefinition {
    return {
        id,
        obj: {
            type: 'state',
            common: {
                name,
                role,
                type,
                read: true,
                write: false,
                ...(unit ? { unit } : {}),
                ...(states ? { states } : {}),
            },
            native: {},
        },
    };
}

/** VE.Bus states */
export const INVERTER_STATES: Record<string, string> = {
    0: 'Off',
    1: 'Low power',
    2: 'Fault',
    3: 'Bulk',
    4: 'Absorption',
    5: 'Float',
    6: 'Storage',
    7: 'Equalize',
    8: 'Passthru',
    9: 'Inverting',
    10: 'Power assist',
    11: 'Power supply',
    252: 'External control',
};

const MODES: Record<string, string> = { 1: 'Charger only', 2: 'Inverter only', 3: 'On', 4: 'Off' };

/** Fluid types of Victron tank sensors */
const FLUIDS: Record<string, string> = {
    0: 'Fuel',
    1: 'Fresh water',
    2: 'Waste water',
    3: 'Live well',
    4: 'Oil',
    5: 'Black water',
    6: 'Gasoline',
    7: 'Diesel',
    8: 'LPG',
    9: 'LNG',
    10: 'Hydraulic oil',
    11: 'Raw water',
};

/** Always there */
export const BASE_OBJECTS: ObjectDefinition[] = [
    state('online', { en: 'Installation sends data', de: 'Anlage sendet Daten' }, 'indicator.reachable', 'boolean'),
    state('lastUpdate', { en: 'Time of the newest value', de: 'Zeitpunkt des neuesten Werts' }, 'date', 'number'),
    state('sensors', { en: 'Tanks and temperature sensors', de: 'Tanks und Temperaturfühler' }, 'json', 'string'),
    channel('control', { en: 'Switching', de: 'Schalten' }),
    state('control.enabled', { en: 'Switching is allowed', de: 'Schalten ist erlaubt' }, 'indicator', 'boolean'),
    state(
        'control.error',
        {
            en: 'Why the last command failed (empty = done)',
            de: 'Warum der letzte Befehl scheiterte (leer = ausgeführt)',
        },
        'text',
        'string',
    ),
    channel('live', { en: 'Live values', de: 'Live-Werte' }),
    {
        id: 'live.request',
        obj: {
            type: 'state',
            common: {
                name: { en: 'Show live values for 3 minutes', de: 'Für 3 Minuten Live-Werte holen' },
                role: 'button',
                type: 'boolean',
                read: false,
                write: true,
            },
            native: {},
        },
    },
    state('live.active', { en: 'Values are live', de: 'Werte sind live' }, 'indicator', 'boolean'),
    channel('alarms', { en: 'Alarms', de: 'Alarme' }),
    state('alarms.active', { en: 'Active alarms', de: 'Aktive Alarme' }, 'value', 'number'),
    state('alarms.list', { en: 'Active alarms (list)', de: 'Aktive Alarme (Liste)' }, 'json', 'string'),
];

const CHANNELS: Record<string, Name> = {
    battery: { en: 'Battery', de: 'Batterie' },
    starter: { en: 'Starter battery', de: 'Starterbatterie' },
    solar: { en: 'Solar', de: 'Solar' },
    load: { en: 'Consumption', de: 'Verbrauch' },
    inverter: { en: 'Inverter/charger', de: 'Wechselrichter/Ladegerät' },
    shore: { en: 'Shore power', de: 'Landstrom' },
};

const FIXED: ObjectDefinition[] = [
    state('battery.soc', { en: 'State of charge', de: 'Ladestand' }, 'value.battery', 'number', '%'),
    state('battery.voltage', { en: 'Voltage', de: 'Spannung' }, 'value.voltage', 'number', 'V'),
    state('battery.current', { en: 'Current (+ = charging)', de: 'Strom (+ = laden)' }, 'value.current', 'number', 'A'),
    state('battery.power', { en: 'Power (+ = charging)', de: 'Leistung (+ = laden)' }, 'value.power', 'number', 'W'),
    state('battery.timeToGo', { en: 'Time to go', de: 'Restlaufzeit' }, 'value.interval', 'number', 'h'),
    state('starter.voltage', { en: 'Voltage', de: 'Spannung' }, 'value.voltage', 'number', 'V'),
    state('solar.power', { en: 'Power', de: 'Leistung' }, 'value.power', 'number', 'W'),
    state('solar.yieldToday', { en: 'Yield today', de: 'Ertrag heute' }, 'value.energy', 'number', 'kWh'),
    state('load.dc', { en: '12 V consumption', de: 'Verbrauch 12 V' }, 'value.power', 'number', 'W'),
    state('load.ac', { en: '230 V consumption', de: 'Verbrauch 230 V' }, 'value.power', 'number', 'W'),
    state('inverter.state', { en: 'State', de: 'Zustand' }, 'value', 'number', undefined, INVERTER_STATES),
    state('inverter.mode', { en: 'Switch position', de: 'Schalterstellung' }, 'value', 'number', undefined, MODES),
    state('shore.connected', { en: 'Connected', de: 'Angeschlossen' }, 'indicator.connected', 'boolean'),
    state('shore.power', { en: 'Power', de: 'Leistung' }, 'value.power', 'number', 'W'),
];

const SENSOR: Record<string, (id: string) => ObjectDefinition> = {
    name: id => state(id, { en: 'Name', de: 'Name' }, 'info.name', 'string'),
    level: id => state(id, { en: 'Level', de: 'Füllstand' }, 'value.fill', 'number', '%'),
    remaining: id => state(id, { en: 'Content', de: 'Inhalt' }, 'value', 'number', 'l'),
    type: id => state(id, { en: 'Content type', de: 'Art' }, 'value', 'number', undefined, FLUIDS),
    temperature: id => state(id, { en: 'Temperature', de: 'Temperatur' }, 'value.temperature', 'number', '°C'),
    humidity: id => state(id, { en: 'Humidity', de: 'Luftfeuchtigkeit' }, 'value.humidity', 'number', '%'),
};

const fixedById = new Map(FIXED.map(d => [d.id, d]));

/**
 * Objects needed for one state, parents first.
 *
 * @param id - State id from the mapping
 * @param sensorName - Name of the tank or sensor
 */
export function objectsFor(id: string, sensorName?: string): ObjectDefinition[] {
    const parts = id.split('.');
    const fixed = fixedById.get(id);
    if (fixed) {
        return [channel(parts[0], CHANNELS[parts[0]]), fixed];
    }
    const make = SENSOR[parts[2]];
    if (parts.length !== 3 || !make) {
        return [];
    }
    const folder: Name =
        parts[0] === 'tanks' ? { en: 'Tanks', de: 'Tanks' } : { en: 'Temperatures', de: 'Temperaturen' };
    return [
        { id: parts[0], obj: { type: 'folder', common: { name: folder }, native: {} } },
        channel(`${parts[0]}.${parts[1]}`, sensorName ?? parts[1]),
        make(id),
    ];
}
