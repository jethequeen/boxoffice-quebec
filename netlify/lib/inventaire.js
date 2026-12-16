import * as cheerio from 'cheerio';
import { fetchHtml, VENDORS } from './cfb.js';
import { getUsdCadRate } from './fx.js';

/**
 * Inventory value per seller, read from the CFB/UFB "Inventory Batches" report
 * (/bricklink/inventory_vendor_batch_reports) — the report that IS the inventory,
 * unlike the vendor (sales) report in cfb.js. Ported from the MLJQ project's
 * sortpack/cfb_inventory.py so the month-end value no longer depends on a laptop
 * being awake on the 1st.
 *
 * One report per (seller × portal): the form has a vendor <select> and an "as of"
 * date. CA values are CAD; US values are USD and converted at the Bank of Canada
 * rate of the as-of date. Served to Alfred by functions/inventaire.js.
 *
 * The as-of date does NOT rewind the inventory: it only drops batches ADDED after
 * that date, while Qty Remaining is always the live quantity (checked 2026-10-31:
 * Sept 30 and Oct 30 gave the same remaining pieces despite ~40 000 pieces sold in
 * October). A month-end value can therefore only be read AT month-end — which is
 * why the capture runs early on the 1st and past dates are refused.
 */

const BATCH_NEW_PATH = '/bricklink/inventory_vendor_batch_reports/new';
const BATCH_POST_PATH = '/bricklink/inventory_vendor_batch_reports';
const TZ = 'America/Toronto';

const SOURCE_KEY = { CA: 'cfb', US: 'ufb' };

const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

/** YYYY-MM-DD in Toronto, `offsetDays` from today. */
export function torontoYmd(offsetDays = 0) {
    const d = new Date(Date.now() + offsetDays * 86400000);
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Last day of the month before today's (Toronto) — the month-end the 1st closes. */
export function previousMonthEnd() {
    const [y, m] = torontoYmd().split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
}

/** ISO timestamp with Toronto's offset, e.g. 2026-11-01T05:00:12-04:00. */
export function torontoIso(d = new Date()) {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-CA', {
            timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
            timeZoneName: 'longOffset',
        }).formatToParts(d).map((p) => [p.type, p.value]),
    );
    const offset = parts.timeZoneName.replace('GMT', '') || '+00:00';
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}

/** "$104,901.73" → 104901.73 */
function parseMoney(text) {
    const m = String(text || '').replace(/[\s,]/g, '').match(/\$(-?\d+(?:\.\d+)?)/);
    return m ? parseFloat(m[1]) : null;
}

/** Leading integer of a cell, ignoring the "(xx%)" note under it: "959530 (89.44%)" → 959530 */
function leadingInt(text) {
    const m = String(text || '').replace(/,/g, '').match(/^\s*(\d+)/);
    return m ? parseInt(m[1], 10) : null;
}

/**
 * Totals of a rendered batch report. The portal computes them itself in the
 * <tfoot>; the header repeats the seller name, the value and "as of" date.
 * Columns are found by their heading, never by position: in December 2026 the portal
 * appended a "Total Actual Cost" column, and reading the last cell returned the cost
 * instead of the value (more than 100× too low).
 * Throws if the value can't be read, or if the footer and the header disagree — a
 * layout change must never become a wrong inventory.
 */
