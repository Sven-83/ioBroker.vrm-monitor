import { expect } from 'chai';
import { VrmClient, VrmError, parseRetryAfter, type FetchFn } from './vrm-client';

const TOKEN = 'test-token-not-real';

interface Call {
    url: string;
    init: RequestInit;
}

function answer(status: number, body: unknown, calls: Call[] = [], headers: Record<string, string> = {}): FetchFn {
    return (url, init) => {
        calls.push({ url, init });
        return Promise.resolve(
            new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }),
        );
    };
}

async function failure(promise: Promise<unknown>): Promise<VrmError> {
    try {
        await promise;
    } catch (error) {
        expect(error).to.be.instanceOf(VrmError);
        return error as VrmError;
    }
    throw new Error('expected a failure');
}

describe('vrm-client', () => {
    it('reads with GET, sends the token only in the header and refuses redirects', async () => {
        const calls: Call[] = [];
        const client = new VrmClient(TOKEN, '1', answer(200, { success: true, records: [{}], num_records: 1 }, calls));
        expect(await client.getDiagnostics()).to.have.length(1);
        expect(calls).to.have.length(1);
        expect(calls[0].url).to.equal(
            'https://vrmapi.victronenergy.com/v2/installations/1/diagnostics?count=1000&page=1',
        );
        expect(calls[0].init.method).to.equal('GET');
        expect(calls[0].init.redirect).to.equal('error');
        expect((calls[0].init.headers as Record<string, string>)['x-authorization']).to.equal(`Token ${TOKEN}`);
    });

    it('reads the device list', async () => {
        const ok = { success: true, records: { devices: [{ name: 'x' }] } };
        expect(await new VrmClient(TOKEN, '1', answer(200, ok)).getDevices()).to.have.length(1);
        const bad = new VrmClient(TOKEN, '1', answer(200, { success: true, records: [] }));
        expect((await failure(bad.getDevices())).kind).to.equal('response');
    });

    it('reads user and portal id for switching', async () => {
        const urls: string[] = [];
        const make = (user: unknown, records: unknown): VrmClient =>
            new VrmClient(TOKEN, '7', url => {
                urls.push(url.split('/v2/')[1]);
                const body = url.endsWith('/me') ? { success: true, user } : { success: true, records };
                return Promise.resolve(new Response(JSON.stringify(body)));
            });
        const user = { id: 3, email: 'user@example.com' };
        const sites = [
            { idSite: 8, identifier: 'ffffffffffff' },
            { idSite: 7, identifier: 'c0619ab00000' },
        ];
        expect(await make(user, sites).getAccess()).to.deep.equal({ user: user.email, portalId: 'c0619ab00000' });
        expect(urls).to.deep.equal(['users/me', 'users/3/installations?idSite=7']);
        for (const [u, s] of [
            [{ id: '3/x', email: 'a' }, sites],
            [{ id: 3 }, sites],
            [user, [sites[0]]],
            [user, [{ idSite: 7, identifier: 'evil.example/#' }]],
        ]) {
            expect((await failure(make(u, s).getAccess())).kind).to.equal('response');
        }
    });

    it('reads further pages', async () => {
        let page = 0;
        const client = new VrmClient(TOKEN, '1', () => {
            page++;
            const records = new Array(page === 1 ? 1000 : 5).fill({});
            return Promise.resolve(new Response(JSON.stringify({ success: true, records, num_records: 1005 })));
        });
        expect(await client.getDiagnostics()).to.have.length(1005);
        expect(page).to.equal(2);
    });

    it('stops after five pages', async () => {
        let page = 0;
        const client = new VrmClient(TOKEN, '1', () => {
            page++;
            return Promise.resolve(
                new Response(JSON.stringify({ success: true, records: new Array(1000).fill({}), num_records: 1e9 })),
            );
        });
        await client.getDiagnostics();
        expect(page).to.equal(5);
    });

    it('tells the failures apart and never shows the token', async () => {
        for (const [status, kind] of [
            [401, 'auth'],
            [403, 'auth'],
            [429, 'rate'],
            [500, 'network'],
            [404, 'response'],
        ] as const) {
            const error = await failure(
                new VrmClient(TOKEN, '1', answer(status, { success: false, errors: TOKEN })).getDiagnostics(),
            );
            expect(error.kind).to.equal(kind);
            expect(error.message).to.not.contain(TOKEN);
        }
        const network = await failure(
            new VrmClient(TOKEN, '1', () => Promise.reject(new Error(`failed ${TOKEN}`))).getDiagnostics(),
        );
        expect(network.kind).to.equal('network');
        expect(network.message).to.not.contain(TOKEN);
    });

    it('takes over the waiting time of the server', async () => {
        const error = await failure(
            new VrmClient(TOKEN, '1', answer(429, {}, [], { 'retry-after': '120' })).getDiagnostics(),
        );
        expect(error.retryAfterMs).to.equal(120_000);
        expect(parseRetryAfter(null, 0)).to.equal(undefined);
        expect(parseRetryAfter('nonsense', 0)).to.equal(undefined);
        expect(parseRetryAfter('Thu, 01 Jan 1970 00:01:00 GMT', 0)).to.equal(60_000);
    });

    it('refuses unreadable answers', async () => {
        for (const body of ['<html>', '[]', 'null', '{"success":true}']) {
            expect((await failure(new VrmClient(TOKEN, '1', answer(200, body)).getDiagnostics())).kind).to.equal(
                'response',
            );
        }
    });

    it('an empty alarm log is no failure', async () => {
        for (const status of [200, 404]) {
            const client = new VrmClient(
                TOKEN,
                '1',
                answer(status, { success: false, error_code: 'no_results_found' }),
            );
            expect(await client.getAlarmLog()).to.deep.equal([]);
        }
    });

    it('reports a cancelled request as cancelled', async () => {
        const client = new VrmClient(
            TOKEN,
            '1',
            (_url, init) =>
                new Promise((_resolve, reject) =>
                    init.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
                ),
        );
        const running = failure(client.getDiagnostics());
        client.stop();
        expect((await running).kind).to.equal('aborted');
    });
});
