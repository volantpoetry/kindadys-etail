// ============================================================
// FILE: api/plaza-webhook.js
// ============================================================
// Vercel Serverless Function - Paystack webhook for Volant Plaza.
// Verifies the signature against the EXACT raw request body, so a
// re-serialised JSON object can never break HMAC verification.
//
// On charge.success it replays order finalisation (same core as
// /api/plaza-finalize-order) so an order is recorded + stock is
// decremented even if the buyer closed the tab before the callback.
// The temp checkout reference is carried in Paystack metadata, so
// a webhook can still find the item list when the browser never
// wrote the Paystack-reference document.
// Idempotent: already-finalised references are skipped.
// ============================================================

const crypto = require('crypto');
const { db } = require('../lib/plaza-admin');
const { finaliseOrder } = require('./plaza-finalize-order');

function getHeader(request, name) {
    if (!request) return '';
    if (request.headers && typeof request.headers.get === 'function') {
        return request.headers.get(name) || '';
    }
    const raw = request.headers || {};
    return raw[name] || raw[name.toLowerCase()] || '';
}

async function readRawBody(request) {
    if (request && typeof request.text === 'function') {
        return await request.text();
    }
    if (request && typeof request.body === 'string') return request.body;
    if (request && Buffer.isBuffer(request.body)) return request.body.toString('utf8');
    // Node IncomingMessage fallback (only used if the runtime calls the
    // Node-style signature instead of the Web-standard one).
    const chunks = [];
    for await (const chunk of request) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString('utf8');
}

function pickTempRef(txn) {
    let meta = txn && txn.metadata;
    if (typeof meta === 'string') {
        try { meta = JSON.parse(meta); } catch (_) { meta = null; }
    }
    if (!meta || typeof meta !== 'object') return '';
    const direct = meta.temp_ref || meta.tempRef || meta.checkout_ref || meta.checkoutRef;
    if (direct) return String(direct);
    if (Array.isArray(meta.custom_fields)) {
        const field = meta.custom_fields.find(f => f && (f.variable_name === 'temp_ref' || f.variable_name === 'tempRef'));
        if (field && field.value) return String(field.value);
    }
    return '';
}

async function findTempRefFromFirestore(adminDb, reference) {
    try {
        const snap = await adminDb.collection('mall-checkouts')
            .where('paystackReference', '==', reference)
            .limit(1)
            .get();
        if (!snap.empty) {
            const data = snap.docs[0].data() || {};
            return String(data.tempRef || '');
        }
    } catch (e) {
        console.warn('Plaza webhook: tempRef lookup failed:', e && e.message ? e.message : e);
    }
    return '';
}

async function handler(request) {
    if (!request || request.method !== 'POST') {
        return Response.json({ error: 'Method not allowed' }, { status: 405 });
    }

    try {
        const signature = getHeader(request, 'x-paystack-signature');
        const plazaSecret = (process.env.PLAZA_PAYSTACK_SECRET_KEY || process.env.MALL_PAYSTACK_SECRET_KEY || process.env.PAYSTACK_SECRET_KEY || process.env.PAYSTACK_PRIVATE_KEY);

        if (!signature || !plazaSecret) {
            return Response.json({ error: 'Unauthorized' }, { status: 401 });
        }

        // Read the unparsed body before touching anything else. This is the
        // exact byte sequence Paystack signed.
        const rawBody = await readRawBody(request);
        const hash = crypto
            .createHmac('sha512', plazaSecret)
            .update(rawBody)
            .digest('hex');

        const hashBuffer = Buffer.from(hash);
        const sigBuffer = Buffer.from(signature);
        if (hashBuffer.length !== sigBuffer.length || !crypto.timingSafeEqual(hashBuffer, sigBuffer)) {
            console.warn('Plaza webhook: invalid signature');
            return Response.json({ error: 'Invalid signature' }, { status: 401 });
        }

        const event = JSON.parse(rawBody || '{}');
        console.log('Plaza webhook: ' + event.event);

        if (event.event === 'charge.success') {
            const txn = event.data || {};
            const reference = txn && txn.reference;

            if (reference) {
                const adminDb = db();
                let tempRef = pickTempRef(txn);
                if (!tempRef) tempRef = await findTempRefFromFirestore(adminDb, reference);

                const checkoutRef = adminDb.collection('mall-checkouts').doc(reference);
                let checkoutSnap = await checkoutRef.get();
                let checkout = checkoutSnap.exists ? (checkoutSnap.data() || {}) : {};
                const hasItems = Array.isArray(checkout.items) && checkout.items.length > 0;

                // Browser may have only written a status-only doc (or none at all)
                // at the Paystack reference. Hydrate it from the temp checkout.
                if ((!checkoutSnap.exists || !hasItems) && tempRef) {
                    const tempSnap = await adminDb.collection('mall-checkouts').doc(String(tempRef)).get();
                    if (tempSnap.exists) {
                        const tempData = tempSnap.data() || {};
                        const merged = Object.assign({}, tempData, checkout, {
                            tempRef: String(tempRef),
                            paystackReference: reference,
                            updatedAt: new Date()
                        });
                        await checkoutRef.set(merged, { merge: true });
                        checkoutSnap = await checkoutRef.get();
                        checkout = checkoutSnap.data() || {};
                    }
                }

                if (checkoutSnap.exists) {
                    const result = await finaliseOrder(adminDb, {
                        reference,
                        expectedUid: checkout.userId || '',
                        checkout: {
                            items: Array.isArray(checkout.items) ? checkout.items : [],
                            shipping: checkout.shipping || null,
                            email: checkout.email || '',
                            phone: checkout.phone || '',
                            uid: checkout.userId || ''
                        }
                    });
                    console.log('Webhook finalise: ' + JSON.stringify({
                        ok: result.ok,
                        already: result.alreadyFinalized,
                        orderIds: (result.orderIds || []).length,
                        message: result.message || ''
                    }));
                    if (!result.ok && !result.alreadyFinalized) {
                        await adminDb.collection('mall-checkouts').doc(reference).set({
                            status: 'webhook_error',
                            webhookError: String(result.message || 'unknown').slice(0, 500),
                            updatedAt: new Date()
                        }, { merge: true });
                    }
                } else {
                    console.error('Plaza webhook: missing checkout session for ' + reference);
                    await adminDb.collection('mall-checkout-alerts').doc(reference).set({
                        reference,
                        tempRef: tempRef || '',
                        type: 'missing_checkout',
                        createdAt: new Date()
                    }, { merge: true });
                }
            }
        }

        return Response.json({ status: 'success' });
    } catch (error) {
        console.error('Plaza webhook error:', error);
        return Response.json({ status: 'error' });
    }
}

// Web-standard signature: Vercel passes a standard Request and we can read
// the exact raw bytes via request.text(). Export both shapes so the runtime
// picks whichever it supports.
module.exports = { fetch: handler, POST: handler };
