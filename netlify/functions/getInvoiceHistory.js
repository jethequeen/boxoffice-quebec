import { readInvoiceHistory } from '../lib/blobs.js';
import { hasMljqAccess, privateResponse } from '../lib/mljqAuth.js';
import { jsonResponse } from '../lib/http.js';

// Invoices carry tax IDs / client info, so the ledger is gated by INGEST_TOKEN
// (unlike the open sales dashboard).
const auth = (event) => {
    const expected = process.env.INGEST_TOKEN;
    if (!expected) return true;
    const got = event.headers?.authorization || event.headers?.Authorization || '';
    return got === `Bearer ${expected}`;
};

const isMljqInvoice = (r) => r?.issuer === 'mljq' || /^mljq/i.test(r?.number || '');

export const handler = async (event) => {
    if (!auth(event)) return jsonResponse(401, { error: 'unauthorized' });
    try {
        // MLJQ's invoices need its password on top of the ingest token.
        const all = await readInvoiceHistory();
        const history = hasMljqAccess(event) ? all : all.filter((r) => !isMljqInvoice(r));
        // Newest first.
        history.sort((a, b) => String(b.generatedAt || '').localeCompare(String(a.generatedAt || '')));
        return privateResponse(jsonResponse(200, { history, mljqHidden: history.length < all.length }));
    } catch (e) {
        console.error('[getInvoiceHistory]', e);
        return jsonResponse(500, { error: e.message });
    }
};
