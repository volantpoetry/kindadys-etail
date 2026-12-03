// ============================================================
// FILE: api/plaza-webhook.js
// ============================================================
// Vercel Serverless Function - Paystack webhook for Volant Plaza.
// Verifies signatures with the Volant Plaza Paystack secret key,
// so events from the Plaza business never collide with Volant
// Reads or Volant Lyrics.
//
// On charge.success it replays order finalisation (same core as
// /api/plaza-finalize-order) so an order is recorded + stock is
// decremented even if the buyer closed the tab before the callback.
// Idempotent: already-finalised references are skipped.
// ============================================================

const crypto = require('crypto');
const { db } = require('../lib/plaza-admin');
const { finaliseOrder } = require('./plaza-finalize-order');

module.exports = async (req, res) => {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
        const signature = req.headers['x-paystack-signature'];
        const plazaSecret = (process.env.PLAZA_PAYSTACK_SECRET_KEY || process.env.MALL_PAYSTACK_SECRET_KEY || process.env.PAYSTACK_SECRET_KEY || process.env.PAYSTACK_PRIVATE_KEY);

        if (!signature || !plazaSecret) {
            return res.status(401).json({ error: 'Unauthorized' });
        }

        const rawBody = typeof req.body === 'string'
            ? req.body
            : Buffer.isBuffer(req.body)
                ? req.body.toString('utf8')
                : JSON.stringify(req.body);
        const hash = crypto
            .createHmac('sha512', plazaSecret)
            .update(rawBody)
            .digest('hex');

        if (hash !== signature) {
            return res.status(401).json({ error: 'Invalid signature' });
        }

        const event = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
        console.log('Plaza webhook: ' + event.event);

        if (event.event === 'charge.success') {
            const txn = event.data;
            const reference = txn && txn.reference;

            if (reference) {
                const adminDb = db();

                // Load the checkout session created client-side before payment.
                const checkoutSnap = await adminDb.collection('mall-checkouts').doc(reference).get();
                if (checkoutSnap.exists) {
                    const c = checkoutSnap.data() || {};
                    const result = await finaliseOrder(adminDb, {
                        reference,
                        expectedUid: c.userId || '',
                        checkout: {
                            items: Array.isArray(c.items) ? c.items : [],
                            shipping: c.shipping || null,
                            email: c.email || '',
                            phone: c.phone || '',
                            uid: c.userId || ''
                        }
                    });
                    console.log('Webhook finalise: ' + JSON.stringify({ ok: result.ok, already: result.alreadyFinalized, orderIds: (result.orderIds || []).length, message: result.message || '' }));
                    if (!result.ok && !result.alreadyFinalized) {
                        await adminDb.collection('mall-checkouts').doc(reference).set({ status: 'webhook_error', webhookError: String(result.message || 'unknown').slice(0, 500), updatedAt: new Date() }, { merge: true });
                    }
                } else {
                    console.error('Plaza webhook: missing checkout session for ' + reference);
                    await adminDb.collection('mall-checkout-alerts').doc(reference).set({ reference, type: 'missing_checkout', createdAt: new Date() }, { merge: true });
                }
            }
        }

        return res.status(200).json({ status: 'success' });
    } catch (error) {
        console.error('Plaza webhook error:', error);
        return res.status(200).json({ status: 'error' });
    }
};