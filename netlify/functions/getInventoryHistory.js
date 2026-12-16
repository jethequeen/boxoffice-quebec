import { readInventoryHistory } from '../lib/blobs.js';
import { parseVendor } from '../lib/cfb.js';
import { cfbInventoryHistory } from '../lib/cfbInventory.js';
import { hasMljqAccess, lockedResponse, privateResponse } from '../lib/mljqAuth.js';
import { jsonResponse } from '../lib/http.js';

// Several writes can hit the same day (daily ingest + a manual merge): keep the latest
// one per day, the charts only plot one point per day anyway.
function onePerDay(raw) {
    const byDate = new Map();
    for (const s of raw) {
        if (!s?.date) continue;
        const cur = byDate.get(s.date);
        if (!cur || (s.timestamp || '') > (cur.timestamp || '')) byDate.set(s.date, s);
    }
    return [...byDate.values()]
        .map((s) => ({
            date: s.date,
            totalValue: s.totalValue,
            totalParts: s.totalParts,
            totalLots: s.totalLots,
            timestamp: s.timestamp,
        }))
        .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Inventory snapshot history for the "Inventaire" tab charts, loaded lazily when that
 * tab opens. ?vendor=binobrick (default) | mljq (password required).
 *
 *   history   stock read from the CFB/UFB portals
 *   estimate  Binobrick only: the older series computed from inventory.bsx — a
 *             different basis, so it is served apart and never merged into `history`
 */
export const handler = async (event) => {
    let vendor;
    try {
        vendor = parseVendor(event.queryStringParameters?.vendor);
    } catch (e) {
        return jsonResponse(400, { error: e.message });
    }
    if (vendor === 'mljq' && !hasMljqAccess(event)) return lockedResponse();
    try {
        const history = onePerDay(await cfbInventoryHistory(vendor));
        if (vendor === 'mljq') return privateResponse(jsonResponse(200, { history }));
        return jsonResponse(200, { history, estimate: onePerDay(await readInventoryHistory()) });
    } catch (e) {
        console.error('[getInventoryHistory]', e);
        return jsonResponse(500, { error: e.message });
    }
};
