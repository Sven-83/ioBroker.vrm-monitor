/*
 * Small read-only client for the VRM API (https://vrm-api-docs.victronenergy.com).
 * Only GET requests; the token is sent in the header and never part of an error text.
 */

const BASE_URL = 'https://vrmapi.victronenergy.com/v2';
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 5_000_000;
const PAGE_SIZE = 1000;
const MAX_PAGES = 5;

/** fetch, replaceable for tests */
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** Kinds of failures the service has to tell apart */
export type VrmErrorKind = 'auth' | 'rate' | 'network' | 'response' | 'aborted';

/** Failed request */
export class VrmError extends Error {
    /**
     * @param kind - Kind of failure
     * @param message - Text for the log (without secrets)
     * @param retryAfterMs - Waiting time asked for by the server
     */
    public constructor(
        public readonly kind: VrmErrorKind,
        message: string,
        public readonly retryAfterMs?: number,
    ) {
        super(message);
        this.name = 'VrmError';
    }
}

/**
 * Reads the Retry-After header (seconds or date).
 *
 * @param value - Header value
 * @param now - Current time
 */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
    if (!value) {
        return undefined;
    }
    const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now;
    return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** VRM API client */
export class VrmClient {
    private readonly abort = new AbortController();

    /**
     * @param token - Access token
     * @param idSite - Installation id
     * @param fetchFn - fetch
     */
    public constructor(
        private readonly token: string,
        private readonly idSite: string,
        private readonly fetchFn: FetchFn = (url, init) => fetch(url, init),
    ) {}

    /** Cancels running requests */
    public stop(): void {
        this.abort.abort();
    }

    /** All current values of the installation */
    public async getDiagnostics(): Promise<unknown[]> {
        const all: unknown[] = [];
        for (let page = 1; page <= MAX_PAGES; page++) {
            const body = await this.get(`diagnostics?count=${PAGE_SIZE}&page=${page}`);
            if (body.success !== true || !Array.isArray(body.records)) {
                throw new VrmError('response', 'VRM answered without values');
            }
            all.push(...(body.records as unknown[]));
            const total = Number(body.num_records);
            if (body.records.length < PAGE_SIZE || (Number.isFinite(total) && all.length >= total)) {
                break;
            }
        }
        return all;
    }

    /** Device list, has the names given by the user */
    public async getDevices(): Promise<unknown[]> {
        const body = await this.get('system-overview');
        if (body.success !== true || !isObject(body.records) || !Array.isArray(body.records.devices)) {
            throw new VrmError('response', 'VRM answered without a device list');
        }
        return body.records.devices as unknown[];
    }

    /** User name and portal id for the MQTT broker; the e-mail address is only kept in memory */
    public async getAccess(): Promise<{ user: string; portalId: string }> {
        const me = await this.request('users/me');
        const user = isObject(me.user) ? me.user : {};
        const idUser = String(user.id);
        if (typeof user.email !== 'string' || !user.email || !/^\d+$/.test(idUser)) {
            throw new VrmError('response', 'VRM answered without the user');
        }
        const body = await this.request(`users/${idUser}/installations?idSite=${this.idSite}`);
        const site = (Array.isArray(body.records) ? (body.records as unknown[]) : [])
            .filter(isObject)
            .find(s => String(s.idSite) === this.idSite);
        // ends up in the address of the broker and in topics
        if (typeof site?.identifier !== 'string' || !/^[0-9a-z]{6,32}$/i.test(site.identifier)) {
            throw new VrmError('response', 'VRM answered without the portal id of the installation');
        }
        return { user: user.email, portalId: site.identifier };
    }

    /** Newest entries of the alarm log, active ones come first */
    public async getAlarmLog(): Promise<unknown[]> {
        const body = await this.get('alarm-log?page=1&count=50');
        if (body.success !== true) {
            if (body.error_code === 'no_results_found') {
                return [];
            }
            throw new VrmError('response', 'VRM answered without an alarm log');
        }
        if (!Array.isArray(body.records)) {
            throw new VrmError('response', 'VRM answered without an alarm log');
        }
        return body.records as unknown[];
    }

    private get(path: string): Promise<Record<string, unknown>> {
        return this.request(`installations/${this.idSite}/${path}`);
    }

    private async request(path: string): Promise<Record<string, unknown>> {
        const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(TIMEOUT_MS)]);
        let status: number;
        let text: string;
        let retryAfter: string | null;
        try {
            const response = await this.fetchFn(`${BASE_URL}/${path}`, {
                method: 'GET',
                headers: { 'x-authorization': `Token ${this.token}`, accept: 'application/json' },
                // never carry the token to another address
                redirect: 'error',
                signal,
            });
            status = response.status;
            retryAfter = response.headers.get('retry-after');
            text = await response.text();
        } catch {
            if (this.abort.signal.aborted) {
                throw new VrmError('aborted', 'Request cancelled');
            }
            throw new VrmError('network', signal.aborted ? 'VRM did not answer in time' : 'VRM is not reachable');
        }
        if (status === 401 || status === 403) {
            throw new VrmError('auth', `VRM refused the access token or the installation id (HTTP ${status})`);
        }
        if (status === 429) {
            throw new VrmError('rate', 'Too many requests to VRM', parseRetryAfter(retryAfter, Date.now()));
        }
        if (status >= 500) {
            throw new VrmError('network', `VRM has a problem (HTTP ${status})`);
        }
        let body: unknown;
        if (text.length <= MAX_BYTES) {
            try {
                body = JSON.parse(text);
            } catch {
                // reported below
            }
        }
        if (!isObject(body)) {
            throw new VrmError('response', `VRM sent an unreadable answer (HTTP ${status})`);
        }
        if (status !== 200 && body.error_code !== 'no_results_found') {
            throw new VrmError('response', `VRM refused the request (HTTP ${status})`);
        }
        return body;
    }
}
