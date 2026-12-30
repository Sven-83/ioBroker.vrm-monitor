import { expect } from 'chai';
import { readConfig } from './config';
import { VrmService, type ServiceClient, type ServiceHost } from './service';
import { VrmError } from './vrm-client';

const MIN = 60_000;
const T0 = 1_800_000_000;

class Host implements ServiceHost {
    objects = new Map<string, ioBroker.SettableObject>();
    states = new Map<string, ioBroker.StateValue>();
    writes = 0;
    waits: number[] = [];
    logs: string[] = [];
    known: string[] = [];
    time = T0 * 1000;
    ensureObject({ id, obj }: { id: string; obj: ioBroker.SettableObject }): Promise<void> {
        this.objects.set(id, obj);
        return Promise.resolve();
    }
    write(id: string, value: ioBroker.StateValue): Promise<void> {
        this.states.set(id, value);
        this.writes++;
        return Promise.resolve();
    }
    knownStates = (): Promise<string[]> => Promise.resolve(this.known);
    schedule = (_callback: () => void, ms: number): void => void this.waits.push(ms);
    now = (): number => this.time;
    info = (text: string): void => void this.logs.push(`info ${text}`);
    warn = (text: string): void => void this.logs.push(`warn ${text}`);
}

const line = (service: string, path: string, rawValue: unknown, instance = 0): unknown => ({
    timestamp: T0,
    Device: 'D',
    instance,
    dbusServiceType: service,
    dbusPath: path,
    rawValue,
});

interface Data {
    records: unknown[];
    names?: unknown[];
    nameRequests: number;
    error?: Error;
}

function setup(): {
    host: Host;
    client: ServiceClient;
    service: VrmService;
    data: Data;
} {
    const data: Data = {
        nameRequests: 0,
        records: [line('battery', '/Soc', 80), line('tank', '/Level', 50, 3)],
    };
    const host = new Host();
    const client: ServiceClient = {
        getDiagnostics: () => (data.error ? Promise.reject(data.error) : Promise.resolve(data.records)),
        getDevices: () => {
            data.nameRequests++;
            return data.names ? Promise.resolve(data.names) : Promise.reject(new VrmError('network', 'x'));
        },
        getAlarmLog: () => Promise.resolve([{ started: 5, isActive: 1, description: 'x', device: 'y' }]),
    };
    return {
        host,
        client,
        data,
        service: new VrmService(host, client, { intervalMs: 5 * MIN, offlineAfterMs: 45 * MIN }),
    };
}