export function parseBatchReport(html) {
    const $ = cheerio.load(html);
    const $h3 = $('main h3');
    const vendor = $h3.filter((_, el) => !/^\s*\$/.test($(el).text())).first().text().trim() || null;
    const headerValue = parseMoney($h3.filter((_, el) => /^\s*\$/.test($(el).text())).first().text());
    const asOf = ($('main h4').first().text().match(/as of\s*(\d{4}-\d{2}-\d{2})/i) || [])[1] || null;

    const headings = $('table thead tr').first().find('th,td')
        .map((_, el) => $(el).text().replace(/\s+/g, ' ').trim().toLowerCase()).get();
    const footer = {};   // heading → footer cell text (expanding colspans)
    let lots = null;
    let col = 0;
    $('table tfoot tr').first().find('th,td').each((_, el) => {
        const text = $(el).text();
        if (headings[col]) footer[headings[col]] = text;
        if (/\bLots?\b/i.test(text)) lots = leadingInt(text);
        col += Number($(el).attr('colspan') || 1);
    });

    const footerValue = parseMoney(footer['total actual value']);
    const value = footerValue ?? headerValue;
    if (value == null) throw new Error('Batch report: total value not found (layout changed?)');
    if (footerValue != null && headerValue != null && Math.abs(footerValue - headerValue) > 0.01) {
        throw new Error(`Batch report: footer value ${footerValue} ≠ header value ${headerValue} (layout changed?)`);
    }

    return {
        vendor,
        asOf,
        value,
        lots,
        qtyAdded: leadingInt(footer['qty added']),
        qtySold: leadingInt(footer['qty sold']),
        pieces: leadingInt(footer['qty remaining']),   // = still in stock
    };
}

/**
 * Load the batch form, select `vendorKey`'s option and the as-of `date`, POST it
 * and return the rendered report HTML. Throws if the seller isn't in the dropdown
 * rather than silently reading the form's default seller.
 */
export async function generateBatchReport(source, vendorKey, date) {
    const aliases = VENDORS[vendorKey];
    if (!aliases) throw new Error(`Unknown vendor "${vendorKey}"`);

    const { text } = await fetchHtml(source, BATCH_NEW_PATH);
    const $ = cheerio.load(text);
    const $form = $('form').filter((_, el) => /batch_report/.test($(el).attr('action') || '')).first();
    if (!$form.length) throw new Error(`CFB[${source}] batch report form not found`);

    const body = new URLSearchParams();
    let vendorSet = false;
    let dateSet = false;
    const labels = [];
    $form.find('input,select').each((_, el) => {
        const $el = $(el);
        const name = $el.attr('name');
        if (!name) return;
        if (el.tagName === 'select') {
            const $opts = $el.find('option');
            let value = ($el.find('option[selected]').first().attr('value') ?? $opts.first().attr('value')) || '';
            if (/vendor_id/.test(name)) {
                $opts.each((__, o) => { labels.push($(o).text().trim()); });
                const $match = $opts.filter((__, o) => aliases.some((a) => $(o).text().toLowerCase().includes(a))).first();
                if (!$match.length) return;
                value = $match.attr('value');
                vendorSet = true;
            }
            body.set(name, value);
        } else if (/\[date\]$|^date$/.test(name) && date) {
            body.set(name, date);
            dateSet = true;
        } else {
            body.set(name, $el.attr('value') ?? '');
        }
    });
    if (!vendorSet) {
        throw new Error(`CFB[${source}] seller "${vendorKey}" not in the vendor list (${labels.join(', ') || 'empty'})`);
    }
    if (date && !dateSet) throw new Error(`CFB[${source}] batch report form has no date field`);

    const { text: html } = await fetchHtml(source, $form.attr('action') || BATCH_POST_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        redirect: 'follow',
    });
    return html;
}

async function readOne(source, vendorKey, date) {
    const t0 = Date.now();
    const report = parseBatchReport(await generateBatchReport(source, vendorKey, date));
    if (report.asOf && date && report.asOf !== date) {
        throw new Error(`CFB[${source}] ${vendorKey}: report is as of ${report.asOf}, asked ${date}`);
    }
    return { source, vendorKey, ...report, ms: Date.now() - t0 };
}

/**
 * One seller's inventory on both portals as of `date`, in CAD, shaped like the
 * dashboard's inventory history. All-or-nothing, like captureInventaire below.
 */
