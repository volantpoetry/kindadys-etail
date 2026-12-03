const admin = require('firebase-admin');
const { db } = require('../lib/plaza-admin');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed' });

  const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body); } catch (_) { return {}; } })() : (req.body || {});
  const productId = String(body.productId || '').trim();
  if (!productId || productId.length > 120) {
    return res.status(400).json({ success: false, message: 'Missing product' });
  }

  try {
    const productRef = db().collection('mall-products').doc(productId);
    const snap = await productRef.get();
    if (!snap.exists) return res.status(200).json({ success: true, ignored: true });

    await productRef.update({
      views: admin.firestore.FieldValue.increment(1),
      lastViewedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    return res.status(200).json({ success: true });
  } catch (e) {
    console.error('plaza-track-view error', e);
    return res.status(500).json({ success: false, message: 'Could not record view' });
  }
};
