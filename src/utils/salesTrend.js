/**
 * Smoothed sales trend for the dashboard graphs — drawing only; the figures shown
 * anywhere else stay exact.
 *
 * Each day is the mean of the days around it, after the most extreme ones have been
 * pulled back to the next value (a winsorized mean). A single huge order therefore
 * hardly moves the curve. A median would resist as well, but it drops to zero for a
 * seller with sales every other day, which says nothing about its level.
 *
 * Weeks and months add up those smoothed days. Smoothing months against each other
 * instead would blur real growth: there are only a few of them.
 */

const HALF_WINDOW = 7;    // 15 business days, 3 weeks
const MIN_DAYS = 10;
const MIN_SALE_DAYS = 5;
const MIN_PERIODS = 3;

const EXTREME_SHARE = 0.15;   // share of the window treated as extreme, on each side

const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

function robustMean(values) {
    const s = [...values].sort((a, b) => a - b);
    const k = Math.max(1, Math.round(s.length * EXTREME_SHARE));
    return mean(s.map((v, i) => (i < k ? s[k] : i >= s.length - k ? s[s.length - 1 - k] : v)));
}

/**
 * Trend of daily [{ key, value }] (oldest first; a null value is a day that wasn't
 * read). Returns { points: Map(key → trend), count, needed, enough }. With too few days,
 * or too few with sales, `points` is empty.
 */
export function dailyTrend(series) {
    // Zeros before the first sale are not a slow start, just a seller not open yet.
    const first = series.findIndex((p) => p.value > 0);
    const used = first < 0 ? [] : series.slice(first).filter((p) => p.value != null);
    const enough = used.length >= MIN_DAYS && used.filter((p) => p.value > 0).length >= MIN_SALE_DAYS;
    const points = new Map();
    if (enough) {
        const values = used.map((p) => p.value);
        // Near an end the window loses its missing side, rather than guessing values there.
        const around = (a, i, half) => a.slice(Math.max(0, i - half), i + half + 1);
        const level = values.map((_, i) => robustMean(around(values, i, HALF_WINDOW)));
        // A short second pass rounds the steps left as days enter and leave the window.
        used.forEach((p, i) => points.set(p.key, mean(around(level, i, 2))));
    }
    return { points, count: used.length, needed: MIN_DAYS, enough };
}

/**
 * Weekly or monthly trend: the smoothed days of each complete period, added up.
 * `periods` are the dashboard's buckets ({ key, … }), `days` the daily { key, value }.
 */
export function periodTrend(periods, days, kind) {
    const { points } = dailyTrend(days);
    const sums = new Map();
    for (const [day, value] of points) {
        const key = periodKey(day, kind);
        sums.set(key, (sums.get(key) || 0) + value);
    }
    const complete = completePeriods(periods, days.map((d) => d.key), kind).filter((p) => sums.has(p.key));
    return {
        rows: complete.map((p) => ({ ...p, trend: sums.get(p.key) })),
        count: complete.length,
        needed: MIN_PERIODS,
        enough: complete.length >= MIN_PERIODS,
    };
}

// ---- Which weeks and months are complete ----

const addDays = (ymd, n) => {
    const d = new Date(`${ymd}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};
const weekday = (ymd) => new Date(`${ymd}T12:00:00Z`).getUTCDay();   // 0 = Sunday

// Same keys as the server's buckets: 2026-W51 (ISO week) or 2026-12.
function periodKey(ymd, kind) {
    if (kind === 'monthly') return ymd.slice(0, 7);
    const thursday = addDays(ymd, 4 - (weekday(ymd) || 7));
    const dayOfYear = (Date.parse(thursday) - Date.parse(`${thursday.slice(0, 4)}-01-01`)) / 86400000;
    return `${thursday.slice(0, 4)}-W${String(Math.floor(dayOfYear / 7) + 1).padStart(2, '0')}`;
}

// First and last business day of the period a date belongs to.
function businessBounds(ymd, kind) {
    if (kind === 'weekly') {
        const monday = addDays(ymd, -((weekday(ymd) + 6) % 7));
        return [monday, addDays(monday, 4)];
    }
    let from = `${ymd.slice(0, 7)}-01`;
    let to = addDays(`${addDays(from, 32).slice(0, 7)}-01`, -1);
    while ([0, 6].includes(weekday(from))) from = addDays(from, 1);
    while ([0, 6].includes(weekday(to))) to = addDays(to, -1);
    return [from, to];
}

/**
 * Drop the first and last weeks (or months) when the daily history covers only part of
 * them: drawn next to full ones they would show a rise or a fall that didn't happen.
 */
function completePeriods(periods, dailyKeys, kind) {
    if (!periods.length || !dailyKeys.length) return [];
    const firstDay = dailyKeys[0];
    const lastDay = dailyKeys[dailyKeys.length - 1];
    const startsLate = businessBounds(firstDay, kind)[0] < firstDay;
    const stillRunning = businessBounds(lastDay, kind)[1] > lastDay;
    return periods.slice(startsLate ? 1 : 0, stillRunning ? -1 : undefined);
}
