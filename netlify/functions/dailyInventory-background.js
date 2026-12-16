import { schedule } from '@netlify/functions';
import { VENDORS } from '../lib/cfb.js';
import { captureCfbInventory } from '../lib/cfbInventory.js';

/**
 * Daily read of each seller's stock at CFB/UFB (lib/cfbInventory.js). One seller's
 * failure doesn't stop the other, and leaves its last good snapshot in place.
 */
// 10:30 UTC ≈ 06:30 Toronto (EDT) / 05:30 (EST), before the day's shipments.
export const handler = schedule('30 10 * * *', async () => {
    const log = {};
    for (const vendor of Object.keys(VENDORS)) {
        try {
            log[vendor] = await captureCfbInventory(vendor);
        } catch (e) {
            console.error(`[dailyInventory:${vendor}] FAIL`, e);
            log[vendor] = { error: e.message };
        }
    }
    console.log('[dailyInventory] done', JSON.stringify(log));
    return { statusCode: 200, body: JSON.stringify(log) };
});
