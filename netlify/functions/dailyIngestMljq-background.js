import { schedule } from '@netlify/functions';
import { ingestMljq } from '../lib/mljqStats.js';
import { torontoYmd } from '../lib/inventaire.js';

/**
 * Daily MLJQ sales — separate from dailyIngest-background.js so neither seller's run
 * can disturb the other. Re-reads the last two weeks, so a day missed to an expired
 * cookie is recovered by itself; the Binobrick run, which uses the same cookies,
 * already sends the alert.
 */
const LOOKBACK_DAYS = 14;

// 10:30 UTC, half an hour after Binobrick's daily ingest.
export const handler = schedule('30 10 * * *', async () => {
    try {
        const log = await ingestMljq({ from: torontoYmd(-LOOKBACK_DAYS), to: torontoYmd(-1) });
        console.log('[dailyIngestMljq] done', JSON.stringify(log));
        return { statusCode: 200, body: JSON.stringify(log) };
    } catch (e) {
        console.error('[dailyIngestMljq] FAIL', e);
        return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
    }
});