describe('service', () => {
    it('creates objects only for what exists and writes the values', async () => {
        const { host, service } = setup();
        await service.start();
        expect(host.states.get('battery.soc')).to.equal(80);
        expect(host.states.get('tanks.3.level')).to.equal(50);
        expect(host.states.get('sensors')).to.equal('{"tanks":["tanks.3"],"temperatures":[]}');
        expect(host.states.get('online')).to.equal(true);
        expect(host.states.get('alarms.active')).to.equal(1);
        expect(host.states.get('info.connection')).to.equal(true);
        expect(host.objects.has('starter.voltage')).to.equal(false);
        for (const id of host.states.keys()) {
            if (id !== 'info.connection') {
                expect(host.objects.has(id), id).to.equal(true);
                const parent = id.split('.').slice(0, -1).join('.');
                expect(!parent || host.objects.has(parent), parent).to.equal(true);
            }
        }
        const writable = [...host.objects].filter(([, obj]) => (obj.common as { write?: boolean }).write);
        expect(writable.map(([id]) => id)).to.deep.equal(['live.request']);
        expect(host.waits).to.deep.equal([5 * MIN]);
    });

    it('takes the names from the device list, once an hour, and lives without them', async () => {
        const { host, service, data } = setup();
        await service.start();
        expect(host.states.get('tanks.3.name')).to.equal('D 3');
        expect(host.states.get('info.connection')).to.equal(true);
        data.names = [{ name: 'D', instance: 3, customName: 'Fresh' }];
        await service.poll();
        await service.poll();
        expect(host.states.get('tanks.3.name')).to.equal('Fresh');
        expect(data.nameRequests).to.equal(2);
        data.names = undefined;
        host.time += 61 * MIN;
        await service.poll();
        expect(host.states.get('tanks.3.name')).to.equal('Fresh');
        expect(data.nameRequests).to.equal(3);
        expect(host.logs).to.deep.equal([]);
    });

    it('keeps a confirmed position until VRM has a newer one', async () => {
        const { host, service, data } = setup();
        const mode = (value: number, ts: number): unknown => ({
            ...(line('vebus', '/Mode', value, 276) as object),
            timestamp: ts,
        });
        data.records = [mode(3, T0 - 300)];
        await service.start();
        expect(service.isOnline).to.equal(true);
        await service.confirmMode(4);
        expect(host.states.get('inverter.mode')).to.equal(4);
        await service.poll();
        expect(host.states.get('inverter.mode')).to.equal(4);
        // somebody switched it on at the device
        data.records = [mode(3, T0 + 600)];
        await service.poll();
        expect(host.states.get('inverter.mode')).to.equal(3);
        host.time += 120 * MIN;
        await service.poll();
        expect(service.isOnline).to.equal(false);
    });

    it('confirms a command for the position that is already set', async () => {
        const { host, service } = setup();
        await service.start();
        await service.confirmMode(3);
        const before = host.writes;
        await service.confirmMode(3);
        expect(host.writes).to.equal(before + 1);
    });

    it('writes nothing when nothing changed', async () => {
        const { host, service } = setup();
        await service.start();
        const before = host.writes;
        await service.poll();
        expect(host.writes).to.equal(before);
    });

    it('turns offline when the values get too old, also without an answer', async () => {
        const { host, service, data } = setup();
        await service.start();
        host.time += 46 * MIN;
        await service.poll();
        expect(host.states.get('online')).to.equal(false);
        expect(host.states.get('info.connection')).to.equal(true);
        expect(host.states.get('battery.soc')).to.equal(80);

        const second = setup();
        await second.service.start();
        second.data.error = new VrmError('network', 'VRM is not reachable');
        second.host.time += 46 * MIN;
        await second.service.poll();
        expect(second.host.states.get('online')).to.equal(false);
        expect(second.host.states.get('info.connection')).to.equal(false);
        expect(data.error).to.equal(undefined);
    });

    it('clears a sensor that is gone, also after a restart', async () => {
        const { host, service, data } = setup();
        host.known = ['tanks.7.level', 'info.connection'];
        await service.start();
        expect(host.states.get('tanks.7.level')).to.equal(null);
        data.records = [line('battery', '/Soc', 80)];
        await service.poll();
        expect(host.states.get('tanks.3.level')).to.equal(null);
        expect(host.states.get('info.connection')).to.equal(true);
    });

    it('waits longer after each failure, logs a problem once and recovers', async () => {
        const { host, service, data } = setup();
        await service.start();
        data.error = new VrmError('network', 'VRM is not reachable');
        for (let i = 0; i < 6; i++) {
            await service.poll();
        }
        expect(host.waits.slice(1).map(w => w / MIN)).to.deep.equal([5, 10, 20, 40, 60, 60]);
        expect(host.logs).to.deep.equal(['warn VRM is not reachable']);
        data.error = undefined;
        await service.poll();
        expect(host.waits.at(-1)).to.equal(5 * MIN);
        expect(host.logs.at(-1)).to.equal('info VRM answers again');
        expect(host.states.get('info.connection')).to.equal(true);
    });

    it('asks only once an hour with a refused token and respects Retry-After', async () => {
        const { host, service, data } = setup();
        data.error = new VrmError('auth', 'refused');
        await service.start();
        expect(host.waits.at(-1)).to.equal(60 * MIN);
        data.error = new VrmError('rate', 'too many', 90 * MIN);
        await service.poll();
        expect(host.waits.at(-1)).to.equal(90 * MIN);
    });

    it('treats an installation without values as a problem', async () => {
        const { host, service, data } = setup();
        data.records = [];
        await service.start();
        expect(host.states.get('info.connection')).to.equal(false);
        expect(host.states.has('online')).to.equal(false);
    });

    it('shows live values at once and does not fall back to older ones', async () => {
        const { host, service, data } = setup();
        const soc = (value: number, after: number): Parameters<VrmService['showLive']>[0] => [
            { service: 'battery', path: '/Soc', instance: 0, value, ts: (T0 + after) * 1000 },
        ];
        await service.showLive(soc(70, 5));
        expect(host.states.has('battery.soc')).to.equal(false);
        await service.start();
        expect(host.states.get('battery.soc')).to.equal(70);
        await service.showLive(soc(85, 60));
        expect(host.states.get('battery.soc')).to.equal(85);
        expect(host.states.get('lastUpdate')).to.equal((T0 + 60) * 1000);
        expect(host.states.get('tanks.3.level')).to.equal(50);
        // VRM still answers with the old value
        await service.poll();
        expect(host.states.get('battery.soc')).to.equal(85);
        data.records = [{ ...(line('battery', '/Soc', 86) as object), timestamp: T0 + 900 }];
        await service.poll();
        expect(host.states.get('battery.soc')).to.equal(86);
    });

    it('does nothing after stop', async () => {
        const { host, service } = setup();
        await service.start();
        service.stop();
        const { writes } = host;
        await service.poll();
        expect(host.writes).to.equal(writes);
        expect(host.waits).to.have.length(1);
    });
});

describe('config', () => {
    it('checks and limits the settings', () => {
        expect(readConfig({ idSite: ' 12 ', token: ' Token abc ', interval: 0, offlineAfter: 'x' })).to.deep.equal({
            idSite: '12',
            token: 'abc',
            intervalMs: 2 * MIN,
            offlineAfterMs: 45 * MIN,
        });
        for (const native of [
            {},
            { idSite: '1' },
            { token: 'a' },
            { idSite: '1/../2', token: 'a' },
            { idSite: '1', token: 'a\nb' },
        ]) {
            expect(readConfig(native)).to.have.property('problem');
        }
    });
});
