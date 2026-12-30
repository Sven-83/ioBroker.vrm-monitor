import { expect } from 'chai';
import { EventEmitter } from 'node:events';
import { LIVE_PATHS, LiveReader, type LiveHost, type LiveValue } from './live';
import { mapDiagnostics, mergeLive } from './mapping';
import type { Connection } from './switcher';

const ID = 'c0619ab00000';
const MIN = 60_000;
const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

class Broker extends EventEmitter implements Connection {
    topics: string[] = [];
    sent: { topic: string; payload: string; retain: boolean }[] = [];
    ended = 0;
    subscribe(topics: string[], callback: (error: Error | null) => void): void {
        this.topics = topics;
        callback(null);
    }
    publish(topic: string, payload: string, options: { retain: boolean }): void {
        this.sent.push({ topic, payload, retain: options.retain });
    }
    end(): void {
        this.ended++;
        this.emit('close');
    }
    say(path: string, value: unknown, id = ID): void {
        this.emit('message', `N/${id}/${path}`, Buffer.from(JSON.stringify({ value })));
    }
}

/** Clock with timers that only run when the test moves it */
class Host implements LiveHost {
    time = 1_800_000_000_000;
    brokers: Broker[] = [];
    batches: LiveValue[][] = [];
    states: boolean[] = [];
    accessFails = false;
    private timers = new Map<number, { at: number; callback: () => void }>();
    private next = 1;
    access = (): Promise<{ portalId: string; user: string; token: string }> =>
        this.accessFails
            ? Promise.reject(new Error('x'))
            : Promise.resolve({ portalId: ID, user: 'user@example.com', token: 'not-real' });
    connect = (): Connection => {
        const broker = new Broker();
        this.brokers.push(broker);
        return broker;
    };
    values = (list: LiveValue[]): void => void this.batches.push(list);
    active = (on: boolean): void => void this.states.push(on);
    setTimer = (callback: () => void, ms: number): unknown => {
        this.timers.set(this.next, { at: this.time + ms, callback });
        return this.next++;
    };
    clearTimer = (timer: unknown): void => void this.timers.delete(timer as number);
    now = (): number => this.time;
    debug = (): void => undefined;
    get waiting(): number {
        return this.timers.size;
    }
    async forward(ms: number): Promise<void> {
        const end = this.time + ms;
        for (;;) {
            const due = [...this.timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) {
                break;
            }
            this.timers.delete(due[0]);
            this.time = Math.max(this.time, due[1].at);
            due[1].callback();
            await tick();
        }
        this.time = end;
    }
}

async function open(): Promise<{ host: Host; reader: LiveReader; broker: Broker }> {
    const host = new Host();
    const reader = new LiveReader(host);
    reader.request(3 * MIN);
    await tick();
    const broker = host.brokers[0];
    broker.emit('connect');
    return { host, reader, broker };
}

describe('live values', () => {
    it('asks once for everything, then only keeps the device awake', async () => {
        const { host, broker } = await open();
        expect(broker.topics).to.include(`N/${ID}/vebus/+/Ac/ActiveIn/Connected`);
        for (let i = 0; i < 4; i++) {
            broker.say('system/0/Dc/Battery/Soc', 80 + i);
            await host.forward(20_000);
        }
        expect(broker.sent.map(s => [s.topic, s.payload])).to.deep.equal([
            [`R/${ID}/keepalive`, ''],
            [`R/${ID}/keepalive`, '{"keepalive-options":["suppress-republish"]}'],
            [`R/${ID}/keepalive`, '{"keepalive-options":["suppress-republish"]}'],
        ]);
        expect(broker.sent.some(s => s.retain)).to.equal(false);
    });

    it('never sends a command to the device', async () => {
        const { host, broker } = await open();
        broker.say('vebus/276/Mode', 3);
        await host.forward(5 * MIN);
        expect(broker.sent.every(s => s.topic === `R/${ID}/keepalive`)).to.equal(true);
    });

    it('collects the values and keeps the newest of each', async () => {
        const { host, broker } = await open();
        broker.say('system/0/Dc/Battery/Power', 100);
        broker.say('system/0/Dc/Battery/Power', 120);
        broker.say('vebus/276/Ac/ActiveIn/L1/P', null);
        expect(host.batches).to.have.length(0);
        await host.forward(2000);
        expect(host.batches).to.have.length(1);
        expect(host.batches[0].map(v => [v.service, v.path, v.instance, v.value])).to.deep.equal([
            ['system', '/Dc/Battery/Power', 0, 120],
            ['vebus', '/Ac/ActiveIn/L1/P', 276, null],
        ]);
        expect(host.states).to.deep.equal([true]);
    });

    it('ignores other devices, unknown paths and unusable values', async () => {
        const { host, broker } = await open();
        broker.say('system/0/Dc/Battery/Soc', 5, 'other');
        broker.say('system/0/Serial', 5);
        broker.say('constructor/0/name', 5);
        broker.say('system/x/Dc/Battery/Soc', 5);
        broker.say('system/0/Dc/Battery/Soc', 'high');
        broker.emit('message', `N/${ID}/system/0/Dc/Battery/Soc`, Buffer.from('{'));
        await host.forward(10_000);
        expect(host.batches).to.deep.equal([]);
        expect(host.states).to.deep.equal([]);
    });

    it('ends after the requested time and leaves nothing behind', async () => {
        const { host, broker } = await open();
        for (let i = 0; i < 12; i++) {
            broker.say('system/0/Dc/Battery/Soc', 80);
            await host.forward(20_000);
        }
        expect(broker.ended).to.equal(1);
        expect(host.states).to.deep.equal([true, false]);
        expect(host.waiting).to.equal(0);
        expect(host.brokers).to.have.length(1);
    });

    it('a repeated request goes on with the same connection, a shorter one does not cut it', async () => {
        const { host, reader, broker } = await open();
        reader.request(10 * MIN);
        reader.request(MIN);
        for (let i = 0; i < 27; i++) {
            broker.say('system/0/Dc/Battery/Soc', 80);
            await host.forward(20_000);
        }
        expect(broker.ended).to.equal(0);
        expect(host.brokers).to.have.length(1);
        await host.forward(2 * MIN);
        expect(broker.ended).to.equal(1);
    });

    it('tries again a few times, then gives up until the next request', async () => {
        const { host, reader } = await open();
        reader.request(60 * MIN);
        for (let i = 0; i < 10; i++) {
            host.brokers.at(-1)?.emit('close');
            await host.forward(MIN);
        }
        expect(host.brokers).to.have.length(4);
        expect(host.waiting).to.equal(0);
        reader.request(MIN);
        await tick();
        expect(host.brokers).to.have.length(5);
    });

    it('does not repeat a refused login', async () => {
        const { host, broker } = await open();
        broker.emit('error', Object.assign(new Error('refused'), { code: 5 }));
        await host.forward(5 * MIN);
        expect(host.brokers).to.have.length(1);
        expect(host.waiting).to.equal(0);
    });

    it('is not "live" any more when the device goes silent', async () => {
        const { host, broker } = await open();
        broker.say('system/0/Dc/Battery/Soc', 80);
        await host.forward(46_000);
        expect(host.states).to.deep.equal([true, false]);
        expect(broker.ended).to.equal(1);
    });

    it('stops with the adapter, also while the login data is on its way', async () => {
        const host = new Host();
        const reader = new LiveReader(host);
        reader.request(MIN);
        reader.stop();
        await tick();
        reader.request(MIN);
        await tick();
        expect(host.brokers).to.have.length(0);
        expect(host.waiting).to.equal(0);
    });

    it('survives missing login data', async () => {
        const host = new Host();
        host.accessFails = true;
        new LiveReader(host).request(2 * MIN);
        await tick();
        await host.forward(5 * MIN);
        expect(host.brokers).to.have.length(0);
        expect(host.waiting).to.equal(0);
    });
});

