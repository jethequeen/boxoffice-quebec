import { createHash } from 'node:crypto';
import { passwordConfigured, passwordMatches, lockedResponse, privateResponse } from '../lib/mljqAuth.js';
import { readMljqLoginFailures, writeMljqLoginFailures } from '../lib/blobs.js';
import { jsonResponse } from '../lib/http.js';

/**
 * POST { "password": "…" } → opens MLJQ's figures on this device (see lib/mljqAuth.js).
 * After MAX_FAILURES wrong guesses, an address has to wait WINDOW_MS before trying again.
 */
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;

// Only a hash of the address is stored, and only while the window lasts.
const callerKey = (event) => createHash('sha256')
    .update(event.headers?.['x-nf-client-connection-ip'] || 'unknown').digest('hex').slice(0, 16);

export const handler = async (event) => {
    if (event.httpMethod !== 'POST') return jsonResponse(405, { error: 'POST required' });
    if (!passwordConfigured()) return lockedResponse();

    let password;
    try {
        const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body;
        ({ password } = JSON.parse(raw || '{}'));
    } catch {
        return jsonResponse(400, { error: 'Body must be JSON' });
    }

    try {
        const now = Date.now();
        const failures = Object.fromEntries(Object.entries(await readMljqLoginFailures())
            .filter(([, f]) => now - f.since < WINDOW_MS));
        const key = callerKey(event);
        if ((failures[key]?.count || 0) >= MAX_FAILURES) {
            return jsonResponse(429, { error: "Trop d'essais. Réessaie dans 15 minutes." });
        }

        if (passwordMatches(password)) {
            return privateResponse(jsonResponse(200, { ok: true }), { renew: true });
        }

        failures[key] = { count: (failures[key]?.count || 0) + 1, since: failures[key]?.since || now };
        await writeMljqLoginFailures(failures);
        await new Promise((r) => setTimeout(r, 1000));
        return jsonResponse(401, { error: 'Mot de passe incorrect.', locked: true });
    } catch (e) {
        console.error('[mljqLogin]', e);
        return jsonResponse(500, { error: e.message });
    }
};
