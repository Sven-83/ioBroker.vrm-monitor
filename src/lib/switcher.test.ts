import { expect } from 'chai';
import { EventEmitter } from 'node:events';
import { brokerUrl, setMode, SwitchError, type Connection, type SwitchProblem } from './switcher';

const ACCESS = { portalId: 'c0619ab00000', user: 'user@example.com', token: 'not-real' };
const TIMES = { find: 60, settle: 5, confirm: 60 };
const N = `N/${ACCESS.portalId}/vebus/`;

class Broker extends EventEmitter implements Connection {
    url = '';
    login: { username: string; password: string } = { username: '', password: '' };
    topics: string[] = [];
    sent: { topic: string; payload: string; retain: boolean }[] = [];
    ended = 0;
    /** Current position per device */
    modes: Record<string, number>;
    locked = false;
    obeys = true;
    constructor(modes: Record<string, number> = { 276: 3 }) {
        super();
        this.modes = modes;
    }
    connect = (url: string, login: { username: string; password: string }): Connection => {
        this.url = url;
        this.login = login;
        setImmediate(() => this.emit('connect'));
        return this;
    };
    say(path: string, value: unknown): void {
        this.emit('message', `${N}${path}`, Buffer.from(JSON.stringify({ value })));
    }
    subscribe(topics: string[], callback: (error: Error | null) => void): void {
        this.topics = topics;
        callback(null);
    }
    publish(topic: string, payload: string, options: { retain: boolean }): void {
        this.sent.push({ topic, payload, retain: options.retain });
        setImmediate(() => {
            if (topic.startsWith('R/')) {
                for (const [instance, mode] of Object.entries(this.modes)) {
                    this.say(`${instance}/Mode`, mode);
                    this.say(`${instance}/ModeIsAdjustable`, this.locked ? 0 : 1);
                }
            } else if (this.obeys) {
                this.say(`${topic.split('/')[3]}/Mode`, (JSON.parse(payload) as { value: number }).value);
            }
        });
    }
    end(): void {
        this.ended++;
    }
    get commands(): string[] {
        return this.sent.filter(s => s.topic.startsWith('W/')).map(s => `${s.topic} ${s.payload}`);
    }
}

const run = (broker: Broker, mode: number, signal = new AbortController().signal): Promise<string> =>
    setMode(mode, ACCESS, broker.connect, signal, TIMES);

async function problem(promise: Promise<unknown>): Promise<SwitchProblem> {
    try {
        await promise;
    } catch (error) {
        expect(error).to.be.instanceOf(SwitchError);
        return (error as SwitchError).problem;
    }
    throw new Error('expected a failure');
}

describe('switcher', () => {
    it('sends the command once, not retained, and waits for the device', async () => {
        for (const mode of [1, 2, 4]) {
            const broker = new Broker();
            expect(await run(broker, mode)).to.equal('switched');
            expect(broker.commands).to.deep.equal([`W/${ACCESS.portalId}/vebus/276/Mode {"value":${mode}}`]);
            expect(broker.sent.every(s => !s.retain)).to.equal(true);
            expect(broker.ended).to.equal(1);
            expect(broker.login).to.deep.equal({ username: ACCESS.user, password: 'Token not-real' });
        }
    });

    it('sends nothing when the position is already set', async () => {
        const broker = new Broker();
        expect(await run(broker, 3)).to.equal('unchanged');
        expect(broker.commands).to.deep.equal([]);
    });

    it('refuses anything that is not a position, without connecting', async () => {
        for (const mode of [0, 5, 3.5, NaN, '4' as unknown as number]) {
            const broker = new Broker();
            expect(await problem(run(broker, mode))).to.equal('invalid');
            expect(broker.url).to.equal('');
        }
    });

    it('does not switch when it is locked, unclear or missing', async () => {
        const locked = new Broker();
        locked.locked = true;
        expect(await problem(run(locked, 4))).to.equal('locked');
        const two = new Broker({ 276: 3, 277: 3 });
        expect(await problem(run(two, 4))).to.equal('ambiguous');
        const none = new Broker({});
        expect(await problem(run(none, 4))).to.equal('noDevice');
        for (const broker of [locked, two, none]) {
            expect(broker.commands).to.deep.equal([]);
            expect(broker.ended).to.equal(1);
        }
    });

    it('reports a device that does not follow and does not repeat the command', async () => {
        const broker = new Broker();
        broker.obeys = false;
        expect(await problem(run(broker, 4))).to.equal('timeout');
        expect(broker.commands).to.have.length(1);
        broker.emit('connect');
        await new Promise(r => setTimeout(r, 20));
        expect(broker.commands).to.have.length(1);
    });

    it('tells a refused login from a missing connection', async () => {
        for (const [code, expected] of [
            [5, 'login'],
            [4, 'login'],
            ['ECONNREFUSED', 'network'],
        ] as const) {
            const broker = new Broker();
            const result = problem(run(broker, 4));
            broker.emit('error', Object.assign(new Error('x'), { code }));
            expect(await result).to.equal(expected);
        }
        const broker = new Broker();
        const result = problem(run(broker, 4));
        broker.emit('close');
        expect(await result).to.equal('network');
    });

    it('ends with the adapter and sends nothing afterwards', async () => {
        const broker = new Broker();
        const abort = new AbortController();
        const result = problem(run(broker, 4, abort.signal));
        abort.abort();
        expect(await result).to.equal('aborted');
        await new Promise(r => setTimeout(r, 20));
        expect(broker.commands).to.deep.equal([]);
    });

    it('ignores messages of other installations and nonsense', async () => {
        const broker = new Broker({});
        const result = problem(run(broker, 4));
        await new Promise(r => setTimeout(r, 5));
        broker.emit('message', 'N/other/vebus/276/Mode', Buffer.from('{"value":3}'));
        broker.emit('message', `${N}276/Mode`, Buffer.from('{'));
        broker.emit('message', `${N}276/Mode/x`, Buffer.from('{"value":3}'));
        expect(await result).to.equal('noDevice');
    });

    it('chooses the server by the portal id', () => {
        expect(brokerUrl('a')).to.equal('wss://webmqtt97.victronenergy.com:443/mqtt');
        expect(brokerUrl('AB ')).to.equal('wss://webmqtt67.victronenergy.com:443/mqtt');
    });
});
