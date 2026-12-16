import { useEffect, useMemo, useRef, useState } from 'react';
import {
    LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
    BarChart, Bar, Legend,
} from 'recharts';
import { useSearchParams } from 'react-router-dom';
import { getInventorySnapshot, getInventoryHistory, loginMljq } from '../utils/api';
import { dailyTrend, periodTrend } from '../utils/salesTrend';
import './InventoryDashboard.css';

const TOKEN_STORAGE_KEY = 'cfb_ingest_token';

const fmtMoney = (n) => {
    const v = Number(n || 0);
    return v.toLocaleString('fr-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 2 });
};

const fmtMoneyShort = (n) => {
    const v = Number(n || 0);
    if (v >= 1_000_000) return `${(v / 1_000_000).toLocaleString('fr-CA', { maximumFractionDigits: 1 })} m$`;
    if (v >= 1_000)     return `${(v / 1_000).toLocaleString('fr-CA', { maximumFractionDigits: 1 })} k$`;
    return v.toLocaleString('fr-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 0 });
};

const fmtInt = (n) => Number(n || 0).toLocaleString('fr-CA');

// The two sellers on the CFB/UFB account. Binobrick is the default; MLJQ is ?vendeur=mljq.
const VENDORS = { binobrick: 'Binobrick', mljq: 'MLJQ' };

function Kpi({ label, value, sub }) {
    return (
        <div className="kpi">
            <div className="kpi__label">{label}</div>
            <div className="kpi__value">{value}</div>
            {sub != null && <div className="kpi__sub">{sub}</div>}
        </div>
    );
}

function UploadBsx({ onUploaded }) {
    const fileRef = useRef(null);
    const [token, setToken] = useState(() => {
        try { return localStorage.getItem(TOKEN_STORAGE_KEY) || ''; } catch { return ''; }
    });
    const [file, setFile] = useState(null);
    const [mode, setMode] = useState('min');
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [err, setErr] = useState(null);
    const [open, setOpen] = useState(false);

    const persistToken = (v) => {
        setToken(v);
        try {
            if (v) localStorage.setItem(TOKEN_STORAGE_KEY, v);
            else localStorage.removeItem(TOKEN_STORAGE_KEY);
        } catch { /* ignore */ }
    };

    const submit = async () => {
        if (!file) return;
        setBusy(true);
        setResult(null);
        setErr(null);
        try {
            const xml = await file.text();
            if (!xml.includes('<BrickStoreXML')) {
                throw new Error('Fichier invalide : la racine <BrickStoreXML> est introuvable.');
            }
            const res = await fetch(`/.netlify/functions/mergeInventory?mode=${mode}`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/xml',
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                body: xml,
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            setResult(data);
            setFile(null);
            if (fileRef.current) fileRef.current.value = '';
            onUploaded?.();
        } catch (e) {
            setErr(e.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="inv-card inv-upload">
            <div className="inv-card__head">
                <h2>Mise à jour de l'inventaire maître</h2>
                <button type="button" className="inv-tab" onClick={() => setOpen((v) => !v)}>
                    {open ? 'Fermer' : 'Téléverser un .bsx'}
                </button>
            </div>
            {open && (
                <div className="inv-upload__body">
                    <p className="inv-upload__hint">
                        Fusionne les lots d'un <code>.bsx</code> dans l'inventaire maître. Le mode gère les collisions
                        (même <code>ItemID</code> + couleur + état).
                    </p>

                    <fieldset className="inv-upload__modes" disabled={busy}>
                        <label className={`inv-upload__mode ${mode === 'min' ? 'inv-upload__mode--active' : ''}`}>
                            <input
                                type="radio"
                                name="mergeMode"
                                value="min"
                                checked={mode === 'min'}
                                onChange={() => setMode('min')}
                            />
                            <div>
                                <div className="inv-upload__mode-title">
                                    Migration <span className="inv-upload__mode-tag">en cours</span>
                                </div>
                                <div className="inv-upload__mode-desc">
                                    J'envoie de nouveaux lots BrickStore vers CFB. Sur collision : on garde la <strong>quantité minimale</strong>
                                    (jamais d'inflation pendant la migration).
                                </div>
                            </div>
                        </label>

                        <label className={`inv-upload__mode ${mode === 'add' ? 'inv-upload__mode--active' : ''}`}>
                            <input
                                type="radio"
                                name="mergeMode"
                                value="add"
                                checked={mode === 'add'}
                                onChange={() => setMode('add')}
                            />
                            <div>
                                <div className="inv-upload__mode-title">
                                    Part-out <span className="inv-upload__mode-tag inv-upload__mode-tag--later">après migration</span>
                                </div>
                                <div className="inv-upload__mode-desc">
                                    J'ai décortiqué un set : ajoute ces lots au maître. Sur collision : on <strong>additionne</strong> les quantités.
                                </div>
                            </div>
                        </label>
                    </fieldset>

                    <div className="inv-upload__row">
                        <input
                            ref={fileRef}
                            type="file"
                            accept=".bsx,.xml,application/xml,text/xml"
                            onChange={(e) => setFile(e.target.files?.[0] || null)}
                            disabled={busy}
                        />
                    </div>
                    <div className="inv-upload__row">
                        <input
                            type="password"
                            placeholder="Ingest token (laisse vide si non requis)"
                            value={token}
                            onChange={(e) => persistToken(e.target.value)}
                            disabled={busy}
                            className="inv-upload__token"
                        />
                    </div>
                    <div className="inv-upload__row">
                        <button
                            type="button"
                            className="inv-upload__submit"
                            onClick={submit}
                            disabled={!file || busy}
                        >
                            {busy ? 'Fusion en cours…' : (mode === 'min' ? 'Fusionner (migration)' : 'Fusionner (part-out)')}
                        </button>
                    </div>
                    {result && (
                        <div className="inv-upload__ok">
                            ✓ Fusion réussie · {fmtInt(result.addedKeys)} nouveaux lots ·
                            {' '}{fmtInt(result.updatedKeys)} ajustés ·
                            {' '}{fmtInt(result.unchangedKeys)} inchangés
                        </div>
                    )}
                    {err && <div className="inv-upload__err">⚠ {err}</div>}
                </div>
            )}
        </section>
    );
}

function RunIngest() {
    const [token, setToken] = useState(() => {
        try { return localStorage.getItem(TOKEN_STORAGE_KEY) || ''; } catch { return ''; }
    });
    const [date, setDate] = useState(() => {
        const d = new Date();
        d.setDate(d.getDate() - 1);   // default: yesterday
        return d.toISOString().slice(0, 10);
    });
    const [source, setSource] = useState('');   // '' = both CA + US
    const [replace, setReplace] = useState(false);
    const [dryRun, setDryRun] = useState(false);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [err, setErr] = useState(null);
    const [open, setOpen] = useState(false);

    const persistToken = (v) => {
        setToken(v);
        try {
            if (v) localStorage.setItem(TOKEN_STORAGE_KEY, v);
            else localStorage.removeItem(TOKEN_STORAGE_KEY);
        } catch { /* ignore */ }
    };

    const submit = async () => {
        if (!date) return;
        setBusy(true);
        setResult(null);
        setErr(null);
        try {
            const params = new URLSearchParams({ date });
            if (source) params.set('source', source);
            if (dryRun) params.set('dryRun', '1');
            else if (replace) params.set('replace', '1');
            const res = await fetch(`/.netlify/functions/runIngestNow?${params.toString()}`, {
                method: 'POST',
                headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            setResult(data);
        } catch (e) {
            setErr(e.message);
        } finally {
            setBusy(false);
        }
    };

    const alertSent = result?.alerts?.some((a) => a.sent);
    const sourceErrors = (result?.sources || []).filter((s) => s.error);
    const posted = result?.sheets?.step === 'sheets_posted';
    const dryTotals = (result?.sources || []).filter((s) => s.totals);

    return (
        <section className="inv-card inv-upload">
            <div className="inv-card__head">
                <h2>Ingérer une journée</h2>
                <button type="button" className="inv-tab" onClick={() => setOpen((v) => !v)}>
                    {open ? 'Fermer' : 'Ouvrir'}
                </button>
            </div>
            {open && (
                <div className="inv-upload__body">
                    <p className="inv-upload__hint">
                        Relance l'ingestion CFB d'une journée (décrémente l'inventaire, poste la ligne quotidienne).
                    </p>
                    <div className="inv-upload__row">
                        <label>
                            Journée&nbsp;:{' '}
                            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} disabled={busy} />
                        </label>
                    </div>
                    <div className="inv-upload__row">
                        <label>
                            Source&nbsp;:{' '}
                            <select value={source} onChange={(e) => setSource(e.target.value)} disabled={busy}>
                                <option value="">Les deux (CA + US)</option>
                                <option value="CA">CA seulement</option>
                                <option value="US">US seulement</option>
                            </select>
                        </label>
                    </div>
                    <div className="inv-upload__row">
                        <label>
                            <input
                                type="checkbox"
                                checked={dryRun}
                                onChange={(e) => setDryRun(e.target.checked)}
                                disabled={busy}
                            />
                            {' '}Aperçu (lecture seule — montre les chiffres du vendeur Binobrick sans rien modifier)
                        </label>
                    </div>
                    <div className="inv-upload__row">
                        <label>
                            <input
                                type="checkbox"
                                checked={replace}
                                onChange={(e) => setReplace(e.target.checked)}
                                disabled={busy || dryRun}
                            />
                            {' '}Remplacer une journée déjà enregistrée (corriger un faux zéro laissé par un token expiré)
                        </label>
                    </div>
                    <div className="inv-upload__row">
                        <input
                            type="password"
                            placeholder="Ingest token (laisse vide si non requis)"
                            value={token}
                            onChange={(e) => persistToken(e.target.value)}
                            disabled={busy}
                            className="inv-upload__token"
                        />
                    </div>
                    <div className="inv-upload__row">
                        <button
                            type="button"
                            className="inv-upload__submit"
                            onClick={submit}
                            disabled={!date || busy}
                        >
                            {busy ? 'En cours…' : (dryRun ? 'Aperçu' : (replace ? 'Remplacer cette journée' : 'Ingérer cette journée'))}
                        </button>
                    </div>
                    {result && (
                        <div className="inv-upload__ok">
                            {alertSent && (
                                <div>🔒 Session CFB expirée détectée — courriel d'alerte envoyé. Vérifie ta boîte pour réinitialiser le token.</div>
                            )}
                            {dryTotals.length > 0 && (
                                <>
                                    <div style={{ marginBottom: 6 }}>👁 Aperçu {result.date} (rien modifié) :</div>
                                    <table className="inv-invoice-table">
                                        <thead>
                                            <tr>
                                                <th>Source</th>
                                                <th style={{ textAlign: 'right' }}>Ventes brutes</th>
                                                <th style={{ textAlign: 'right' }}>Payout</th>
                                                <th style={{ textAlign: 'right' }}>Pièces</th>
                                                <th style={{ textAlign: 'right' }}>Décréments</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {dryTotals.map((s) => (
                                                <tr key={s.source}>
                                                    <td>{s.source}</td>
                                                    <td style={{ textAlign: 'right' }}>{fmtMoney(s.totals.total)}</td>
                                                    <td style={{ textAlign: 'right' }}>{fmtMoney(s.totals.payout)}</td>
                                                    <td style={{ textAlign: 'right' }}>{fmtInt(s.totals.parts)}</td>
                                                    <td style={{ textAlign: 'right' }}>{fmtInt(s.decrementCount)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </>
                            )}
                            {!alertSent && !dryTotals.length && posted && (
                                <div>
                                    ✓ Journée {result.date} ingérée · {fmtInt(result.sheets.combined.parts)} pièces ·
                                    {' '}payout {fmtMoney(result.sheets.combined.payout)}
                                </div>
                            )}
                            {!alertSent && !dryTotals.length && !posted && <div>✓ Terminé pour {result.date} (rien à poster).</div>}
                            {sourceErrors.length > 0 && (
                                <ul>
                                    {sourceErrors.map((s) => <li key={s.source}>{s.source} : {s.error}</li>)}
                                </ul>
                            )}
                        </div>
                    )}
                    {err && <div className="inv-upload__err">⚠ {err}</div>}
                </div>
            )}
        </section>
    );
}

// MLJQ's figures are refused by the server until this device has given the password.
// It answers with an HttpOnly cookie, so there is nothing to keep here.
function MljqLogin({ message, onUnlocked }) {
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState(null);

    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        try {
            await loginMljq(password);
            onUnlocked();
        } catch (e2) {
            setErr(e2.message);
            setBusy(false);
        }
    };

    return (
        <section className="inv-card inv-upload">
            <div className="inv-card__head"><h2>🔒 MLJQ</h2></div>
            <form className="inv-upload__body" onSubmit={submit}>
                <p className="inv-upload__hint">{message}</p>
                {/* Names the saved login for password managers. */}
                <input type="text" name="username" value="MLJQ" autoComplete="username" readOnly hidden />
                <div className="inv-upload__row">
                    <input
                        type="password"
                        aria-label="Mot de passe MLJQ"
                        placeholder="Mot de passe"
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        disabled={busy}
                        className="inv-upload__token"
                        autoFocus
                    />
                </div>
                <div className="inv-upload__row">
                    <button type="submit" className="inv-upload__submit" disabled={busy || !password}>
                        {busy ? 'Vérification…' : 'Ouvrir'}
                    </button>
                </div>
                {err && <div className="inv-upload__err">⚠ {err}</div>}
            </form>
        </section>
    );
}

// Binobrick's older inventory series, computed from inventory.bsx. Another basis than
// the portals' stock, hence its own closed card rather than a line in the main chart.
function BsxEstimate({ series }) {
    const [open, setOpen] = useState(false);
    const last = series[series.length - 1];
    if (!last) return null;
    return (
        <section className="inv-card">
            <div className="inv-card__head">
                <h2>Ancienne estimation (fichier .bsx)</h2>
                <button type="button" className="inv-tab" onClick={() => setOpen((v) => !v)}>
                    {open ? 'Fermer' : 'Ouvrir'}
                </button>
            </div>
            {open && (
                <>
                    <p className="inv-upload__hint">
                        Calculée à partir du .bsx téléversé moins les ventes : {fmtMoney(last.totalValue)} au {last.date}.
                        Elle ne correspond pas au stock réel chez CFB et UFB.
                    </p>
                    <div className="inv-chart">
                        <ResponsiveContainer width="100%" height={220}>
                            <LineChart data={series} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                                <YAxis tick={{ fontSize: 11 }} tickFormatter={fmtMoneyShort} />
                                <Tooltip formatter={(v) => fmtMoney(v)} labelStyle={{ fontWeight: 700 }} />
                                <Line type="monotone" dataKey="totalValue" name="Estimation .bsx" stroke="#9ca3af" strokeWidth={2} dot={false} />
                            </LineChart>
                        </ResponsiveContainer>
                    </div>
                </>
            )}
        </section>
    );
}

// Re-read MLJQ's sales for a period: its first load, or a correction. Statistics only,
// so it can be repeated freely — no .bsx and no accounting sheet involved.
function MljqIngest({ lastDate, onIngested }) {
    const [token, setToken] = useState(() => {
        try { return localStorage.getItem(TOKEN_STORAGE_KEY) || ''; } catch { return ''; }
    });
    // With nothing stored yet, start from MLJQ's first month of sales (October 2026).
    const [from, setFrom] = useState(lastDate || '2026-10-01');
    const [to, setTo] = useState(() => ymdLocal(new Date(Date.now() - 86400000)));
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [err, setErr] = useState(null);
    const [open, setOpen] = useState(!lastDate);

    const persistToken = (v) => {
        setToken(v);
        try {
            if (v) localStorage.setItem(TOKEN_STORAGE_KEY, v);
            else localStorage.removeItem(TOKEN_STORAGE_KEY);
        } catch { /* ignore */ }
    };

    const submit = async (dryRun) => {
        setBusy(true);
        setResult(null);
        setErr(null);
        try {
            const params = new URLSearchParams({ vendor: 'mljq', startDate: from, endDate: to });
            if (dryRun) params.set('dryRun', '1');
            const res = await fetch(`/.netlify/functions/runIngestNow?${params.toString()}`, {
                method: 'POST',
                headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            setResult(data);
            if (data.sources.some((s) => s.stored)) onIngested?.();
        } catch (e) {
            setErr(e.message);
        } finally {
            setBusy(false);
        }
    };

    const sources = result?.sources || [];

    return (
        <section className="inv-card inv-upload">
            <div className="inv-card__head">
                <h2>Lire les ventes MLJQ</h2>
                <button type="button" className="inv-tab" onClick={() => setOpen((v) => !v)}>
                    {open ? 'Fermer' : 'Ouvrir'}
                </button>
            </div>
            {open && (
                <div className="inv-upload__body">
                    <p className="inv-upload__hint">
                        Relit les rapports CFB et UFB de MLJQ et remplace les journées de la période.
                        Statistiques seulement : rien n'est posté dans les feuilles comptables.
                    </p>
                    <div className="inv-upload__row">
                        <label>Du&nbsp;:{' '}
                            <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} disabled={busy} />
                        </label>
                        <label>Au&nbsp;:{' '}
                            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} disabled={busy} />
                        </label>
                    </div>
                    <div className="inv-upload__row">
                        <input
                            type="password"
                            placeholder="Ingest token (laisse vide si non requis)"
                            value={token}
                            onChange={(e) => persistToken(e.target.value)}
                            disabled={busy}
                            className="inv-upload__token"
                        />
                    </div>
                    <div className="inv-upload__row">
                        <button type="button" className="inv-upload__submit" onClick={() => submit(true)} disabled={busy || !from || !to}>
                            {busy ? 'Lecture en cours…' : 'Aperçu'}
                        </button>
                        <button type="button" className="inv-upload__submit" onClick={() => submit(false)} disabled={busy || !from || !to}>
                            Enregistrer
                        </button>
                    </div>
                    {result && (
                        <div className="inv-upload__ok">
                            <div style={{ marginBottom: 6 }}>
                                {result.dryRun ? '👁 Aperçu, rien enregistré · ' : 'Période lue · '}
                                du {result.startDate} au {result.endDate}
                            </div>
                            <table className="inv-invoice-table">
                                <thead>
                                    <tr>
                                        <th>Source</th>
                                        <th style={{ textAlign: 'right' }}>Jours avec ventes</th>
                                        <th style={{ textAlign: 'right' }}>Pièces</th>
                                        <th style={{ textAlign: 'right' }}>Ventes brutes (CAD)</th>
                                        <th style={{ textAlign: 'right' }}>Payout (CAD)</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {sources.filter((s) => s.totals).map((s) => (
                                        <tr key={s.source}>
                                            <td>{s.source}</td>
                                            <td style={{ textAlign: 'right' }}>{fmtInt(s.days)}</td>
                                            <td style={{ textAlign: 'right' }}>{fmtInt(s.totals.parts)}</td>
                                            <td style={{ textAlign: 'right' }}>{fmtMoney(s.totals.total)}</td>
                                            <td style={{ textAlign: 'right' }}>{fmtMoney(s.totals.payout)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                            {sources.filter((s) => s.error).map((s) => (
                                <div key={s.source} className="inv-upload__err">⚠ {s.source} : {s.error}</div>
                            ))}
                        </div>
                    )}
                    {err && <div className="inv-upload__err">⚠ {err}</div>}
                </div>
            )}
        </section>
    );
}

const ymdLocal = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
};

// Default period = the whole previous calendar month (what the monthly cron bills).
const defaultInvoiceRange = () => {
    const now = new Date();
    const firstThis = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastPrev = new Date(firstThis.getTime() - 86400000);
    const firstPrev = new Date(lastPrev.getFullYear(), lastPrev.getMonth(), 1);
    return { start: ymdLocal(firstPrev), end: ymdLocal(lastPrev) };
};

function InvoiceGenerator({ onGenerated }) {
    const [token, setToken] = useState(() => {
        try { return localStorage.getItem(TOKEN_STORAGE_KEY) || ''; } catch { return ''; }
    });
    const initial = defaultInvoiceRange();
    const [start, setStart] = useState(initial.start);
    const [end, setEnd] = useState(initial.end);
    const [to, setTo] = useState('');
    const [dryRun, setDryRun] = useState(false);
    // Who issues the invoices: Binobrick (9451-4502 QC inc.) or MLJQ S.E.N.C.
    const [issuer, setIssuer] = useState('bino');
    const isMljq = issuer === 'mljq';
    // Manual amounts entered from the report emails (payouts).
    const [cfbNet, setCfbNet] = useState('');
    const [cfbGross, setCfbGross] = useState('');
    const [cfbParts, setCfbParts] = useState('');
    const [ufbNet, setUfbNet] = useState('');
    const [ufbGross, setUfbGross] = useState('');
    const [ufbParts, setUfbParts] = useState('');
    const [rate, setRate] = useState('');   // Manon's final USD→CAD rate
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [err, setErr] = useState(null);

    const persistToken = (v) => {
        setToken(v);
        try {
            if (v) localStorage.setItem(TOKEN_STORAGE_KEY, v);
            else localStorage.removeItem(TOKEN_STORAGE_KEY);
        } catch { /* ignore */ }
    };

    const submit = async () => {
        if (!start || !end) return;
        if (start > end) { setErr('La date de début est après la date de fin.'); return; }
        if (cfbNet === '' && ufbNet === '') {
            setErr('Entre au moins un montant (CFB en CAD et/ou UFB en US).'); return;
        }
        if (ufbNet !== '' && rate === '') {
            setErr('Le taux (de Manon) est requis pour la facture UFB.'); return;
        }
        setBusy(true);
        setResult(null);
        setErr(null);
        try {
            const params = new URLSearchParams({ start, end, issuer });
            if (to) params.set('to', to);
            if (cfbNet !== '') params.set('cfbNet', cfbNet);
            if (cfbGross !== '') params.set('cfbGross', cfbGross);
            if (cfbParts !== '') params.set('cfbParts', cfbParts);
            if (ufbNet !== '') params.set('ufbNet', ufbNet);
            if (ufbGross !== '') params.set('ufbGross', ufbGross);
            if (ufbParts !== '') params.set('ufbParts', ufbParts);
            if (rate !== '') params.set('rate', rate);
            if (dryRun) params.set('dryRun', '1');
            const res = await fetch(`/.netlify/functions/runInvoiceNow?${params.toString()}`, {
                method: 'POST',
                headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            setResult(data);
            if (data?.emailed) onGenerated?.();
        } catch (e) {
            setErr(e.message);
        } finally {
            setBusy(false);
        }
    };

    const invoices = result?.invoices ? Object.values(result.invoices) : [];

    return (
        <section className="inv-card inv-upload">
            <div className="inv-card__head">
                <h2>Générer les factures</h2>
            </div>
            <div className="inv-upload__body">
                <div className="inv-upload__row">
                    <label>
                        Émetteur&nbsp;:{' '}
                        <select value={issuer} onChange={(e) => setIssuer(e.target.value)} disabled={busy}>
                            <option value="bino">Binobrick — 9451-4502 QC inc.</option>
                            <option value="mljq">MLJQ S.E.N.C.</option>
                        </select>
                    </label>
                </div>
                <div className="inv-upload__row">
                    <label>
                        Période — du&nbsp;:{' '}
                        <input type="date" value={start} onChange={(e) => setStart(e.target.value)} disabled={busy} />
                    </label>
                    {'  '}
                    <label>
                        au&nbsp;:{' '}
                        <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} disabled={busy} />
                    </label>
                </div>

                <fieldset className="inv-fieldset" disabled={busy}>
                    <legend>CFB — {isMljq ? 'Distribution Canada First Bricks inc.' : 'Canada First Bricks'} (CAD, TPS/TVQ en sus)</legend>
                    <div className="inv-upload__row">
                        <label>Montant net (payout) CAD&nbsp;:{' '}
                            <input type="number" step="0.01" min="0" placeholder="ex. 1234,56" value={cfbNet} onChange={(e) => setCfbNet(e.target.value)} />
                        </label>
                        <label>Ventes brutes CAD (opt.)&nbsp;:{' '}
                            <input type="number" step="0.01" min="0" value={cfbGross} onChange={(e) => setCfbGross(e.target.value)} style={{ maxWidth: 130 }} />
                        </label>
                        <label>Pièces (opt.)&nbsp;:{' '}
                            <input type="number" step="1" min="0" value={cfbParts} onChange={(e) => setCfbParts(e.target.value)} style={{ maxWidth: 100 }} />
                        </label>
                    </div>
                </fieldset>

                <fieldset className="inv-fieldset" disabled={busy}>
                    <legend>UFB — {isMljq ? 'USA First Bricks inc.' : 'USA First Bricks'} (US → CAD, sans taxes)</legend>
                    <div className="inv-upload__row">
                        <label>Montant net (payout) US&nbsp;:{' '}
                            <input type="number" step="0.01" min="0" placeholder="ex. 713,15" value={ufbNet} onChange={(e) => setUfbNet(e.target.value)} />
                        </label>
                        <label>Taux USD→CAD (Manon)&nbsp;:{' '}
                            <input type="number" step="0.0001" min="0" placeholder="ex. 1,3786" value={rate} onChange={(e) => setRate(e.target.value)} style={{ maxWidth: 120 }} />
                        </label>
                    </div>
                    <div className="inv-upload__row">
                        <label>Ventes brutes US (opt.)&nbsp;:{' '}
                            <input type="number" step="0.01" min="0" value={ufbGross} onChange={(e) => setUfbGross(e.target.value)} style={{ maxWidth: 130 }} />
                        </label>
                        <label>Pièces (opt.)&nbsp;:{' '}
                            <input type="number" step="1" min="0" value={ufbParts} onChange={(e) => setUfbParts(e.target.value)} style={{ maxWidth: 100 }} />
                        </label>
                    </div>
                </fieldset>

                <div className="inv-upload__row">
                    <label>
                        Envoyer à (optionnel)&nbsp;:{' '}
                        <input
                            type="email"
                            placeholder="par défaut : ton courriel configuré"
                            value={to}
                            onChange={(e) => setTo(e.target.value)}
                            disabled={busy}
                            style={{ minWidth: 260 }}
                        />
                    </label>
                </div>
                <div className="inv-upload__row">
                    <label>
                        <input
                            type="checkbox"
                            checked={dryRun}
                            onChange={(e) => setDryRun(e.target.checked)}
                            disabled={busy}
                        />
                        {' '}Aperçu seulement (calcule et génère les PDF sans envoyer le courriel)
                    </label>
                </div>
                <div className="inv-upload__row">
                    <input
                        type="password"
                        placeholder="Ingest token (laisse vide si non requis)"
                        value={token}
                        onChange={(e) => persistToken(e.target.value)}
                        disabled={busy}
                        className="inv-upload__token"
                    />
                </div>
                <div className="inv-upload__row">
                    <button
                        type="button"
                        className="inv-upload__submit"
                        onClick={submit}
                        disabled={busy}
                    >
                        {busy ? 'Génération en cours…' : (dryRun ? 'Générer l\'aperçu' : 'Générer et envoyer')}
                    </button>
                </div>

                {result && (
                    <div className="inv-upload__ok">
                        {result.draft && (
                            <div style={{ color: '#7a5b00', marginBottom: 8 }}>
                                ⚠ Coordonnées légales incomplètes — les PDF portent la mention « BROUILLON ».
                            </div>
                        )}
                        <div style={{ marginBottom: 8 }}>
                            {result.emailed
                                ? `✓ Factures envoyées à ${result.recipient}`
                                : '✓ Aperçu généré (courriel non envoyé)'}
                        </div>
                        <table className="inv-invoice-table">
                            <thead>
                                <tr>
                                    <th>No</th><th>Client</th>
                                    <th style={{ textAlign: 'right' }}>Pièces</th>
                                    <th style={{ textAlign: 'right' }}>Net (payout)</th>
                                    <th style={{ textAlign: 'right' }}>Total</th>
                                </tr>
                            </thead>
                            <tbody>
                                {invoices.map((inv) => (
                                    <tr key={inv.number}>
                                        <td>{inv.number}</td>
                                        <td>{inv.client}</td>
                                        <td style={{ textAlign: 'right' }}>{inv.parts != null ? fmtInt(inv.parts) : '—'}</td>
                                        <td style={{ textAlign: 'right' }}>
                                            {fmtInt(inv.netNative)} {inv.currencyNative}
                                            {inv.rate ? <span style={{ color: '#888' }}> × {inv.rate}</span> : null}
                                        </td>
                                        <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmtMoney(inv.total)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                {err && <div className="inv-upload__err">⚠ {err}</div>}
            </div>
        </section>
    );
}

// History of emitted invoices, read from the ledger blob (token-gated). Each row
// can re-download the archived PDF.
function InvoiceHistory({ reloadTick }) {
    const [token] = useState(() => {
        try { return localStorage.getItem(TOKEN_STORAGE_KEY) || ''; } catch { return ''; }
    });
    const [rows, setRows] = useState(null);
    const [mljqHidden, setMljqHidden] = useState(false);
    const [err, setErr] = useState(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let cancel = false;
        (async () => {
            setBusy(true);
            setErr(null);
            try {
                const res = await fetch('/.netlify/functions/getInvoiceHistory', {
                    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
                if (!cancel) { setRows(data.history || []); setMljqHidden(Boolean(data.mljqHidden)); }
            } catch (e) {
                if (!cancel) setErr(e.message);
            } finally {
                if (!cancel) setBusy(false);
            }
        })();
        return () => { cancel = true; };
    }, [token, reloadTick]);

    const download = async (number) => {
        try {
            const res = await fetch(`/.netlify/functions/getInvoicePdf?number=${encodeURIComponent(number)}`, {
                headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            });
            if (!res.ok) {
                const d = await res.json().catch(() => ({}));
                throw new Error(d?.error || `HTTP ${res.status}`);
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${number}.pdf`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        } catch (e) {
            setErr(e.message);
        }
    };

    return (
        <section className="inv-card">
            <div className="inv-card__head"><h2>Historique des factures</h2></div>
            {err && <div className="inv-upload__err">⚠ {err}</div>}
            {busy && !rows && <div className="inv-empty">Chargement…</div>}
            {mljqHidden && <p className="inv-upload__hint">🔒 Les factures de MLJQ sont masquées : ouvre d'abord l'onglet MLJQ avec son mot de passe.</p>}
            {rows && rows.length === 0 && <div className="inv-empty">Aucune facture émise pour l'instant.</div>}
            {rows && rows.length > 0 && (
                <table className="inv-invoice-table">
                    <thead>
                        <tr>
                            <th>No</th><th>Période</th><th>Émise le</th><th>Client</th>
                            <th style={{ textAlign: 'right' }}>Total</th>
                            <th style={{ textAlign: 'right' }}>Conv.</th>
                            <th></th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((r, i) => (
                            <tr key={`${r.number}-${r.generatedAt || i}`}>
                                <td>{r.number}</td>
                                <td>{r.period?.label || r.period?.key || '—'}</td>
                                <td>{(r.generatedAt || r.issueDate || '').slice(0, 10)}</td>
                                <td>{r.client}</td>
                                <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmtMoney(r.total)}</td>
                                <td style={{ textAlign: 'right' }}>
                                    {r.rate != null ? r.rate : '—'}
                                </td>
                                <td style={{ textAlign: 'right' }}>
                                    <button type="button" className="inv-tab" onClick={() => download(r.number)}>PDF</button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </section>
    );
}

function pickRange(entries, days) {
    if (!entries?.length) return [];
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    const cutoffKey = cutoff.toISOString().slice(0, 10);
    return entries.filter((e) => e.key >= cutoffKey);
}

// Probe both CFB sessions; an expired one triggers the reset-email flow server-side.
function CookieCheck() {
    const [token, setToken] = useState(() => {
        try { return localStorage.getItem(TOKEN_STORAGE_KEY) || ''; } catch { return ''; }
    });
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [err, setErr] = useState(null);
    const [open, setOpen] = useState(false);

    const persistToken = (v) => {
        setToken(v);
        try {
            if (v) localStorage.setItem(TOKEN_STORAGE_KEY, v);
            else localStorage.removeItem(TOKEN_STORAGE_KEY);
        } catch { /* ignore */ }
    };

    const test = async () => {
        setBusy(true);
        setResult(null);
        setErr(null);
        try {
            const res = await fetch('/.netlify/functions/checkCookies', {
                method: 'POST',
                headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            setResult(data);
        } catch (e) {
            setErr(e.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="inv-card inv-upload">
            <div className="inv-card__head">
                <h2>Tester les sessions CFB</h2>
                <button type="button" className="inv-tab" onClick={() => setOpen((v) => !v)}>
                    {open ? 'Fermer' : 'Ouvrir'}
                </button>
            </div>
            {open && (
                <div className="inv-upload__body">
                    <div className="inv-upload__row">
                        <input
                            type="password"
                            placeholder="Ingest token (laisse vide si non requis)"
                            value={token}
                            onChange={(e) => persistToken(e.target.value)}
                            disabled={busy}
                            className="inv-upload__token"
                        />
                    </div>
                    <div className="inv-upload__row">
                        <button type="button" className="inv-upload__submit" onClick={test} disabled={busy}>
                            {busy ? 'Test en cours…' : 'Tester les cookies (CA + US)'}
                        </button>
                    </div>
                    {result && (
                        <div className="inv-upload__ok">
                            {result.results.map((r) => (
                                <div key={r.source}>
                                    {r.ok ? '✓' : '⚠'} {r.source} :{' '}
                                    {r.ok ? 'session valide' : (r.authExpired ? 'session expirée' : 'erreur')}
                                    {r.resetEmailSent && ' — courriel de réinitialisation envoyé'}
                                    {!r.ok && !r.authExpired && r.error ? ` (${r.error})` : ''}
                                </div>
                            ))}
                        </div>
                    )}
                    {err && <div className="inv-upload__err">⚠ {err}</div>}
                </div>
            )}
        </section>
    );
}

// Replay the weekly streamlined-sheet aggregate (CA / US / both) for a given week —
// for a week the Saturday cron missed (e.g. a token expiry).
function WeeklyPush() {
    const [token, setToken] = useState(() => {
        try { return localStorage.getItem(TOKEN_STORAGE_KEY) || ''; } catch { return ''; }
    });
    const [date, setDate] = useState(() => {
        const d = new Date();
        d.setDate(d.getDate() - 1);   // default: last week (yesterday snaps to its Friday)
        return d.toISOString().slice(0, 10);
    });
    const [source, setSource] = useState('');   // '' = both
    const [dryRun, setDryRun] = useState(true);  // preview first by default
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [err, setErr] = useState(null);
    const [open, setOpen] = useState(false);

    const persistToken = (v) => {
        setToken(v);
        try {
            if (v) localStorage.setItem(TOKEN_STORAGE_KEY, v);
            else localStorage.removeItem(TOKEN_STORAGE_KEY);
        } catch { /* ignore */ }
    };

    const submit = async () => {
        if (!date) return;
        setBusy(true);
        setResult(null);
        setErr(null);
        try {
            const params = new URLSearchParams({ date });
            if (source) params.set('source', source);
            if (dryRun) params.set('dryRun', '1');
            const res = await fetch(`/.netlify/functions/runWeeklyNow?${params.toString()}`, {
                method: 'POST',
                headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            setResult(data);
        } catch (e) {
            setErr(e.message);
        } finally {
            setBusy(false);
        }
    };

    const totals = result?.totals ? Object.entries(result.totals) : [];

    return (
        <section className="inv-card inv-upload">
            <div className="inv-card__head">
                <h2>Rejouer le push hebdomadaire</h2>
                <button type="button" className="inv-tab" onClick={() => setOpen((v) => !v)}>
                    {open ? 'Fermer' : 'Ouvrir'}
                </button>
            </div>
            {open && (
                <div className="inv-upload__body">
                    <p className="inv-upload__hint">
                        Repousse l'agrégat de la semaine (Lun→Ven) vers la feuille — pour une semaine ratée
                        par le cron (ex. token expiré). Un push par source.
                    </p>
                    <div className="inv-upload__row">
                        <label>
                            Semaine (n'importe quel jour)&nbsp;:{' '}
                            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} disabled={busy} />
                        </label>
                        <label>
                            Source&nbsp;:{' '}
                            <select value={source} onChange={(e) => setSource(e.target.value)} disabled={busy}>
                                <option value="">Les deux (CA + US)</option>
                                <option value="CA">CA seulement</option>
                                <option value="US">US seulement</option>
                            </select>
                        </label>
                    </div>
                    <div className="inv-upload__row">
                        <label>
                            <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} disabled={busy} />
                            {' '}Aperçu seulement (n'écrit rien dans la feuille)
                        </label>
                    </div>
                    <div className="inv-upload__row">
                        <input
                            type="password"
                            placeholder="Ingest token (laisse vide si non requis)"
                            value={token}
                            onChange={(e) => persistToken(e.target.value)}
                            disabled={busy}
                            className="inv-upload__token"
                        />
                    </div>
                    <div className="inv-upload__row">
                        <button type="button" className="inv-upload__submit" onClick={submit} disabled={!date || busy}>
                            {busy ? 'En cours…' : (dryRun ? 'Aperçu' : 'Pousser vers la feuille')}
                        </button>
                    </div>

                    {result && (
                        <div className="inv-upload__ok">
                            <div style={{ marginBottom: 8 }}>
                                {result.dryRun ? '👁 Aperçu — rien écrit · ' : '✓ Poussé · '}
                                semaine finissant {result.weekEnding}
                            </div>
                            {totals.length === 0 && <div>{result.note || 'Aucune vente pour cette semaine.'}</div>}
                            {totals.length > 0 && (
                                <table className="inv-invoice-table">
                                    <thead>
                                        <tr>
                                            <th>Source</th>
                                            <th style={{ textAlign: 'right' }}>Ventes (C)</th>
                                            <th style={{ textAlign: 'right' }}>Frais (C)</th>
                                            <th style={{ textAlign: 'right' }}>Net</th>
                                            <th style={{ textAlign: 'right' }}>Pièces</th>
                                            <th>État</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {totals.map(([src, t]) => (
                                            <tr key={src}>
                                                <td>{src === 'CA' ? 'CA (taxable)' : 'US (export)'}</td>
                                                <td style={{ textAlign: 'right' }}>{fmtMoney(t.postTotal)}</td>
                                                <td style={{ textAlign: 'right' }}>{fmtMoney(-t.postFees)}</td>
                                                <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmtMoney(t.postTotal - t.postFees)}</td>
                                                <td style={{ textAlign: 'right' }}>{fmtInt(t.parts)}</td>
                                                <td>{result.sheets?.[src]?.step === 'sheets_posted' ? '✓ posté' : (result.sheets?.[src]?.step === 'dry_run' ? 'aperçu' : (result.sheets?.[src]?.error || '—'))}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                            {result.errors?.length > 0 && (
                                <ul style={{ color: '#b45309', marginTop: 8 }}>
                                    {result.errors.map((x, i) => <li key={i}>{x}</li>)}
                                </ul>
                            )}
                        </div>
                    )}
                    {err && <div className="inv-upload__err">⚠ {err}</div>}
                </div>
            )}
        </section>
    );
}

// Look up a single day's sales, split CFB (Canada) vs UFB (USA). Reads the daily
// buckets already loaded — no extra request. US money is stored in CAD.
function DaySales({ daily }) {
    const latest = daily.length ? daily[daily.length - 1].key : '';
    const [date, setDate] = useState(latest);
    const day = daily.find((d) => d.key === date) || null;
    const ca = day?.bySource?.CA || null;
    const us = day?.bySource?.US || null;

    const col = (s) => (
        <>
            <td className="num">{s ? fmtInt(s.parts) : '—'}</td>
            <td className="num">{s ? fmtMoney(s.total) : '—'}</td>
            <td className="num">{s ? fmtMoney(s.payout) : '—'}</td>
        </>
    );

    return (
        <section className="inv-card">
            <div className="inv-card__head">
                <h2>Ventes d'une journée</h2>
                <input
                    type="date"
                    value={date}
                    max={latest || undefined}
                    onChange={(e) => setDate(e.target.value)}
                />
            </div>
            {!day ? (
                <div className="inv-empty">Aucune vente enregistrée le {date || '—'}.</div>
            ) : (
                <table className="inv-day-table">
                    <thead>
                        <tr>
                            <th>Source</th>
                            <th className="num">Pièces</th>
                            <th className="num">Ventes brutes</th>
                            <th className="num">Payout</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr><td>CFB (Canada)</td>{col(ca)}</tr>
                        <tr><td>UFB (USA)</td>{col(us)}</tr>
                        <tr className="inv-day-table__total">
                            <td>Total</td>
                            <td className="num">{fmtInt(day.parts)}</td>
                            <td className="num">{fmtMoney(day.total)}</td>
                            <td className="num">{fmtMoney(day.payout)}</td>
                        </tr>
                    </tbody>
                </table>
            )}
        </section>
    );
}

// Trend (extreme periods left out) or the exact figures, for both sales graphs.
function TrendToggle({ trend, onChange }) {
    return (
        <div className="inv-range-tabs" role="group" aria-label="Courbe affichée">
            {[[true, 'Tendance'], [false, 'Valeurs réelles']].map(([key, label]) => (
                <button
                    key={label}
                    type="button"
                    aria-pressed={trend === key}
                    className={`inv-tab ${trend === key ? 'inv-tab--active' : ''}`}
                    onClick={() => onChange(key)}
                >
                    {label}
                </button>
            ))}
        </div>
    );
}

// Tooltip of a trend graph: the curve's level, then what was really sold.
function TrendTooltip({ active, label, payload }) {
    if (!active || !payload?.length) return null;
    const row = payload[0].payload;
    return (
        <div className="inv-trend-tip">
            <strong>{label}</strong>
            {payload.map((p) => (
                <div key={p.dataKey}>
                    <span className="inv-trend-tip__mark" style={{ background: p.stroke }} />
                    {p.name} : tendance {fmtMoney(p.value)}
                    {row[p.dataKey.replace('Trend', '')] != null
                        && <span className="inv-trend-tip__real"> · réel {fmtMoney(row[p.dataKey.replace('Trend', '')])}</span>}
                </div>
            ))}
        </div>
    );
}

export default function InventoryDashboard() {
    const [params, setParams] = useSearchParams();
    const vendor = Object.hasOwn(VENDORS, params.get('vendeur') || '') ? params.get('vendeur') : 'binobrick';
    return (
        <div className="inv-dash">
            <div className="inv-vendors" role="group" aria-label="Vendeur">
                {Object.entries(VENDORS).map(([key, label]) => (
                    <button
                        key={key}
                        type="button"
                        aria-pressed={vendor === key}
                        className={`inv-tab ${vendor === key ? 'inv-tab--active' : ''}`}
                        onClick={() => setParams(key === 'binobrick' ? {} : { vendeur: key })}
                    >
                        {label}
                    </button>
                ))}
            </div>
            {/* key: switching seller starts from a clean state, never mixing two sellers' data */}
            <VendorDashboard key={vendor} vendor={vendor} />
        </div>
    );
}

function VendorDashboard({ vendor }) {
    const isMljq = vendor === 'mljq';
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [err, setErr] = useState(null);
    const [locked, setLocked] = useState(null);   // the server's message while MLJQ is locked
    const [range, setRange] = useState(30);
    const [customStart, setCustomStart] = useState('');
    const [customEnd, setCustomEnd] = useState('');
    const [reloadTick, setReloadTick] = useState(0);
    const [invoiceTick, setInvoiceTick] = useState(0);
    const [tab, setTab] = useState('sales');
    const [bucket, setBucket] = useState('monthly');   // weekly | monthly
    const [trend, setTrend] = useState(true);   // sales graphs: smoothed trend, or exact figures
    // Snapshot history is loaded lazily the first time the Inventaire tab is opened,
    // to keep the initial dashboard load light.
    const [invHistory, setInvHistory] = useState(null);
    const [estimate, setEstimate] = useState([]);
    const [invHistoryLoading, setInvHistoryLoading] = useState(false);
    const [invHistoryErr, setInvHistoryErr] = useState(null);

    useEffect(() => {
        let cancel = false;
        (async () => {
            try {
                setLoading(true);
                setErr(null);
                const d = await getInventorySnapshot(vendor);
                if (!cancel) { setData(d); setLocked(null); }
            } catch (e) {
                if (cancel) return;
                if (e.details?.locked) setLocked(e.message);
                else setErr(e.message || 'Erreur de chargement');
            } finally {
                if (!cancel) setLoading(false);
            }
        })();
        return () => { cancel = true; };
    }, [reloadTick, vendor]);

    // Lazy-load the inventory snapshot history when the Inventaire tab first opens.
    useEffect(() => {
        if (tab !== 'inventory' || invHistory !== null) return;
        let cancel = false;
        (async () => {
            try {
                setInvHistoryLoading(true);
                setInvHistoryErr(null);
                const d = await getInventoryHistory(vendor);
                if (!cancel) { setInvHistory(d.history || []); setEstimate(d.estimate || []); }
            } catch (e) {
                if (!cancel) setInvHistoryErr(e.message || 'Erreur de chargement');
            } finally {
                if (!cancel) setInvHistoryLoading(false);
            }
        })();
        return () => { cancel = true; };
        // Not invHistoryLoading: setting it would re-run this effect and cancel its own request.
    }, [tab, invHistory, vendor]);

    const dailySeries = useMemo(() => {
        const all = data?.sales?.daily || [];
        if (range === 'custom') {
            if (!customStart || !customEnd) return all;
            return all.filter((e) => e.key >= customStart && e.key <= customEnd);
        }
        return pickRange(all, range);
    }, [data, range, customStart, customEnd]);

    // Flatten per-source gross sales for the daily chart (CFB = CA, UFB = US).
    const chartData = useMemo(
        () => dailySeries.map((d) => ({
            key: d.key,
            cfb: d.bySource?.CA?.total || 0,
            ufb: d.bySource?.US?.total || 0,
        })),
        [dailySeries],
    );

    // The trend is computed on the whole history, then cut to the displayed range, so
    // changing the range never changes the curve. A source without an entry for a day
    // wasn't read that day: null, not zero. Today, if present, isn't over.
    const daysTrend = useMemo(() => {
        const today = ymdLocal(new Date());
        const days = (data?.sales?.daily || []).filter((d) => d.key < today);
        const of = (src) => dailyTrend(days.map((d) => ({ key: d.key, value: d.bySource?.[src]?.total ?? null })));
        return { cfb: of('CA'), ufb: of('US') };
    }, [data]);
    const dailyTrendData = useMemo(
        () => dailySeries.map((d) => ({
            key: d.key,
            cfb: d.bySource?.CA?.total ?? null,
            ufb: d.bySource?.US?.total ?? null,
            cfbTrend: daysTrend.cfb.points.get(d.key) ?? null,
            ufbTrend: daysTrend.ufb.points.get(d.key) ?? null,
        })),
        [dailySeries, daysTrend],
    );

    // Same for the weekly / monthly graph, on complete periods only.
    const periodsTrend = useMemo(() => {
        const days = (data?.sales?.daily || []).map((d) => ({ key: d.key, value: d.payout }));
        const t = periodTrend(data?.sales?.[bucket] || [], days, bucket);
        return { ...t, rows: t.rows.map((p) => ({ key: p.key, payout: p.payout, payoutTrend: p.trend })) };
    }, [data, bucket]);

    // Aggregate the currently-displayed range, split by source (CFB = CA, UFB = US).
    const windowStats = useMemo(() => {
        const z = () => ({ parts: 0, total: 0, payout: 0, fees: 0 });
        const acc = { ...z(), CA: z(), US: z() };
        for (const d of dailySeries) {
            acc.parts += d.parts || 0; acc.total += d.total || 0;
            acc.payout += d.payout || 0; acc.fees += d.fees || 0;
            for (const src of ['CA', 'US']) {
                const s = d.bySource?.[src];
                if (!s) continue;
                acc[src].parts += s.parts || 0; acc[src].total += s.total || 0;
                acc[src].payout += s.payout || 0; acc[src].fees += s.fees || 0;
            }
        }
        return acc;
    }, [dailySeries]);

    const totals = useMemo(() => {
        const sum = (rows) => rows.reduce((acc, r) => ({
            parts: acc.parts + (r.parts || 0),
            lots: acc.lots + (r.lots || 0),
            total: acc.total + (r.total || 0),
            payout: acc.payout + (r.payout || 0),
            fees: acc.fees + (r.fees || 0),
        }), { parts: 0, lots: 0, total: 0, payout: 0, fees: 0 });
        const last = (data?.sales?.daily || []).slice(-1)[0];
        const week = pickRange(data?.sales?.daily || [], 7);
        const month = pickRange(data?.sales?.daily || [], 30);
        const year = pickRange(data?.sales?.daily || [], 365);
        return { last, week: sum(week), month: sum(month), year: sum(year) };
    }, [data]);

    const derived = useMemo(() => {
        const daily = data?.sales?.daily || [];
        const month30 = pickRange(daily, 30);

        // Average daily payout — use min(30, days_since_first_entry) for a fairer denominator
        // when we have less than 30 days of history.
        const firstDate = daily[0]?.key;
        let denom = 30;
        if (firstDate) {
            const ms = (Date.now() - new Date(firstDate + 'T00:00:00Z').getTime()) / 86400000;
            denom = Math.max(1, Math.min(30, Math.ceil(ms) + 1));
        }
        const sum30 = month30.reduce((a, r) => a + (r.payout || 0), 0);
        const avgDaily = sum30 / denom;

        // Platforms vs manuals over the 30d window
        const split = month30.reduce((acc, r) => {
            for (const [section, vals] of Object.entries(r.bySection || {})) {
                const isPlatform = /platform/i.test(section);
                const target = isPlatform ? acc.platforms : acc.manuals;
                target.parts += Number(vals.parts || 0);
                target.payout += Number(vals.payout || 0);
                target.total += Number(vals.total || 0);
            }
            return acc;
        }, {
            platforms: { parts: 0, payout: 0, total: 0 },
            manuals: { parts: 0, payout: 0, total: 0 },
        });

        // Sales ratio: 30d payout / median inventory value over the same window.
        // The median is computed server-side (invStats) so the initial payload no
        // longer ships the whole snapshot history.
        const medianInvValue = data?.invStats?.medianInvValue ?? null;
        const salesRatio = medianInvValue ? sum30 / medianInvValue : null;

        return { avgDaily, split, sum30, salesRatio, medianInvValue, invSnapCount: data?.invStats?.invSnapCount ?? 0 };
    }, [data]);

    // The full snapshot history (Inventaire tab charts) is already downsampled to
    // one point per day server-side, so use it as-is.
    const invSeries = invHistory || [];

    // A reload keeps the page (and the result just shown) in place.
    if (loading && !data) return <div className="inv-page-loading">Chargement de l'inventaire…</div>;
    if (locked) return <MljqLogin message={locked} onUnlocked={() => { setLocked(null); setReloadTick((n) => n + 1); }} />;
    if (err) return <div className="inv-error">⚠ {err}</div>;
    if (!data) return null;

    const inv = data.inventory;
    const sales = data.sales;
    const hasSales = sales.daily?.length > 0;   // nothing loaded yet is not the same as 0 $
    // Read every morning as of the day before: older means the last reads failed.
    const stale = inv && inv.date < ymdLocal(new Date(Date.now() - 2 * 86400000));

    return (
        <>
            <header className="inv-header">
                <h1>{VENDORS[vendor]}</h1>
                <p className="inv-subtitle">
                    {inv ? (
                        <>
                            <strong>Stock restant chez CFB et UFB au {inv.date} :</strong>{' '}
                            {fmtInt(inv.totalLots)} lots · {fmtInt(inv.totalParts)} pièces ·
                            valeur {fmtMoney(inv.totalValue)}
                            {stale && ' — ⚠ dernière lecture réussie, pas le stock du jour'}
                        </>
                    ) : 'Stock chez CFB et UFB pas encore lu'}
                </p>
            </header>

            {/* The .bsx, the daily ingest and the weekly push are Binobrick's alone. */}
            {isMljq ? (
                <MljqIngest
                    lastDate={sales.daily?.[sales.daily.length - 1]?.key}
                    onIngested={() => setReloadTick((n) => n + 1)}
                />
            ) : (
                <>
                    <UploadBsx onUploaded={() => setReloadTick((n) => n + 1)} />
                    <RunIngest />
                </>
            )}
            <CookieCheck />
            {!isMljq && <WeeklyPush />}

            <nav className="inv-tabs-nav">
                <button
                    type="button"
                    className={`inv-tabs-nav__btn ${tab === 'sales' ? 'inv-tabs-nav__btn--active' : ''}`}
                    onClick={() => setTab('sales')}
                >
                    Ventes
                </button>
                <button
                    type="button"
                    className={`inv-tabs-nav__btn ${tab === 'inventory' ? 'inv-tabs-nav__btn--active' : ''}`}
                    onClick={() => setTab('inventory')}
                >
                    Inventaire
                </button>
                <button
                    type="button"
                    className={`inv-tabs-nav__btn ${tab === 'invoice' ? 'inv-tabs-nav__btn--active' : ''}`}
                    onClick={() => setTab('invoice')}
                >
                    Factures
                </button>
            </nav>

            {tab === 'sales' && (
                <>
                    <section className="inv-kpis">
                        <Kpi
                            label="Aujourd'hui"
                            value={totals.last ? fmtMoney(totals.last.payout) : '—'}
                            sub={totals.last ? `${fmtInt(totals.last.parts)} pièces · ${fmtInt(totals.last.lots)} lots` : null}
                        />
                        <Kpi
                            label="7 derniers jours"
                            value={hasSales ? fmtMoney(totals.week.payout) : '—'}
                            sub={`${fmtInt(totals.week.parts)} pièces · ${fmtInt(totals.week.lots)} lots`}
                        />
                        <Kpi
                            label="30 derniers jours"
                            value={hasSales ? fmtMoney(totals.month.payout) : '—'}
                            sub={`${fmtInt(totals.month.parts)} pièces · ${fmtInt(totals.month.lots)} lots`}
                        />
                        <Kpi
                            label="365 derniers jours"
                            value={hasSales ? fmtMoney(totals.year.payout) : '—'}
                            sub={`${fmtInt(totals.year.parts)} pièces · ${fmtInt(totals.year.lots)} lots`}
                        />
                    </section>

                    <section className="inv-kpis">
                        <Kpi
                            label="Moyenne quotidienne (30j)"
                            value={hasSales ? fmtMoney(derived.avgDaily) : '—'}
                        />
                        <Kpi
                            label="Ratio ventes / inventaire (30j)"
                            value={
                                derived.salesRatio == null || !hasSales
                                    ? '—'
                                    : `${(derived.salesRatio * 100).toLocaleString('fr-CA', { maximumFractionDigits: 2 })} %`
                            }
                            sub={
                                derived.medianInvValue
                                    ? `Stock CFB/UFB médian : ${fmtMoney(derived.medianInvValue)} (${fmtInt(derived.invSnapCount)} lecture${derived.invSnapCount > 1 ? 's' : ''})`
                                    : null
                            }
                        />
                    </section>

                    <DaySales key={sales.daily?.[sales.daily.length - 1]?.key} daily={sales.daily || []} />

                    <section className="inv-card">
                        <div className="inv-card__head">
                            <h2>Ventes quotidiennes</h2>
                            <TrendToggle trend={trend} onChange={setTrend} />
                            <div className="inv-range-tabs">
                                {[7, 30, 90, 365].map((d) => (
                                    <button
                                        key={d}
                                        className={`inv-tab ${range === d ? 'inv-tab--active' : ''}`}
                                        onClick={() => setRange(d)}
                                    >
                                        {d}j
                                    </button>
                                ))}
                                <button
                                    className={`inv-tab ${range === 'custom' ? 'inv-tab--active' : ''}`}
                                    onClick={() => setRange('custom')}
                                >
                                    Intervalle
                                </button>
                            </div>
                        </div>

                        {range === 'custom' && (
                            <div className="inv-range-custom">
                                <label>Du{' '}
                                    <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} />
                                </label>
                                <label>Au{' '}
                                    <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} />
                                </label>
                            </div>
                        )}

                        <div className="inv-substats">
                            <div><span>Pièces</span><strong>{fmtInt(windowStats.parts)}</strong></div>
                            <div><span>Ventes brutes</span><strong>{fmtMoney(windowStats.total)}</strong></div>
                            <div><span>Payout</span><strong>{fmtMoney(windowStats.payout)}</strong></div>
                            <div><span>Frais</span><strong>{fmtMoney(windowStats.fees)}</strong></div>
                            <div>
                                <span>CFB (Canada)</span>
                                <strong>{fmtMoney(windowStats.CA.payout)}</strong>
                                <small>{fmtInt(windowStats.CA.parts)} pièces</small>
                            </div>
                            <div>
                                <span>UFB (USA)</span>
                                <strong>{fmtMoney(windowStats.US.payout)}</strong>
                                <small>{fmtInt(windowStats.US.parts)} pièces</small>
                            </div>
                        </div>

                        {trend && (
                            <p className="inv-trend-note">
                                Tendance lissée sur environ 3 semaines, sans les valeurs extrêmes. Les montants réels
                                s'affichent au survol ou au toucher.
                                {[['CFB (Canada)', daysTrend.cfb], ['UFB (USA)', daysTrend.ufb]]
                                    .filter(([, t]) => !t.enough)
                                    .map(([name, t]) => ` ${name} : pas encore assez de ventes pour une tendance (${t.count} jours, il en faut au moins ${t.needed}).`)}
                            </p>
                        )}

                        {trend && (daysTrend.cfb.enough || daysTrend.ufb.enough) && (
                        <div className="inv-chart">
                            <ResponsiveContainer width="100%" height={280}>
                                <LineChart data={dailyTrendData} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                                    <XAxis dataKey="key" tick={{ fontSize: 11 }} />
                                    <YAxis tick={{ fontSize: 11 }} tickFormatter={fmtMoneyShort} />
                                    <Tooltip content={<TrendTooltip />} />
                                    <Legend />
                                    {daysTrend.cfb.enough && <Line type="monotone" dataKey="cfbTrend" name="CFB (Canada)" stroke="#10B981" strokeWidth={2} dot={false} connectNulls />}
                                    {daysTrend.ufb.enough && <Line type="monotone" dataKey="ufbTrend" name="UFB (USA)" stroke="#4F46E5" strokeWidth={2} dot={false} connectNulls />}
                                </LineChart>
                            </ResponsiveContainer>
                        </div>
                        )}

                        {!trend && (
                        <div className="inv-chart">
                            <ResponsiveContainer width="100%" height={280}>
                                <LineChart data={chartData} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                                    <XAxis dataKey="key" tick={{ fontSize: 11 }} />
                                    <YAxis tick={{ fontSize: 11 }} tickFormatter={fmtMoneyShort} />
                                    <Tooltip formatter={(v) => fmtMoney(v)} labelStyle={{ fontWeight: 700 }} />
                                    <Legend />
                                    <Line type="monotone" dataKey="cfb" name="CFB (Canada)" stroke="#10B981" strokeWidth={2} dot={false} />
                                    <Line type="monotone" dataKey="ufb" name="UFB (USA)" stroke="#4F46E5" strokeWidth={2} dot={false} />
                                </LineChart>
                            </ResponsiveContainer>
                        </div>
                        )}
                    </section>

                    <section className="inv-card">
                        <div className="inv-card__head">
                            <h2>{bucket === 'weekly' ? 'Hebdomadaire' : 'Mensuel'}</h2>
                            <TrendToggle trend={trend} onChange={setTrend} />
                            <div className="inv-range-tabs">
                                {[['weekly', 'Semaine'], ['monthly', 'Mois']].map(([key, label]) => (
                                    <button
                                        key={key}
                                        className={`inv-tab ${bucket === key ? 'inv-tab--active' : ''}`}
                                        onClick={() => setBucket(key)}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        {trend && (
                            <p className="inv-trend-note">
                                {periodsTrend.enough
                                    ? `Tendance du payout, sans les valeurs extrêmes ni ${bucket === 'weekly' ? 'les semaines incomplètes' : 'les mois incomplets'}. Les montants réels s'affichent au survol ou au toucher.`
                                    : `Pas encore assez de ${bucket === 'weekly' ? 'semaines complètes' : 'mois complets'} pour une tendance (${periodsTrend.count}, il en faut au moins ${periodsTrend.needed}) : voici les payouts réels, périodes incomplètes comprises.`}
                            </p>
                        )}
                        {trend && periodsTrend.enough ? (
                        <div className="inv-chart">
                            <ResponsiveContainer width="100%" height={220}>
                                <LineChart data={periodsTrend.rows.slice(-26)} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                                    <XAxis dataKey="key" tick={{ fontSize: 11 }} />
                                    <YAxis tick={{ fontSize: 11 }} tickFormatter={fmtMoneyShort} domain={[0, 'auto']} />
                                    <Tooltip content={<TrendTooltip />} />
                                    <Line type="monotone" dataKey="payoutTrend" name="Payout" stroke="#10B981" strokeWidth={2} dot={false} connectNulls />
                                </LineChart>
                            </ResponsiveContainer>
                        </div>
                        ) : (
                        <div className="inv-chart">
                            <ResponsiveContainer width="100%" height={220}>
                                <BarChart data={(bucket === 'weekly' ? sales.weekly?.slice(-26) : sales.monthly) || []} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                                    <XAxis dataKey="key" tick={{ fontSize: 11 }} />
                                    <YAxis tick={{ fontSize: 11 }} tickFormatter={fmtMoneyShort} />
                                    <Tooltip formatter={(v) => fmtMoney(v)} />
                                    <Bar dataKey="payout" name="Payout" fill="#10B981" radius={[4, 4, 0, 0]} />
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                        )}
                    </section>
                </>
            )}

            {tab === 'inventory' && (
                <>
                    <section className="inv-kpis">
                        <Kpi
                            label="Lots actifs"
                            value={inv ? fmtInt(inv.totalLots) : '—'}
                        />
                        <Kpi
                            label="Pièces totales"
                            value={inv ? fmtInt(inv.totalParts) : '—'}
                        />
                        <Kpi
                            label="Valeur chez CFB et UFB"
                            value={inv ? fmtMoney(inv.totalValue) : '—'}
                            sub={inv?.bySource
                                ? `CFB ${fmtMoney(inv.bySource.CA?.value)} · UFB ${fmtMoney(inv.bySource.US?.value)}`
                                : null}
                        />
                        <Kpi
                            label="Lectures enregistrées"
                            value={invHistory ? fmtInt(invSeries.length) : '…'}
                            sub={invSeries[0] ? `Depuis ${invSeries[0].date}` : null}
                        />
                    </section>

                    {invHistoryLoading && <div className="inv-empty">Chargement de l'historique d'inventaire…</div>}
                    {invHistoryErr && <div className="inv-error">⚠ {invHistoryErr}</div>}

                    {!invHistoryLoading && !invHistoryErr && (<>
                    <section className="inv-card">
                        <div className="inv-card__head"><h2>Valeur du stock chez CFB et UFB</h2></div>
                        {invSeries.length === 0 ? (
                            <div className="inv-empty">Pas encore d'historique. Le stock est lu chez CFB et UFB chaque matin.</div>
                        ) : (
                            <div className="inv-chart">
                                <ResponsiveContainer width="100%" height={240}>
                                    <LineChart data={invSeries} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                                        <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                                        <YAxis tick={{ fontSize: 11 }} tickFormatter={fmtMoneyShort} />
                                        <Tooltip formatter={(v) => fmtMoney(v)} labelStyle={{ fontWeight: 700 }} />
                                        <Line type="monotone" dataKey="totalValue" stroke="#4F46E5" strokeWidth={2} dot={{ r: 3 }} />
                                    </LineChart>
                                </ResponsiveContainer>
                            </div>
                        )}
                    </section>

                    <section className="inv-card">
                        <div className="inv-card__head"><h2>Pièces en stock</h2></div>
                        {invSeries.length === 0 ? (
                            <div className="inv-empty">Pas encore d'historique.</div>
                        ) : (
                            <div className="inv-chart">
                                <ResponsiveContainer width="100%" height={220}>
                                    <LineChart data={invSeries} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                                        <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                                        <YAxis tick={{ fontSize: 11 }} tickFormatter={fmtInt} />
                                        <Tooltip formatter={(v) => fmtInt(v)} labelStyle={{ fontWeight: 700 }} />
                                        <Line type="monotone" dataKey="totalParts" stroke="#10B981" strokeWidth={2} dot={{ r: 3 }} />
                                    </LineChart>
                                </ResponsiveContainer>
                            </div>
                        )}
                    </section>

                    <section className="inv-card">
                        <div className="inv-card__head"><h2>Lots en stock</h2></div>
                        {invSeries.length === 0 ? (
                            <div className="inv-empty">Pas encore d'historique.</div>
                        ) : (
                            <div className="inv-chart">
                                <ResponsiveContainer width="100%" height={220}>
                                    <LineChart data={invSeries} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                                        <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                                        <YAxis tick={{ fontSize: 11 }} tickFormatter={fmtInt} />
                                        <Tooltip formatter={(v) => fmtInt(v)} labelStyle={{ fontWeight: 700 }} />
                                        <Line type="monotone" dataKey="totalLots" stroke="#F59E0B" strokeWidth={2} dot={{ r: 3 }} />
                                    </LineChart>
                                </ResponsiveContainer>
                            </div>
                        )}
                    </section>
                    {!isMljq && <BsxEstimate series={estimate} />}
                    </>)}
                </>
            )}

            {tab === 'invoice' && (
                <>
                    <InvoiceGenerator onGenerated={() => setInvoiceTick((n) => n + 1)} />
                    <InvoiceHistory reloadTick={invoiceTick} />
                </>
            )}
        </>
    );
}
