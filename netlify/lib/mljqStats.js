/**
 * MLJQ's statistics for the dashboard: sales from the CFB/UFB vendor report, inventory
 * value from the batch report. Read-only on the portals, and it writes only MLJQ's own
 * blobs — no .bsx decrement and no accounting sheet (the Sort and Pack project already
 * posts MLJQ's weekly sales; posting here would count them twice).
 *
 * One report covers a whole period, so ingesting a day and backfilling months are the
 * same operation: re-read [from, to] and replace the stored days. With nothing to
 * decrement this is always safe to repeat, so the daily job re-reads the last two weeks
 * and a day missed to an expired cookie repairs itself.
 */

import { SOURCES, VENDORS, generateReport, parseReportRows, aggregateRows } from './cfb.js';
import {
    readMljqSales,
    writeMljqSales,
    readMljqInventoryHistory,
    appendMljqInventorySnapshot,
    readInventaireSnapshots,
} from './blobs.js';
import { getUsdCadRates, toCadTotals } from './fx.js';
import { readVendorInventory, torontoYmd } from './inventaire.js';

const VENDOR = 'mljq';
const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

/** Every date from..to, both included. */
function eachDay(from, to) {
    const days = [];
    for (const d = new Date(from + 'T12:00:00Z'); ; d.setUTCDate(d.getUTCDate() + 1)) {
        const day = d.toISOString().slice(0, 10);
        if (day > to) return days;
        days.push(day);
    }
}

const isWeekend = (ymd) => [0, 6].includes(new Date(ymd + 'T12:00:00Z').getUTCDay());

/**
 * Only platform sales count, as in MLJQ's Journal: Inventory Syncs and Manual Outputs
 * are stock corrections, even when the report gives them an amount.
 */
const isSale = (row) => row.section === 'Platforms';

/** Read one portal's rows for the period, refusing a report that isn't the one asked for. */
async function fetchRows(source, from, to) {
    const { html } = await generateReport({ startDate: from, endDate: to, source, vendorKey: VENDOR });
    const { rows, dateRange } = parseReportRows(html, (d) => d >= from && d <= to);
    if (dateRange?.from !== from || dateRange?.to !== to) {
        throw new Error(`CFB[${source}] report covers ${dateRange?.from}..${dateRange?.to}, asked ${from}..${to}`);
    }
    const title = (html.match(/<h3[^>]*>\s*([^<]*?)\s*<\/h3>/i) || [])[1] || '';
    if (!VENDORS[VENDOR].some((a) => title.toLowerCase().includes(a))) {
        throw new Error(`CFB[${source}] report is for "${title}", asked ${VENDOR}`);
    }
    return rows;
}

function dayEntry(date, source, rows, rateFor) {
    const native = aggregateRows(rows.filter(isSale));
    const fx = source === 'US' ? rateFor(date) : null;
    const totals = fx ? toCadTotals(native, fx.rate) : native;
    return {
        date,
        source,
        currency: 'CAD',
        fx,
        ...totals,
        ...(fx ? { origCurrency: 'USD', origTotal: native.total, origPayout: native.payout } : {}),
    };
}

/**
 * Re-read MLJQ's sales for [from, to] (today excluded: its sales are still coming in)
 * and replace those days in the stored history. A source that fails is reported in the
 * log and its stored days are left alone. `dryRun` writes nothing.
 */
export async function ingestMljq({ from, to, sources = Object.keys(SOURCES), dryRun = false }) {
    if (!isYmd(from) || !isYmd(to)) throw new Error('Dates must be YYYY-MM-DD');
    const yesterday = torontoYmd(-1);
    if (to > yesterday) to = yesterday;
    if (from > to) throw new Error(`Nothing to read: the period must start on or before ${yesterday}`);

    const log = { vendor: VENDOR, startDate: from, endDate: to, dryRun, sources: [] };
    const rateFor = sources.includes('US') ? await getUsdCadRates(from, to) : null;

    const reads = await Promise.all(sources.map(async (source) => {
        const sub = { source };
        log.sources.push(sub);
        try {
            return { source, sub, rows: await fetchRows(source, from, to) };
        } catch (e) {
            sub.error = e.message;
            console.error(`[mljq:${source}] FAIL`, e);
            return null;
        }
    }));
    const ok = reads.filter(Boolean);
    if (!ok.length) return log;

    let history = await readMljqSales();
    const saleDates = [
        ...history.map((e) => e.date),
        ...ok.flatMap((r) => r.rows.filter(isSale).map((row) => row.date)),
    ].sort();
    const firstSale = saleDates[0];

    for (const { source, sub, rows } of ok) {
        const inPeriod = (e) => e.source === source && e.date >= from && e.date <= to;
        // A business day without sales is a real zero once MLJQ has started selling;
        // weekends and the days before its first sale get no entry at all.
        const entries = eachDay(from, to).flatMap((date) => {
            const dayRows = rows.filter((r) => r.date === date);
            if (!dayRows.some(isSale) && (!firstSale || date < firstSale || isWeekend(date))) return [];
            return [dayEntry(date, source, dayRows, rateFor)];
        });

        sub.days = entries.filter((e) => e.parts > 0).length;
        sub.totals = {
            parts: entries.reduce((a, e) => a + e.parts, 0),
            total: entries.reduce((a, e) => a + e.total, 0),
            payout: entries.reduce((a, e) => a + e.payout, 0),
        };

        // Sales don't vanish from a past period: an empty report over days that had some
        // means the page changed, not that MLJQ sold nothing.
        if (!sub.days && history.some((e) => inPeriod(e) && e.parts > 0)) {
            sub.error = `Empty report for ${from}..${to}, but sales are already stored — left unchanged.`;
            continue;
        }
        history = history.filter((e) => !inPeriod(e)).concat(entries);
        sub.stored = !dryRun;
    }

    if (!dryRun) {
        history.sort((a, b) => a.date.localeCompare(b.date) || a.source.localeCompare(b.source));
        await writeMljqSales(history);
    }
    return log;
}

/**
 * Store the inventory value as of `date` (yesterday, read early in the morning). The
 * portal only knows current quantities, so the first read is the closest to that day's
 * close: an existing snapshot is kept.
 */
export async function captureMljqInventory(date = torontoYmd(-1)) {
    if ((await readMljqInventoryHistory()).some((s) => s.date === date)) {
        return { note: `Inventory already captured for ${date}` };
    }
    const snapshot = await readVendorInventory(VENDOR, date);
    await appendMljqInventorySnapshot(snapshot);
    return snapshot;
}

/** Daily snapshots, completed by the month-end ones captured for Alfred, oldest first. */
export async function mljqInventoryHistory() {
    const [daily, monthEnd] = await Promise.all([readMljqInventoryHistory(), readInventaireSnapshots()]);
    const byDate = new Map();
    for (const s of Object.values(monthEnd)) {
        const detail = s.detail?.mljq;
        if (!detail || !(s.mljq?.total > 0)) continue;   // nothing in stock yet
        const bySource = Object.fromEntries(Object.entries(detail)
            .map(([src, d]) => [src, { value: d.cad, parts: d.pieces, lots: d.lots }]));
        const sum = (k) => Object.values(bySource).reduce((a, d) => a + (d[k] || 0), 0);
        byDate.set(s.date, {
            date: s.date, timestamp: s.au, totalValue: s.mljq.total, totalParts: sum('parts'), totalLots: sum('lots'), bySource,
        });
    }
    for (const s of daily) byDate.set(s.date, s);
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}