describe('live values over stored values', () => {
    const T = 1_800_000_000;
    const line = (service: string, path: string, rawValue: unknown, instance = 0, unit = ''): unknown => ({
        timestamp: T,
        Device: 'D',
        instance,
        dbusServiceType: service,
        dbusPath: path,
        rawValue,
        formatWithUnit: `%s ${unit}`,
    });
    const live = (service: string, path: string, value: number | null, after: number, instance = 0): LiveValue => ({
        service,
        path,
        instance,
        value,
        ts: (T + after) * 1000,
    });

    it('the newer value wins in both directions', () => {
        const records = [line('system', '/Dc/Battery/Soc', 80), line('system', '/Dc/Battery/Power', -20)];
        const result = mapDiagnostics(
            mergeLive(records, [
                live('system', '/Dc/Battery/Soc', 81, 60),
                live('system', '/Dc/Battery/Power', 100, -60),
            ]),
        );
        expect(result.values.get('battery.soc')).to.equal(81);
        expect(result.values.get('battery.power')).to.equal(-20);
        expect(result.lastUpdate).to.equal((T + 60) * 1000);
    });

    it('adds values VRM has not stored yet', () => {
        const merged = mergeLive(
            [line('system', '/Dc/Battery/Soc', 80)],
            [live('vebus', '/Ac/ActiveIn/Connected', 1, 60, 276)],
        );
        expect(mapDiagnostics(merged).values.get('shore.connected')).to.equal(true);
    });

    it('never counts a solar charger twice', () => {
        const records = [line('solarcharger', '/Yield/Power', 50, 1), line('solarcharger', '/Yield/Power', 60, 2)];
        const merged = mergeLive(records, [
            live('solarcharger', '/Yield/Power', 70, 60, 1),
            live('solarcharger', '/Yield/Power', 99, 60, 7),
        ]);
        expect(mapDiagnostics(merged).values.get('solar.power')).to.equal(130);
    });

    it('live time to go is in seconds, whatever unit VRM uses', () => {
        const merged = mergeLive([line('battery', '/TimeToGo', 5, 0, 'h')], [live('battery', '/TimeToGo', 7200, 60)]);
        expect(mapDiagnostics(merged).values.get('battery.timeToGo')).to.equal(2);
    });

    it('a value the device no longer knows disappears', () => {
        const merged = mergeLive(
            [line('battery', '/TimeToGo', 7200, 0, 's'), line('battery', '/Soc', 80)],
            [live('battery', '/TimeToGo', null, 60)],
        );
        expect(mapDiagnostics(merged).values.has('battery.timeToGo')).to.equal(false);
    });

    it('only asks for paths the mapping uses', () => {
        for (const [service, paths] of Object.entries(LIVE_PATHS)) {
            for (const path of paths) {
                const values = mapDiagnostics(mergeLive([line(service, path, 0)], [live(service, path, 1, 60)])).values;
                expect(values.size, service + path).to.be.greaterThan(0);
            }
        }
    });
});
