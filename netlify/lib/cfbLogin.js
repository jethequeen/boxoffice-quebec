import * as cheerio from 'cheerio';
import { writeCfbCookie, readCfbLoginState, writeCfbLoginState } from './blobs.js';

/**
 * Automatic CFB / UFB sign-in. When a session cookie expires, sign in with the account's
 * email + password (Netlify env vars, never in git) with "remember me" on, store the new
 * cookie in the shared blob, and let the caller retry. The portal's form is a plain
 * Phoenix login: _csrf_token + user[email] + user[password] + user[remember_me].
 *
 *   CFB_EMAIL / CFB_PASSWORD         → CA (mocs)
 *   CFB_EMAIL_US / CFB_PASSWORD_US   → US (usmocs); falls back to the CA pair
 *
 * Without credentials this is a no-op (returns null) and the old flow — email with a
 * link to paste a cookie — applies unchanged.
 */

const LOGIN_PATH = '/system_users/log_in';
const FIRST_PAGE = '/bricklink/inventory_vendor_reports/new';
const UA = 'Mozilla/5.0 (compatible; CineStatsInventoryBot/1.0)';
// After a refused sign-in, wait before trying again: a wrong password must not be
// replayed by every job of the day.
const RETRY_AFTER_FAILURE_MS = 6 * 60 * 60 * 1000;

export class CfbLoginError extends Error {
    constructor(source, detail) {
        super(`CFB[${source}] connexion automatique refusée — ${detail}`);
        this.name = 'CfbLoginError';
        this.source = source;
    }
}

export function loginCredentials(source) {
    const suffix = source === 'US' ? '_US' : '';
    const email = process.env[`CFB_EMAIL${suffix}`] || process.env.CFB_EMAIL;
    const password = process.env[`CFB_PASSWORD${suffix}`] || process.env.CFB_PASSWORD;
    return email && password ? { email, password } : null;
}

// Set-Cookie headers of one response → { name: value }.
export function setCookies(res) {
    const raw = typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : (res.headers.get('set-cookie') || '').split(/,(?=\s*[\w.-]+=)/);
    const out = {};
    for (const line of raw) {
        const [pair] = String(line).split(';');
        const i = pair.indexOf('=');
        if (i > 0) out[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
    }
    return out;
}

export const cookieString = (jar) => Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ');
const header = cookieString;

// 'a=1; b=2' → { a: '1', b: '2' }
export function parseCookie(str) {
    const out = {};
    for (const part of String(str || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    return out;
}

/**
 * Sign in to `source` and store the fresh cookie. Returns the cookie string, or null
 * when no credentials are configured. Throws CfbLoginError when the portal refuses
 * (wrong password, a captcha or code appeared, form changed) or when a recent attempt
 * failed (`force` skips that wait — used by the manual renew request).
 */
export async function loginAndStore(source, base, { force = false } = {}) {
    const creds = loginCredentials(source);
    if (!creds) return null;

    if (!force) {
        const last = (await readCfbLoginState())[source];
        if (last && !last.ok && Date.now() - Date.parse(last.at) < RETRY_AFTER_FAILURE_MS) {
            throw new CfbLoginError(source, `échec récent (${last.error}), nouvel essai plus tard`);
        }
    }

    try {
        const jar = {};
        const form = await fetch(`${base}${LOGIN_PATH}`, { headers: { 'User-Agent': UA }, redirect: 'manual' });
        Object.assign(jar, setCookies(form));
        const $ = cheerio.load(await form.text());
        const csrf = $('form[action*="log_in"] input[name="_csrf_token"]').attr('value')
            || $('input[name="_csrf_token"]').first().attr('value');
        if (!csrf || !$('input[name="user[password]"]').length) {
            throw new CfbLoginError(source, 'formulaire de connexion introuvable ou modifié');
        }

        const body = new URLSearchParams({
            _csrf_token: csrf,
            'user[email]': creds.email,
            'user[password]': creds.password,
            'user[remember_me]': 'true',
        });
        const post = await fetch(`${base}${LOGIN_PATH}`, {
            method: 'POST',
            body,
            redirect: 'manual',
            headers: {
                'User-Agent': UA,
                'Content-Type': 'application/x-www-form-urlencoded',
                Cookie: header(jar),
            },
        });
        Object.assign(jar, setCookies(post));
        const location = post.headers.get('location') || '';
        const remembered = Object.keys(jar).some((k) => /remember_me/i.test(k));
        if (post.status < 300 || post.status >= 400 || /log_in/.test(location) || !remembered) {
            // A 200 re-renders the form with an error: wrong password, or a new step
            // (captcha, emailed code) we must not try to get around.
            throw new CfbLoginError(source, `le portail a refusé (HTTP ${post.status}) — mot de passe ou nouvelle étape de connexion`);
        }

        // A fresh session holds no CSRF token yet, so the portal re-issues the session
        // cookie on the first page loaded with it. Load one now and keep that cookie:
        // stored as-is, every later page would get a new session and every report POST
        // would be refused (403) for a CSRF token from a session we threw away.
        const page = await fetch(`${base}${FIRST_PAGE}`, { headers: { 'User-Agent': UA, Cookie: header(jar) }, redirect: 'manual' });
        await page.arrayBuffer().catch(() => {});
        Object.assign(jar, setCookies(page));

        const cookie = header(jar);
        await writeCfbCookie(source, cookie);
        await writeCfbLoginState(source, { ok: true });
        console.log(`[cfbLogin:${source}] new session stored`);
        return cookie;
    } catch (e) {
        const err = e instanceof CfbLoginError ? e : new CfbLoginError(source, e.message);
        await writeCfbLoginState(source, { ok: false, error: err.message.slice(0, 200) }).catch(() => {});
        console.error(`[cfbLogin:${source}]`, err.message);
        throw err;
    }
}
