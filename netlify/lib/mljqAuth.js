import { createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import { jsonResponse } from './http.js';

/**
 * Access to MLJQ's figures: one shared password (env MLJQ_PASSWORD), typed once per
 * device. The device then keeps a signed token in an HttpOnly cookie — never the
 * password. Without MLJQ_PASSWORD nothing is ever accepted: MLJQ stays locked.
 *
 * The signing key comes from the password, so changing it signs every device out.
 */

const COOKIE = 'mljq_session';
const MAX_AGE_S = 400 * 86400;   // the longest browsers allow; renewed at each visit

export const passwordConfigured = () => Boolean(process.env.MLJQ_PASSWORD);

const digest = (s) => createHash('sha256').update(String(s)).digest();

export const passwordMatches = (given) =>
    passwordConfigured() && timingSafeEqual(digest(given || ''), digest(process.env.MLJQ_PASSWORD));

// scrypt is slow on purpose (a token can't be used to guess the password quickly), so
// the derived key is kept for the life of the function instance.
let cached = null;
function signingKey() {
    const password = process.env.MLJQ_PASSWORD;
    if (!password) throw new Error('MLJQ_PASSWORD env var is required');
    if (cached?.password !== password) {
        cached = { password, key: scryptSync(password, `mljq-session:${process.env.CFB_TOKEN_SIGNING_SECRET || ''}`, 32) };
    }
    return cached.key;
}

const signature = (exp) => createHmac('sha256', signingKey()).update(`mljq|${exp}`).digest('base64url');

/** Set-Cookie value opening (or renewing) this device's access. */
export function sessionCookie() {
    const exp = Date.now() + MAX_AGE_S * 1000;
    return `${COOKIE}=${exp}.${signature(exp)}; Max-Age=${MAX_AGE_S}; Path=/; HttpOnly; Secure; SameSite=Strict`;
}

/** Does this request come from a device that entered the password? */
export function hasMljqAccess(event) {
    if (!passwordConfigured()) return false;
    const header = event?.headers?.cookie || event?.headers?.Cookie || '';
    const value = header.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    const [exp, sig] = String(value || '').split('.');
    if (!/^\d+$/.test(exp || '') || !sig || Number(exp) < Date.now()) return false;
    return timingSafeEqual(digest(sig), digest(signature(exp)));
}

/** The refusal sent instead of any MLJQ figure. `locked` tells the page to ask. */
export const lockedResponse = () => jsonResponse(401, {
    error: passwordConfigured()
        ? 'Mot de passe MLJQ requis. Il est demandé une seule fois par appareil.'
        : "MLJQ est verrouillé : la variable MLJQ_PASSWORD n'est pas définie dans Netlify.",
    locked: true,
});

/** Mark a response as private to this device, optionally renewing its access. */
export const privateResponse = (res, { renew = false } = {}) => ({
    ...res,
    headers: {
        ...res.headers,
        'Cache-Control': 'private, no-store',
        ...(renew ? { 'Set-Cookie': sessionCookie() } : {}),
    },
});
