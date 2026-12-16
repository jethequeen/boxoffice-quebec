import { readBsx, readSalesHistory, readInventoryHistory, readMljqSales } from '../lib/blobs.js';
import { parseBsx, inventorySnapshot } from '../lib/bsx.js';
import { parseVendor } from '../lib/cfb.js';
import { mljqInventoryHistory } from '../lib/mljqStats.js';
import { jsonResponse } from '../lib/http.js';

const median = (values) => {
    if (!values.length) return null;
    const s = [...values].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Median inventory value over the last `days` (for the Ventes-tab sales ratio).
// Computed here so the payload no longer has to ship the whole snapshot history —
// that now loads lazily from getInventoryHistory when the Inventaire tab opens.
function inventoryStats(invHistory, days = 30) {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    const cutoffKey = cutoff.toISOString().slice(0, 10);
    const recent = (invHistory || []).filter((s) => s.date >= cutoffKey);
    return {
        medianInvValue: median(recent.map((s) => Number(s.totalValue || 0)).filter((v) => v > 0)),
        invSnapCount: recent.length,
    };
}

const ymd = (d) => {
    const dt = d instanceof Date ? d : new Date(d);
    if (Number.isNaN(dt.getTime())) return null;
    return dt.toISOString().slice(0, 10);
};

const isoWeek = (dateStr) => {
    const d = new Date(dateStr + 'T00:00:00Z');
    const day = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
    return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
};

const monthKey = (dateStr) => dateStr.slice(0, 7);

const sellerKey = (itemId, colorName, condition) =>
    `${String(itemId).trim()}|${String(colorName).trim().toLowerCase()}|${String(condition).trim().toUpperCase().slice(0, 1)}`;

function accumulate(map, key, totals, bySection, source) {
    const cur = map.get(key) || { parts: 0, lots: 0, total: 0, payout: 0, fees: 0, bySection: {}, bySource: {} };
    cur.parts += totals.parts;
    cur.lots += totals.lots;
    cur.total += totals.total;
    cur.payout += totals.payout;
    cur.fees += totals.fees;
    for (const [section, vals] of Object.entries(bySection || {})) {
        const c = cur.bySection[section] || { parts: 0, total: 0, payout: 0 };
        c.parts += Number(vals.parts || 0);
        c.total += Number(vals.total || 0);
        c.payout += Number(vals.payout || 0);
        cur.bySection[section] = c;
    }
    // Per-source (CA/US) split so the dashboard can show UFB vs CFB per day/period.
    if (source) {
        const s = cur.bySource[source] || { parts: 0, lots: 0, total: 0, payout: 0, fees: 0 };
        s.parts += totals.parts;
        s.lots += totals.lots;
        s.total += totals.total;
        s.payout += totals.payout;
        s.fees += totals.fees;
        cur.bySource[source] = s;
    }
    map.set(key, cur);
}

function bucketSales(history) {
    const day = new Map();
    const week = new Map();
    const month = new Map();
    const sellers = new Map();

    for (const e of history) {
        const date = ymd(e.date);
        if (!date) continue;
        const totals = {
            parts: e.parts || 0,
            lots: e.lots || 0,
            total: e.total || 0,
            payout: e.payout || 0,
            fees: e.fees || 0,
        };
        const source = e.source || 'CA';
        accumulate(day, date, totals, e.bySection, source);
        accumulate(week, isoWeek(date), totals, e.bySection, source);
        accumulate(month, monthKey(date), totals, e.bySection, source);

        // Only count platform sales — manual withdrawals are inventory write-offs, not sales.
        // Entries written before platformDecrements existed are skipped here (they'd need
        // section info we no longer have).
        for (const a of e.platformDecrements || []) {
            if (a.itemId == null) continue;
            const key = sellerKey(a.itemId, a.colorName, a.condition);
            const cur = sellers.get(key) || {
                itemId: a.itemId,
                colorName: a.colorName,
                condition: a.condition,
                partsSold: 0,
                occurrences: 0,
            };
            cur.partsSold += Number(a.qty || 0);
            cur.occurrences += 1;
            sellers.set(key, cur);
        }
    }

    const flat = (m) => [...m.entries()]
        .map(([k, v]) => ({ key: k, ...v }))
        .sort((a, b) => a.key.localeCompare(b.key));

    return {
        daily: flat(day),
        weekly: flat(week),
        monthly: flat(month),
        sellers,
    };
}

// Binobrick's inventory is its .bsx; MLJQ has none, so its latest CFB batch-report
// totals stand in — null (never a zero) until one has been read.
async function loadVendor(vendor) {
    if (vendor === 'mljq') {
        const [history, invHistory] = await Promise.all([readMljqSales(), mljqInventoryHistory()]);
        return { snapshot: invHistory[invHistory.length - 1] || null, history, invHistory };
    }
    const bsx = await readBsx();
    if (!bsx) return null;
    return {
        snapshot: inventorySnapshot(parseBsx(bsx)),
        history: await readSalesHistory(),
        invHistory: await readInventoryHistory(),
    };
}

/** ?vendor=binobrick (default) | mljq */
export const handler = async (event) => {
    let vendor;
    try {
        vendor = parseVendor(event.queryStringParameters?.vendor);
    } catch (e) {
        return jsonResponse(400, { error: e.message });
    }
    try {
        const loaded = await loadVendor(vendor);
        if (!loaded) return jsonResponse(404, { error: 'No inventory yet. Seed via /api/seedInventory.' });
        const { snapshot, history, invHistory } = loaded;
        const buckets = bucketSales(history);

        // Light payload: no full snapshot history (loaded lazily via
        // getInventoryHistory) and no top-sellers scan of the whole .bsx.
        return jsonResponse(200, {
            inventory: snapshot,
            invStats: inventoryStats(invHistory, 30),
            sales: {
                daily: buckets.daily,
                weekly: buckets.weekly,
                monthly: buckets.monthly,
                latestEntry: history[history.length - 1] || null,
                entryCount: history.length,
            },
        });
    } catch (e) {
        console.error('[getInventorySnapshot]', e);
        return jsonResponse(500, { error: e.message });
    }
};
