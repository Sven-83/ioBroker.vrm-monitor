import { expect } from 'chai';
import {
    Notifier,
    notifyInstance,
    notifyUsers,
    parseMemory,
    remainingText,
    type BatteryView,
    type MessageKind,
} from './notifier';

const H = 3600_000;

interface Box {
    sent: string[];
    logs: string[];
    stored: unknown;
    time: number;
    fail: boolean;
}

type See = (v?: Partial<BatteryView>) => Promise<void>;

function setup(
    kinds: MessageKind[] = ['low', 'critical', 'contact'],
    stored: unknown = undefined,
): { box: Box; make: () => Promise<See> } {
    const box = {
        sent: [] as string[],
        logs: [] as string[],
        stored,
        time: 1_800_000_000_000,
        fail: false,
    };
    const make = async (): Promise<(v?: Partial<BatteryView>) => Promise<void>> => {
        const n = new Notifier(
            {
                send: text => {
                    if (box.fail) {
                        return Promise.reject(new Error('telegram.0 is not running'));
                    }
                    box.sent.push(text);
                    return Promise.resolve();
                },
                read: () => Promise.resolve(box.stored),
                write: value => {
                    box.stored = value;
                    return Promise.resolve();
                },
                now: () => box.time,
                info: () => undefined,
                warn: text => void box.logs.push(text),
            },
            { kinds: new Set(kinds), german: true },
        );
        await n.start();
        return (v = {}) =>
            n.observe({ soc: 50, power: -21, timeToGo: undefined, shore: false, lastUpdate: box.time, ...v });
    };
    return { box, make };
}

describe('notifier', () => {
    it('reports 20 % and 10 % once each', async () => {
        const { box, make } = setup();
        const see = await make();
        for (const soc of [21, 20, 19, 18, 21, 20, 11, 10, 9, 5]) {
            await see({ soc, timeToGo: 25 });
        }
        expect(box.sent).to.deep.equal([
            '🔋 Wohnmobil: Akku bei 20 %. Kein Landstrom. Reicht noch etwa 25 Stunden.',
            '🚨 Wohnmobil: Akku fast leer, nur noch 10 %. Kein Landstrom. Reicht noch etwa 25 Stunden. Bitte bald laden.',
        ]);
    });

    it('is armed again only above 30 %', async () => {
        const { box, make } = setup();
        const see = await make();
        for (const soc of [20, 30, 20]) {
            await see({ soc });
        }
        expect(box.sent).to.have.length(1);
        await see({ soc: 31 });
        await see({ soc: 20 });
        expect(box.sent).to.have.length(2);
    });

    it('sends only the serious one when both are due', async () => {
        const { box, make } = setup();
        await (
            await make()
        )({ soc: 8 });
        expect(box.sent).to.have.length(1);
        expect(box.sent[0]).to.contain('fast leer');
    });

    it('says nothing while charging, but afterwards', async () => {
        const { box, make } = setup();
        const see = await make();
        await see({ soc: 15, power: 600, shore: true });
        expect(box.sent).to.deep.equal([]);
        await see({ soc: 16, power: -20 });
        expect(box.sent).to.have.length(1);
    });

    it('never reports missing shore power on its own', async () => {
        const { box, make } = setup();
        const see = await make();
        for (let i = 0; i < 10; i++) {
            box.time += H;
            await see({ soc: 90, shore: false });
        }
        expect(box.sent).to.deep.equal([]);
    });

    it('reports a lost contact only with a low battery, once and after two hours', async () => {
        const { box, make } = setup();
        const see = await make();
        const last = box.time;
        box.time += 1.9 * H;
        await see({ soc: 29, lastUpdate: last });
        expect(box.sent).to.deep.equal([]);
        box.time += 0.2 * H;
        await see({ soc: 29, lastUpdate: last });
        await see({ soc: 29, lastUpdate: last });
        expect(box.sent).to.deep.equal(['📵 Wohnmobil: kein Kontakt mehr. Der Akku war zuletzt bei 29 %.']);
        // back again, then lost again
        await see({ soc: 28 });
        const again = box.time;
        box.time += 3 * H;
        await see({ soc: 28, lastUpdate: again });
        expect(box.sent).to.have.length(2);
        await see({ soc: 30, lastUpdate: again });
        expect(box.sent).to.have.length(2);
    });

    it('a full camper without contact stays silent', async () => {
        const { box, make } = setup();
        const see = await make();
        await see({ soc: 100, lastUpdate: box.time - 48 * H });
        expect(box.sent).to.deep.equal([]);
    });

    it('does not repeat after a restart', async () => {
        const { box, make } = setup();
        await (
            await make()
        )({ soc: 19 });
        await (
            await make()
        )({ soc: 18 });
        expect(box.sent).to.have.length(1);
    });

    it('tries again when the message did not arrive and logs it once', async () => {
        const { box, make } = setup();
        const see = await make();
        box.fail = true;
        await see({ soc: 19 });
        await see({ soc: 19 });
        expect(box.logs).to.deep.equal(['Message not sent: telegram.0 is not running']);
        box.fail = false;
        await see({ soc: 19 });
        await see({ soc: 19 });
        expect(box.sent).to.have.length(1);
    });

    it('a switched off message is skipped, the others still come', async () => {
        const { box, make } = setup(['critical']);
        const see = await make();
        await see({ soc: 19 });
        await see({ soc: 9 });
        expect(box.sent).to.have.length(1);
        expect(box.sent[0]).to.contain('fast leer');
    });

    it('a missing state of charge changes nothing', async () => {
        const { box, make } = setup();
        const see = await make();
        await see({ soc: 19 });
        await see({ soc: undefined });
        await see({ soc: 19 });
        expect(box.sent).to.have.length(1);
    });

    it('helpers', () => {
        expect(remainingText(1, true)).to.equal(' Reicht noch etwa 1 Stunde.');
        expect(remainingText(48, true)).to.equal(' Reicht noch etwa 2 Tage.');
        for (const h of [undefined, 0, -1, 999]) {
            expect(remainingText(h, true)).to.equal('');
        }
        for (const bad of ['x', '{', 'null', 7, undefined, '{"stage":9}']) {
            expect(parseMemory(bad)).to.deep.equal({ stage: 0, contact: false });
        }
        expect(notifyInstance('')).to.equal('telegram.0');
        expect(notifyInstance('telegram.0; x')).to.equal(undefined);
        expect(notifyUsers('a, b,,a')).to.deep.equal(['a', 'b']);
    });
});
