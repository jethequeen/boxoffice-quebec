import { schedule } from '@netlify/functions';
import { ingestMljq, captureMljqInventory } from '../lib/mljqStats.js';
import { torontoYmd } from '../lib/inventaire.js';

/**
 * Daily MLJQ statistics — separate from dailyIngest-background.js so neither seller's
 * run can disturb the other. Re-reads the last two weeks of sales, so a day missed to
 * an expired cookie is recovered by itself; the Binobrick run, which uses the same
 * cookies, already sends the alert.
 */
const LOOKBACK_DAYS = 14;

// 10:30 UTC, half an hour after Binobrick's daily ingest.
export const handler = schedule('30 10 * * *', async () => {
    const log = {};
    for (const [step, run] of [
        ['sales', () => ingestMljq({ from: torontoYmd(-LOOKBACK_DAYS), to: torontoYmd(-1) })],
        ['inventory', () => captureMljqInventory()],
    ]) {
        try {
            log[step] = await run();
        } catch (e) {
            console.error(`[dailyIngestMljq:${step}] FAIL`, e);
            log[step] = { error: e.message };
        }
    }
    console.log('[dailyIngestMljq] done', JSON.stringify(log));
    return { statusCode: 200, body: JSON.stringify(log) };
});
