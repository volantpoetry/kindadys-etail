const admin = require('firebase-admin');
const { db } = require('../lib/plaza-admin');
const { computeOrderStatus } = require('../lib/order-status');

const AUTO_CLOSE_DAYS = 40;
const AUTO_CLOSE_MS = AUTO_CLOSE_DAYS * 24 * 60 * 60 * 1000;

function tsMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return 0;
}

function shortRef(order, orderId) {
  const ref = String(order.paymentRef || order.ref || orderId || '');
  return ref ? ref.slice(-8).toUpperCase() : '';
}

module.exports = async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
  }

  const secret = String(process.env.CRON_SECRET || '').trim();
  const auth = String(req.headers.authorization || '');
  const isVercelCron = String(req.headers['x-vercel-cron'] || '') === '1';
  if (secret && auth !== 'Bearer ' + secret && !isVercelCron) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  try {
    const adminDb = db();
    const snap = await adminDb.collection('mall-orders')
      .where('orderStatus', 'in', ['delivered', 'partially_fulfilled'])
      .limit(200)
      .get();

    const cutoff = Date.now() - AUTO_CLOSE_MS;
    let scanned = 0;
    let closedItems = 0;
    let updatedOrders = 0;

    for (const doc of snap.docs) {
      const order = doc.data() || {};
      const items = Array.isArray(order.items) ? order.items.map(it => ({ ...it })) : [];
      if (!items.length) continue;
      scanned++;

      const now = admin.firestore.Timestamp.now();
      const fallback = tsMillis(order.updatedAt) || tsMillis(order.purchasedAt);
      let changed = 0;
      let trace = Array.isArray(order.trace) ? order.trace.slice(-49) : [];

      items.forEach((item, index) => {
        if (String(item.itemStatus || '') !== 'delivered') return;
        const deliveredAt = tsMillis(item.deliveredAt) || fallback;
        if (!deliveredAt || deliveredAt > cutoff) return;
        items[index] = {
          ...item,
          itemStatus: 'received',
          buyerReceivedAt: now,
          autoReceived: true
        };
        trace.push({
          status: 'received',
          at: now,
          note: 'Automatically confirmed after ' + AUTO_CLOSE_DAYS + ' days',
          itemTitle: item.title || '',
          itemIndex: index
        });
        changed++;
      });

      if (!changed) continue;
      if (trace.length > 50) trace = trace.slice(-50);

      const orderStatus = computeOrderStatus(items);
      await doc.ref.update({
        items,
        orderStatus,
        trace,
        autoClosedAt: now,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      closedItems += changed;
      updatedOrders++;

      if (order.userId) {
        try {
          await adminDb.collection('notifications').add({
            userId: order.userId,
            type: 'order_closed',
            title: 'Order automatically closed',
            body: 'Order #' + shortRef(order, doc.id) + ' was automatically closed after ' + AUTO_CLOSE_DAYS + ' days without a receipt confirmation.',
            orderId: doc.id,
            ref: order.paymentRef || order.ref || '',
            read: false,
            createdAt: admin.firestore.FieldValue.serverTimestamp()
          });
        } catch (e) {
          console.warn('Auto-close notification failed:', e);
        }
      }
    }

    return res.status(200).json({ success: true, scanned, updatedOrders, closedItems });
  } catch (e) {
    console.error('plaza-auto-receive error', e);
    return res.status(500).json({ success: false, message: 'Could not auto-close orders' });
  }
};
