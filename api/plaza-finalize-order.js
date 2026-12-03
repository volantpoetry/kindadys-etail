// ============================================================
// FILE: api/plaza-finalize-order.js
// ============================================================
// Volant Plaza - server-side order finalisation.
//
// The client creates a mall-checkouts/{reference} document before
// opening Paystack. After a successful charge this endpoint:
//   1. verifies the Firebase ID token
//   2. verifies the Paystack transaction against the secret key
//   3. rebuilds every line item from the ACTUAL Firestore product
//      docs (price, delivery fee, fulfillment availability) so the
//      charged amount must equal the real catalogue total
//   4. atomically checks + decrements stock and writes per-seller
//      mall-orders docs (idempotent via the reference)
//
// The webhook (plaza-webhook.js) calls finaliseOrder() with the same
// core so an order is completed even if the buyer closes the tab
// mid-payment.
// ============================================================

const { db, verifyToken } = require('../lib/plaza-admin');
const { sendOrderEmails } = require('../lib/kindady-email');

function firebaseNow(admin) {
    return admin.firestore.FieldValue.serverTimestamp();
}
function firebaseIncrement(admin, n) {
    return admin.firestore.FieldValue.increment(n);
}

// Marks an expected business rejection (stock/product) so the client does not
// retry it, while genuine server/Firestore errors stay retryable (500).
function businessError(message) {
    const err = new Error(message);
    err.business = true;
    return err;
}

function cleanPhone(p) {
    return String(p || '').replace(/\s+/g, '');
}

