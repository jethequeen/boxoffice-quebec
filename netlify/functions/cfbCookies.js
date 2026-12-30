import { createHash, timingSafeEqual } from 'node:crypto';
import { SOURCES, loadReportForm, renewSession, CfbAuthError } from '../lib/cfb.js';
import { readCfbCookies, writeCfbCookie } from '../lib/blobs.js';
import { triggerBackfill } from '../lib/backfill.js';
import { jsonResponse } from '../lib/http.js';

/**
 * The ONE place the CFB (CA, mocs) and UFB (US, usmocs) session cookies live.
 * The MLJQ desktop tool reads them from here instead of keeping its own copies, so a
 * cookie pasted once (magic-link page, or MLJQ's "Nouveaux cookies") serves both
 * projects, and only this site sends the "expired" email.
 *
 *   GET  /api/cfbCookies                      → { CA, US, updatedAt }
 *   POST /api/cfbCookies { source, cookie }   → validates against the portal, saves,
 *                                               backfills missed days
 *   POST /api/cfbCookies { renew: source }    → signs in with the stored password
 *                                               (lib/cfbLogin.js), returns { CA, US }
 *   Authorization: Bearer <INGEST_TOKEN>
 *
 * These are live session secrets, so unlike checkCookies the token is mandatory:
 * with INGEST_TOKEN unset, every request is refused.
 */

const digest = (s) => createHash('sha256').update(String(s)).digest();

const authorized = (event) => {
    const expected = process.env.INGEST_TOKEN;
    const got = event.headers?.authorization || event.headers?.Authorization || '';
    return Boolean(expected) && timingSafeEqual(digest(got), digest(`Bearer ${expected}`));
};

const effectiveCookies = async () => {
    const blob = await readCfbCookies();
    const out = { updatedAt: blob.updatedAt || null };
    for (const [source, { cookieEnv }] of Object.entries(SOURCES)) {
        out[source] = blob[source] || process.env[cookieEnv] || null;
    }
    return out;
};

const parseJson = (event) => {
    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
    try { return JSON.parse(raw); } catch { return {}; }
};

export const handler = async (event) => {
    if (!authorized(event)) return jsonResponse(401, { error: 'unauthorized' });

    if (event.httpMethod === 'GET') {
        const res = jsonResponse(200, await effectiveCookies());
        res.headers = { ...res.headers, 'Cache-Control': 'no-store' };
        return res;
    }
    if (event.httpMethod !== 'POST') return jsonResponse(405, { error: 'GET or POST required' });

    const { source, cookie, renew } = parseJson(event);

    // MLJQ hit an expired cookie: sign in here (the password never leaves the site),
    // then hand back the fresh cookies. `force` skips the after-failure wait — this is
    // a deliberate request, not one of the background jobs.
    if (renew) {
        if (!SOURCES[renew]) return jsonResponse(400, { error: `Unknown source "${renew}" — expected CA or US` });
        try {
            const renewed = await renewSession(renew, { force: true });
            if (!renewed) return jsonResponse(409, { ok: false, source: renew, error: 'Aucun mot de passe configuré sur le site (CFB_EMAIL / CFB_PASSWORD).' });
            let queued = [];
            try { queued = await triggerBackfill(renew); } catch (e) { console.error('[cfbCookies] backfill trigger failed', e); }
            const res = jsonResponse(200, { ok: true, source: renew, renewed: true, queued, ...(await effectiveCookies()) });
            res.headers = { ...res.headers, 'Cache-Control': 'no-store' };
            return res;
        } catch (e) {
            return jsonResponse(422, { ok: false, source: renew, authExpired: true, error: e.message });
        }
    }
    if (!SOURCES[source]) return jsonResponse(400, { error: `Unknown source "${source}" — expected CA or US` });
    if (!cookie || !String(cookie).trim()) return jsonResponse(400, { error: 'Empty cookie' });

    // Same save-then-verify-then-rollback as the magic-link page (cfbToken).
    const previous = (await readCfbCookies())[source];
    await writeCfbCookie(source, String(cookie).trim());
    try {
        await loadReportForm(source);
    } catch (e) {
        if (e instanceof CfbAuthError || e.authExpired) {
            await writeCfbCookie(source, previous || '');
            return jsonResponse(422, { ok: false, source, authExpired: true,
                error: 'Ce cookie mène encore à la page de login — non enregistré.' });
        }
        // Portal down etc.: keep the cookie, report that it is unverified.
        return jsonResponse(200, { ok: true, source, verified: false, error: e.message, queued: [] });
    }

    let queued = [];
    try {
        queued = await triggerBackfill(source);
    } catch (e) {
        console.error('[cfbCookies] backfill trigger failed', e);
    }
    return jsonResponse(200, { ok: true, source, verified: true, queued });
};
