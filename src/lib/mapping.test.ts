import { expect } from 'chai';
import { activeAlarms, mapDiagnostics, mapNames } from './mapping';

const NOW = 1_800_000_000;

function rec(
    dbusServiceType: string | null,
    dbusPath: string | null,
    rawValue: unknown,
    more: Record<string, unknown> = {},
): Record<string, unknown> {
    return {
        timestamp: NOW,
        Device: 'Device',
        instance: 0,
        formatWithUnit: '%.1F',
        dbusServiceType,
        dbusPath,
        rawValue,
        ...more,
    };
}

describe('mapping', () => {
    it('reads battery, solar, consumption and inverter', () => {
        const { values, lastUpdate } = mapDiagnostics([
            rec('system', '/Dc/Battery/Soc', '99.96'),
            rec('battery', '/Soc', 12),
            rec('battery', '/Dc/0/Voltage', '13.624'),
            rec('battery', '/Dc/0/Current', -0.9),
            rec('battery', '/TimeToGo', '214.2', { formatWithUnit: '%.2F h' }),
            rec('battery', '/Dc/1/Voltage', '12.61'),
            rec('solarcharger', '/Yield/Power', 40, { instance: 1 }),
            rec('solarcharger', '/Yield/Power', '25', { instance: 2 }),
            rec('solarcharger', '/History/Daily/0/Yield', 0.12, { instance: 1 }),
            rec('solarcharger', '/History/Daily/0/Yield', 0.3, { instance: 2 }),
            rec('system', '/Dc/System/Power', 12),
            rec('system', '/Ac/Consumption/L1/Power', 5),
            rec('vebus', '/State', '5', { instance: 276 }),
            rec('vebus', '/Mode', 3, { instance: 276 }),
            rec('com.victronenergy.vebus', '/Ac/ActiveIn/L1/P', 38, { instance: 276 }),
        ]);
        expect(lastUpdate).to.equal(NOW * 1000);
        expect(Object.fromEntries(values)).to.deep.equal({
            'battery.soc': 100,
            'battery.voltage': 13.62,
            'battery.current': -0.9,
            'battery.power': -12,
            'battery.timeToGo': 214.2,
            'starter.voltage': 12.61,
            'solar.power': 65,
            'solar.yieldToday': 0.42,
            'load.dc': 12,
            'load.ac': 5,
            'inverter.state': 5,
            'inverter.mode': 3,
            'shore.power': 38,
        });
    });

    it('converts a time to go in seconds', () => {
        const { values } = mapDiagnostics([rec('battery', '/TimeToGo', 7200, { formatWithUnit: '%d s' })]);
        expect(values.get('battery.timeToGo')).to.equal(2);
    });

    it('recognises shore power in every form the devices send', () => {
        const shore = (path: string, value: unknown, service = 'vebus'): unknown =>
            mapDiagnostics([rec(service, path, value)]).values.get('shore.connected');
        expect(shore('/Ac/ActiveIn/Connected', 1)).to.equal(true);
        expect(shore('/Ac/ActiveIn/Connected', '0')).to.equal(false);
        expect(shore('/Ac/ActiveIn/ActiveInput', 0)).to.equal(true);
        expect(shore('/Ac/ActiveIn/ActiveInput', 240)).to.equal(false);
        expect(shore('/Ac/ActiveIn/Source', 3, 'system')).to.equal(true);
        expect(shore('/Ac/ActiveIn/Source', 240, 'system')).to.equal(false);
        expect(shore('/Ac/ActiveIn/L1/V', 227)).to.equal(true);
        expect(shore('/Ac/ActiveIn/L1/V', 0)).to.equal(false);
        expect(shore('/State', 9)).to.equal(undefined);
    });

    it('reads tanks and temperatures with their names', () => {
        const { values, tanks, temperatures } = mapDiagnostics([
            rec('tank', '/Level', 86, { instance: 21, formatWithUnit: '%.0F %%' }),
            rec('tank', '/CustomName', ' Gas right ', { instance: 21, formatWithUnit: '%s' }),
            rec('tank', '/Remaining', '0.009', { instance: 21, formatWithUnit: '%.3F m3' }),
            rec('tank', '/FluidType', 8, { instance: 21 }),
            rec('tank', '/Level', 1, { instance: 3 }),
            rec('tank', '/Remaining', 1, { instance: 3, formatWithUnit: '%.0F L' }),
            rec('tank', '/CustomName', 'no level', { instance: 9 }),
            rec('temperature', '/Temperature', '7.26', { instance: 24 }),
            rec('temperature', '/Humidity', 78.4, { instance: 24 }),
        ]);
        expect(tanks).to.deep.equal([
            { id: 'tanks.3', name: 'Device 3' },
            { id: 'tanks.21', name: 'Gas right' },
        ]);
        expect(values.get('tanks.21.remaining')).to.equal(9);
        expect(values.get('tanks.3.remaining')).to.equal(1);
        expect(values.get('tanks.21.type')).to.equal(8);
        expect(temperatures).to.deep.equal([{ id: 'temperatures.24', name: 'Device 24' }]);
        expect(values.get('temperatures.24.temperature')).to.equal(7.3);
        expect(values.get('temperatures.24.humidity')).to.equal(78);
    });

    it('uses the names of the device list, but not those of another device', () => {
        const names = mapNames([
            { name: 'device', instance: 24, customName: ' Inside ' },
            { name: 'Other', instance: 25, customName: 'wrong' },
            { name: 'Device', instance: 26, customName: null },
            null,
            7,
        ]);
        const { temperatures } = mapDiagnostics(
            [24, 25, 26].map(instance => rec('temperature', '/Temperature', 5, { instance })),
            names,
        );
        expect(temperatures.map(t => t.name)).to.deep.equal(['Inside', 'Device 25', 'Device 26']);
    });

    it('ignores devices that stopped sending days ago', () => {
        const { tanks } = mapDiagnostics([
            rec('battery', '/Soc', 50),
            rec('tank', '/Level', 5, { timestamp: NOW - 3 * 86400 }),
        ]);
        expect(tanks).to.deep.equal([]);
    });

    it('survives nonsense', () => {
        const { values, lastUpdate } = mapDiagnostics([
            null,
            'x',
            7,
            [],
            {},
            rec(null, null, 1),
            rec('battery', '/Soc', ''),
            rec('battery', '/Soc', null),
            rec('battery', '/Dc/0/Voltage', 'NaN'),
            rec('battery', '/Dc/0/Voltage', {}),
        ]);
        expect(values.size).to.equal(0);
        expect(lastUpdate).to.equal(NOW * 1000);
        expect(mapDiagnostics([]).lastUpdate).to.equal(0);
    });

    it('picks active alarms only', () => {
        expect(
            activeAlarms([
                { started: 100, cleared: null, isActive: 1, description: 'High DC Voltage: Alarm', device: 'VE.Bus' },
                { started: 90, cleared: 95, isActive: 0, description: 'old' },
                { started: 80, cleared: null, description: 'without flag' },
                { started: 70, cleared: 75, description: 'without flag, cleared' },
                null,
            ]),
        ).to.deep.equal([
            { text: 'High DC Voltage: Alarm', device: 'VE.Bus', since: 100_000 },
            { text: 'without flag', device: '', since: 80_000 },
        ]);
    });
});
