const { db, verifyToken, isAdminUser } = require('../lib/plaza-admin');

const ALLOWED_STATUSES = new Set(['processing', 'ready', 'shipped', 'completed', 'cancelled']);
const STATUS_LABELS = {
  processing: 'Processing',
  ready: 'Ready for pickup',
  shipped: 'Shipped',
  completed: 'Delivered',
  cancelled: 'Cancelled'
};

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed' });

  try {
    const admin = require('firebase-admin');
    const { idToken, orderId, status } = req.body || {};
    if (!idToken || !orderId || !status) return res.status(400).json({ success: false, message: 'Missing fields' });

    const next = String(status);
    if (!ALLOWED_STATUSES.has(next)) return res.status(400).json({ success: false, message: 'Invalid status' });

    let decoded;
    try {
      decoded = await verifyToken(idToken);
    } catch (_) {
      return res.status(401).json({ success: false, message: 'Authentication failed' });
    }

    const adminDb = db();
    const orderRef = adminDb.collection('mall-orders').doc(String(orderId));
    const snap = await orderRef.get();
    if (!snap.exists) return res.status(404).json({ success: false, message: 'Order not found' });

    const order = snap.data() || {};
    const isOwner = String(order.sellerId || '') === String(decoded.uid);
    const isAdmin = isOwner ? false : await isAdminUser(decoded.uid);
    if (!isOwner && !isAdmin) return res.status(403).json({ success: false, message: 'Forbidden' });

    const current = String(order.orderStatus || '');
    if (current === next) return res.status(200).json({ success: true, unchanged: true, orderStatus: next });

    const trace = Array.isArray(order.trace) ? order.trace.slice(-49) : [];
    trace.push({ status: next, at: admin.firestore.Timestamp.now(), note: 'Updated by seller' });

    await orderRef.update({
      orderStatus: next,
      trace,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    try {
      await adminDb.collection('notifications').add({
        userId: order.userId || '_',
        type: 'order_status',
        title: 'Order update: ' + (STATUS_LABELS[next] || next),
        body: 'Your order #' + String(order.ref || orderId).slice(0, 18) + ' from ' + (order.sellerName || 'the store') + ' is now ' + (STATUS_LABELS[next] || next) + '.',
        orderId: String(orderId),
        ref: order.paymentRef || order.ref || '',
        read: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    } catch (e) {
      console.warn('Buyer notification failed:', e);
    }

    try {
      let to = '';
      if (order.userId) {
        try {
          const user = await admin.auth().getUser(order.userId);
          to = user.email || '';
        } catch (_) { /* ignore */ }
      }
      if (!to) to = String((order.shipping && order.shipping.email) || order.userEmail || '');
      if (to) {
        const { sendOrderStatusEmail } = require('../lib/kindady-email');
        const result = await sendOrderStatusEmail({
          to,
          name: (order.shipping && (order.shipping.fullname || order.shipping.name)) || '',
          reference: order.paymentRef || order.ref || orderId,
          status: next,
          orderId: String(orderId),
          sellerName: order.sellerName,
          items: order.items || [],
          total: order.amount
        });
        await orderRef.set({
          lastStatusEmailAt: admin.firestore.FieldValue.serverTimestamp(),
          lastStatusEmailStatus: next,
          lastStatusEmailResult: JSON.parse(JSON.stringify(result))
        }, { merge: true });
      }
    } catch (e) {
      console.warn('Status email failed:', e);
    }

    return res.status(200).json({ success: true, orderStatus: next });
  } catch (e) {
    console.error('plaza-update-order-status error', e);
    return res.status(500).json({ success: false, message: 'Could not update order' });
  }
};
