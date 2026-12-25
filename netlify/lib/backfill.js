import { readPendingBackfill } from './blobs.js';

// Kick off the sequential backfill in a background function (15-min budget) — a
// multi-day drain would blow a synchronous function's timeout, and the ingests
// must run one at a time to avoid racing on inventory.bsx. Returns the days queued.
// Shared by the magic-link reset page (cfbToken) and the cookie API (cfbCookies).
export async function triggerBackfill(source) {
    const pending = (await readPendingBackfill()).filter((p) => p.source === source);
    if (pending.length === 0) return pending;

    const base = (process.env.URL || 'https://boxofficequebec.netlify.app').replace(/\/$/, '');
    const authHeader = process.env.INGEST_TOKEN ? { Authorization: `Bearer ${process.env.INGEST_TOKEN}` } : {};
    // Background functions return 202 immediately, then keep running.
    await fetch(`${base}/.netlify/functions/backfill-background?source=${source}`, {
        method: 'POST',
        headers: authHeader,
    });
    return pending;
}