export async function readVendorInventory(vendorKey, date) {
    const [fx, ...reads] = await Promise.all([
        getUsdCadRate(date),
        ...Object.keys(SOURCE_KEY).map((source) => readOne(source, vendorKey, date)),
    ]);
    const bySource = {};
    for (const r of reads) {
        bySource[r.source] = {
            value: round2(r.source === 'US' ? r.value * fx.rate : r.value),
            parts: r.pieces,
            lots: r.lots,
        };
    }
    const sum = (k) => Object.values(bySource).reduce((a, s) => a + (s[k] || 0), 0);
    return {
        date,
        timestamp: new Date().toISOString(),
        totalValue: round2(sum('value')),
        totalParts: sum('parts'),
        totalLots: sum('lots'),
        bySource,
        fx,
    };
}

/**
 * Read both sellers on both portals as of `date` (YYYY-MM-DD) — 4 reports in
 * parallel, ~8 s each — and build the snapshot stored for Alfred. All-or-nothing:
 * any failure (expired cookie, missing seller, unreadable report) throws, so a
 * partial read is never stored as a low inventory.
 *
 * Snapshot: { date, au, binobrick: {cfb, ufb, total}, mljq: {cfb, ufb, total},
 *             fx, detail }. MLJQ's en_preparation is added at read time
 * (functions/inventaire.js) since the laptop may push it after the capture.
 */
export async function captureInventaire({ date }) {
    const jobs = [];
    for (const vendorKey of Object.keys(VENDORS)) {
        for (const source of Object.keys(SOURCE_KEY)) jobs.push(readOne(source, vendorKey, date));
    }
    const [fx, ...reads] = await Promise.all([getUsdCadRate(date), ...jobs]);

    const snapshot = { date, au: torontoIso(), fx, detail: {} };
    for (const r of reads) {
        const cad = r.source === 'US' ? round2(r.value * fx.rate) : round2(r.value);
        const seller = (snapshot[r.vendorKey] ||= { cfb: 0, ufb: 0, total: 0 });
        seller[SOURCE_KEY[r.source]] = cad;
        seller.total = round2(seller.total + cad);
        (snapshot.detail[r.vendorKey] ||= {})[r.source] = {
            label: r.vendor,
            asOf: r.asOf,
            value: r.value,
            currency: r.source === 'US' ? 'USD' : 'CAD',
            cad,
            lots: r.lots,
            pieces: r.pieces,
            ms: r.ms,
        };
    }
    return snapshot;
}

/**
 * A snapshot is final once it was read after its as-of day ended (e.g. Oct 31 read
 * on Nov 1). One read during the day itself is provisional: the scheduled month-end
 * capture replaces it instead of skipping it.
 */
export const isFinal = (snapshot) => Boolean(snapshot?.au) && snapshot.au.slice(0, 10) > snapshot.date;

/**
 * The en_preparation entry that applies to an as-of `date`: the latest pushed on or
 * before it, within the same month (stock from a previous month says nothing about
 * this one). Null if the laptop pushed nothing that month.
 */
export function enPreparationFor(entries, date) {
    const month = date.slice(0, 7);
    const best = Object.keys(entries)
        .filter((d) => d <= date && d.slice(0, 7) === month)
        .sort()
        .pop();
    return best ? entries[best] : null;
}

/** Alfred's response shape (amounts in CAD, numbers only). */
export function toAlfred(snapshot, enPreparationEntries) {
    const prep = enPreparationFor(enPreparationEntries, snapshot.date);
    const enPreparation = round2(prep?.value || 0);
    return {
        au: snapshot.au,
        date: snapshot.date,
        definitif: isFinal(snapshot),
        binobrick: { ...snapshot.binobrick },
        mljq: {
            cfb: snapshot.mljq.cfb,
            ufb: snapshot.mljq.ufb,
            en_preparation: enPreparation,
            total: round2(snapshot.mljq.total + enPreparation),
        },
        en_preparation_au: prep?.au ?? null,
    };
}
