/*
 * Checks the instance settings.
 */

/** Checked settings */
export interface VrmConfig {
    /** Access token (only ever sent in the request header) */
    token: string;
    /** Installation id, digits only */
    idSite: string;
    /** Time between two requests */
    intervalMs: number;
    /** Data older than this = the installation is offline */
    offlineAfterMs: number;
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
    const n = typeof value === 'number' ? value : Number.parseFloat(String(value));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

/**
 * Reads the settings; returns the reason when they cannot be used.
 *
 * @param native - Instance settings
 */
export function readConfig(native: Record<string, unknown>): VrmConfig | { problem: string } {
    const token = (typeof native.token === 'string' ? native.token : '').trim().replace(/^Token\s+/i, '');
    const idSite = (
        typeof native.idSite === 'string' || typeof native.idSite === 'number' ? String(native.idSite) : ''
    ).trim();
    if (!token || !idSite) {
        return { problem: 'Enter the VRM installation id and an access token in the instance settings' };
    }
    if (!/^[\x21-\x7e]+$/.test(token)) {
        return { problem: 'The access token contains characters that are not allowed, please enter it again' };
    }
    if (!/^\d{1,12}$/.test(idSite)) {
        return { problem: 'The installation id must be a number (see the address of the VRM page)' };
    }
    return {
        token,
        idSite,
        intervalMs: clamp(native.interval, 2, 60, 5) * 60_000,
        offlineAfterMs: clamp(native.offlineAfter, 10, 1440, 45) * 60_000,
    };
}