async function verifyPaystack(reference, email, expectedAmountPaise) {
    const PLAZA_PAYSTACK_SECRET_KEY = (process.env.PLAZA_PAYSTACK_SECRET_KEY || process.env.MALL_PAYSTACK_SECRET_KEY || process.env.PAYSTACK_SECRET_KEY || process.env.PAYSTACK_PRIVATE_KEY);
    if (!PLAZA_PAYSTACK_SECRET_KEY) {
        return { ok: false, message: 'Payment service is not configured for Volant Plaza.' };
    }
    let res;
    try {
        res = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
            headers: { 'Authorization': `Bearer ${PLAZA_PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' }
        });
    } catch (e) {
        return { ok: false, message: 'Could not reach Paystack to verify payment.' };
    }
    const body = await res.json().catch(() => ({}));
    const txn = body.data;
    if (!res.ok) {
        console.error('Paystack verify non-ok:', res.status, body && body.message);
        return { ok: false, message: 'Paystack verification failed: ' + (body && body.message ? body.message : ('HTTP ' + res.status)) };
    }
    if (!body.status || !txn || txn.status !== 'success') {
        console.error('Paystack verify not successful:', body && body.message, txn && txn.status);
        return { ok: false, message: 'Paystack: ' + ((txn && txn.status) ? ('transaction ' + txn.status) : (body && body.message) || 'verification unsuccessful') };
    }
    if (Number(txn.amount) !== Number(expectedAmountPaise)) {
        console.error('Paystack amount mismatch', { paystack: txn.amount, expected: expectedAmountPaise, reference });
        return { ok: false, message: 'Amount mismatch (Paystack ' + txn.amount + ' vs expected ' + expectedAmountPaise + '). Ref: ' + reference };
    }
    if (txn.customer && txn.customer.email && email && txn.customer.email.toLowerCase() !== String(email).toLowerCase()) {
        return { ok: false, message: 'Email mismatch on payment verification.' };
    }
    return { ok: true, txn };
}

// Core finalise routine shared by the HTTP endpoint and the webhook.
// checkout: { items:[{id,qty,fulfillment}], shipping, email }
async function finaliseOrder(adminDb, { reference, checkout, expectedUid = '' }) {
    if (!reference || !checkout || !Array.isArray(checkout.items) || checkout.items.length === 0) {
        return { ok: false, statusCode: 400, message: 'Checkout items are required.' };
    }
    if (expectedUid && checkout.uid && String(checkout.uid) !== String(expectedUid)) {
        return { ok: false, statusCode: 403, message: 'Checkout does not belong to this account.' };
    }

    // ---- idempotency: already finalised? ----
    const existingSnap = await adminDb.collection('mall-orders')
        .where('paymentRef', '==', reference).limit(10).get();
    if (!existingSnap.empty) {
        return {
            ok: true,
            statusCode: 200,
            alreadyFinalized: true,
            orderIds: existingSnap.docs.map(d => d.id),
            message: 'Order was already recorded.'
        };
    }

    const requested = checkout.items.map(it => ({
        id: String(it.id || ''),
        qty: Math.max(1, Math.min(Number(it.qty) || 0, 50)),
        fulfillment: it.fulfillment === 'delivery' ? 'delivery' : 'pickup'
    })).filter(it => it.id && it.qty > 0);

    if (requested.length === 0) return { ok: false, statusCode: 400, message: 'No valid items in checkout.' };

    const prodRefs = requested.map(it => adminDb.collection('mall-products').doc(it.id));
    const prodSnap = await adminDb.getAll(...prodRefs);

    const resolved = [];
    const sellerIds = new Set();
    for (let i = 0; i < requested.length; i++) {
        const req = requested[i];
        const snap = prodSnap[i];
        if (!snap || !snap.exists) return { ok: false, statusCode: 400, message: 'A product in your cart no longer exists.' };
        const p = snap.data();
        if (!['active', 'stockout', 'approved'].includes(p.status)) return { ok: false, statusCode: 400, message: 'A product in your cart is no longer for sale.' };
        sellerIds.add(p.ownerId);

        const deliveryAllowed = !!p.delivery;
        const pickupAllowed = !!p.pickup;
        let fulfillment = req.fulfillment;
        if (fulfillment === 'delivery' && !deliveryAllowed) {
            if (pickupAllowed) fulfillment = 'pickup';
            else return { ok: false, statusCode: 400, message: 'A product in your cart does not offer delivery.' };
        }
        if (fulfillment === 'pickup' && !pickupAllowed) return { ok: false, statusCode: 400, message: 'A product in your cart does not offer pickup.' };

        resolved.push({
            productId: snap.id,
            title: String(p.title || 'Product'),
            price: Number(p.price) || 0,
            currency: p.currency || 'GHS',
            qty: req.qty,
            image: (p.images && p.images[0]) || '',
            fulfillment: fulfillment,
            deliveryFee: fulfillment === 'delivery' ? (Number(p.deliveryFee) || 0) : 0,
            pickupLocation: (p.pickupLocation || '').trim(),
            ownerId: p.ownerId,
            sellerSub: p.subaccountCode || '',
            preorder: !!p.preorder,
            preorderEta: (p.preorderEta || '').trim()
        });
    }

    // ---- sellers must have payout subaccounts ----
    const sellerDocSnaps = await adminDb.getAll(
        ...[...sellerIds].map(id => adminDb.collection('mall-sellers').doc(id))
    );
    const sellerMeta = {};
    let missingPayout = false;
    [...sellerIds].forEach((id, i) => {
        const s = sellerDocSnaps[i].data ? sellerDocSnaps[i].data() : null;
        if (!s || !s.subaccountCode) { missingPayout = true; return; }
        sellerMeta[id] = { storeName: s.storeName || 'Store', subaccount: s.subaccountCode };
    });
    if (missingPayout) {
        return { ok: false, statusCode: 409, message: 'A seller has not set up payouts. Please contact support.' };
    }

    // ---- compute true totals from catalogue ----
    const sellerItems = {};
    for (const it of resolved) {
        if (!sellerItems[it.ownerId]) sellerItems[it.ownerId] = [];
        sellerItems[it.ownerId].push(it);
    }
    let expectedPaise = 0;
    const perSeller = {};
    for (const sId of Object.keys(sellerItems)) {
        const items = sellerItems[sId];
        let total = 0;
        for (const it of items) total += (it.price * it.qty) + it.deliveryFee;
        perSeller[sId] = { items, amount: total };
        expectedPaise += Math.round(total * 100);
    }

    // ---- verify with Paystack (expected = catalogue total) ----
    const checkoutEmail = String(checkout.email || '');
    const verify = await verifyPaystack(reference, checkoutEmail, expectedPaise);
    if (!verify.ok) {
        return { ok: false, statusCode: 400, message: verify.message };
    }

    const shipping = checkout.shipping && Object.keys(checkout.shipping).length ? checkout.shipping : null;
    const userId = String(expectedUid || checkout.uid || '');
    if (!userId) return { ok: false, statusCode: 400, message: 'Checkout user is missing.' };

    // ---- atomic finalise: stock check + decrement + orders + notifications ----
    const admin = require('firebase-admin');
    const run = async (transaction) => {
        // Re-check idempotency inside the transaction so a client callback and
        // the Paystack webhook racing each other cannot create duplicate orders.
        const dupSnap = await transaction.get(
            adminDb.collection('mall-orders').where('paymentRef', '==', reference).limit(10)
        );
        if (!dupSnap.empty) {
            return { alreadyFinalized: true, orderIds: dupSnap.docs.map(d => d.id) };
        }

        const tProdSnap = await transaction.getAll(...prodRefs);
        const stockDeltas = [];
        for (let i = 0; i < requested.length; i++) {
            const snap = tProdSnap[i];
            if (!snap.exists) throw businessError('A product in your cart no longer exists.');
            const p = snap.data();
            if (resolved[i].preorder) continue;
            if (Number(p.stock || 0) < requested[i].qty) {
                throw businessError('Not enough stock for "' + (p.title || 'item') + '".');
            }
            stockDeltas.push({ doc: snap.ref, qty: requested[i].qty });
        }

        const orderIds = [];
        for (const sId of Object.keys(perSeller)) {
            const meta = sellerMeta[sId];
            const orderRef = adminDb.collection('mall-orders').doc();
            const lineItems = perSeller[sId].items.map(it => ({
                lineId: it.productId + '::' + it.fulfillment,
                productId: it.productId,
                title: it.title,
                price: it.price,
                currency: it.currency,
                qty: it.qty,
                image: it.image,
                fulfillment: it.fulfillment,
                deliveryFee: it.deliveryFee,
                pickupLocation: it.pickupLocation || '',
                preorder: !!it.preorder,
                preorderEta: it.preorderEta || '',
                itemStatus: it.preorder ? 'preordered' : 'processing'
            }));
            transaction.set(orderRef, {
                userId: userId,
                sellerId: sId,
                sellerName: meta.storeName,
                items: lineItems,
                shipping: shipping,
                platform: 'plaza',
                ref: reference + '_' + sId.slice(0, 6),
                paymentRef: reference,
                amount: perSeller[sId].amount,
                userPhone: (shipping && cleanPhone(shipping.phone)) || checkout.phone || checkout.email || '',
                paymentStatus: 'paid',
                orderStatus: lineItems.every(it => it.preorder) ? 'awaiting_preorder' : 'processing',
                // Firestore rejects serverTimestamp() inside arrays, so use a
                // concrete timestamp for the trace entry.
                trace: [{ status: 'paid', at: admin.firestore.Timestamp.now(), note: 'Payment received and order placed.' }],
                purchasedAt: firebaseNow(admin)
            });
            orderIds.push(orderRef.id);

            transaction.set(adminDb.collection('notifications').doc(), {
                userId: sId,
                type: 'new_order',
                title: 'New order received 🎉',
                body: 'Someone bought ' + lineItems.length + ' item(s) from ' + meta.storeName + '. Check your orders tab.',
                orderId: orderRef.id,
                ref: reference,
                read: false,
                createdAt: firebaseNow(admin)
            });
        }

        for (const d of stockDeltas) {
            transaction.update(d.doc, {
                stock: firebaseIncrement(admin, -d.qty),
                saleCount: firebaseIncrement(admin, d.qty)
            });
        }

        transaction.set(
            adminDb.collection('mall-checkouts').doc(reference),
            { status: 'finalized', finalizedAt: firebaseNow(admin), orderIds, amount: expectedPaise / 100, emailStatus: 'pending' },
            { merge: true }
        );

        return { orderIds };
    };

    let orderIds;
    try {
        const runResult = await adminDb.runTransaction(run);
        if (runResult && runResult.alreadyFinalized) {
            return {
                ok: true,
                statusCode: 200,
                alreadyFinalized: true,
                orderIds: runResult.orderIds || [],
                message: 'Order was already recorded.'
            };
        }
        orderIds = runResult.orderIds;
    } catch (e) {
        console.error('Finalise transaction error:', e);
        return {
            ok: false,
            statusCode: (e && e.business) ? 409 : 500,
            message: e.message || 'Could not complete your order. Your payment is safe - contact support with reference ' + reference
        };
    }

        const emailPayload = { reference, customerEmail: checkoutEmail, customerName: (shipping && (shipping.fullname||shipping.name)) || '', shipping, orders: Object.keys(perSeller).map(sId=>({ amount: perSeller[sId].amount, items: perSeller[sId].items })) };
    try {
        const checkoutRef = adminDb.collection('mall-checkouts').doc(reference);
        const cSnap = await checkoutRef.get();
        const cData = cSnap.exists ? cSnap.data()||{} : {};
        if(!cData.emailSentAt){
            const emailRes = await sendOrderEmails(emailPayload);
            await checkoutRef.set({ emailSentAt: firebaseNow(require('firebase-admin')), emailStatus: 'sent', emailResult: JSON.parse(JSON.stringify(emailRes)) }, { merge:true });
        }
    } catch(e){ console.error('Order email error:', e); try{ await adminDb.collection('mall-checkouts').doc(reference).set({ emailStatus:'failed', emailError:String(e.message||e).slice(0,500) }, {merge:true}); }catch(_){} }
    return { ok: true, statusCode: 200, orderIds, reference, amount: expectedPaise / 100, message: 'Order confirmed.' };
}

// ===== HTTP handler =====
module.exports = async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, message: 'Method not allowed. Use POST.' });
    }

    // Always respond with JSON so the browser callback never hangs on a
    // killed/crashed invocation (that surfaces as "Failed to fetch").
    try {
        const { reference, idToken, tempRef } = req.body || {};
        if (!reference) return res.status(400).json({ success: false, message: 'Reference is required.' });

        let decoded;
        try {
            decoded = await verifyToken(idToken);
        } catch (e) {
            console.error('plaza-finalize-order auth error:', e && e.message ? e.message : e);
            return res.status(401).json({ success: false, message: 'Authentication failed. Please sign in again and retry.', detail: String(e && e.message || e).slice(0,120) });
        }

        const adminDb = db();
        const checkoutRef = adminDb.collection('mall-checkouts').doc(reference);
        let checkoutDoc = await checkoutRef.get();
        let stored = checkoutDoc.exists ? (checkoutDoc.data() || {}) : {};

        // The browser writes a status-only doc at the Paystack reference, so a
        // doc may exist without the item list. Merge the temp checkout whenever
        // the doc is missing, has no owner, or has no items.
        const hasItems = Array.isArray(stored.items) && stored.items.length > 0;
        const hasOwner = !!stored.userId;
        if ((!checkoutDoc.exists || !hasItems || !hasOwner) && tempRef) {
            const tempId = String(tempRef);
            const tempDoc = await adminDb.collection('mall-checkouts').doc(tempId).get();
            if (tempDoc.exists) {
                const tempData = tempDoc.data() || {};
                if (String(tempData.userId || '') !== String(decoded.uid)) {
                    return res.status(403).json({ success: false, message: 'Checkout does not belong to this account.' });
                }
                // Stored fields win so an existing item list/status is preserved,
                // while any missing owner/items are filled from the temp doc.
                const merged = Object.assign({}, tempData, stored, {
                    tempRef: tempId,
                    paystackReference: reference,
                    updatedAt: new Date()
                });
                await checkoutRef.set(merged, { merge: true });
                checkoutDoc = await checkoutRef.get();
                stored = checkoutDoc.data() || {};
            }
        }
        if (!checkoutDoc.exists) {
            return res.status(400).json({ success: false, message: 'Checkout session not found for this reference.' });
        }
        if (String(stored.userId || '') !== String(decoded.uid)) {
            return res.status(403).json({ success: false, message: 'Checkout does not belong to this account.' });
        }

        const result = await finaliseOrder(adminDb, {
            reference,
            expectedUid: decoded.uid,
            checkout: {
                items: Array.isArray(stored.items) ? stored.items : [],
                shipping: stored.shipping || null,
                email: stored.email || '',
                phone: stored.phone || '',
                uid: stored.userId || decoded.uid
            }
        });

        return res.status(result.statusCode || 500).json({
            success: result.ok,
            alreadyFinalized: result.alreadyFinalized || false,
            orderIds: result.orderIds || [],
            reference: result.reference || reference,
            amount: result.amount || null,
            message: result.message || ''
        });
    } catch (err) {
        console.error('plaza-finalize-order handler error:', err);
        return res.status(500).json({
            success: false,
            message: 'Order could not be confirmed right now. Your payment is safe - the webhook will finalise it.'
        });
    }
};

module.exports.finaliseOrder = finaliseOrder;
module.exports.firebaseNow = firebaseNow;
module.exports.firebaseIncrement = firebaseIncrement;