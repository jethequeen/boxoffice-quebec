/**
 * Each seller's stock at CFB/UFB, as the portals report it (batch reports, US part
 * converted to CAD). This is what the dashboard shows. The old figure — inventory.bsx
 * decremented by each day's sales — drifts from the portals and is only an estimate;
 * the two are never mixed in one chart or ratio.
 */

import { readCfbInventoryHistory, appendCfbInventorySnapshot, readInventaireSnapshots } from './blobs.js';
import { readVendorInventory, torontoYmd } from './inventaire.js';

/**
 * Store a seller's stock as of `date` (yesterday, read early in the morning). The
 * portal only knows current quantities, so the first read is the closest to that day's
 * close: an existing snapshot is kept. A failed read throws and stores nothing — the
 * last good snapshot, with its own date, stays the one shown.
 */
export async function captureCfbInventory(vendor, date = torontoYmd(-1)) {
    if ((await readCfbInventoryHistory(vendor)).some((s) => s.date === date)) {
        return { note: `Inventory already captured for ${date}` };
    }
    const snapshot = await readVendorInventory(vendor, date);
    await appendCfbInventorySnapshot(vendor, snapshot);
    return snapshot;
}

/** Daily snapshots, completed by the month-end ones captured for Alfred, oldest first. */
export async function cfbInventoryHistory(vendor) {
    const [daily, monthEnd] = await Promise.all([readCfbInventoryHistory(vendor), readInventaireSnapshots()]);
    const byDate = new Map();
    for (const s of Object.values(monthEnd)) {
        const detail = s.detail?.[vendor];
        if (!detail || !(s[vendor]?.total > 0)) continue;   // nothing in stock yet
        const bySource = Object.fromEntries(Object.entries(detail)
            .map(([src, d]) => [src, { value: d.cad, parts: d.pieces, lots: d.lots }]));
        const sum = (k) => Object.values(bySource).reduce((a, d) => a + (d[k] || 0), 0);
        byDate.set(s.date, {
            date: s.date, timestamp: s.au, totalValue: s[vendor].total, totalParts: sum('parts'), totalLots: sum('lots'), bySource,
        });
    }
    for (const s of daily) byDate.set(s.date, s);
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}
