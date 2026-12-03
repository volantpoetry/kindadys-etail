const { db, verifyToken, isAdminUser } = require('../lib/plaza-admin');
const { computeOrderStatus } = require('../lib/order-status');

const ITEM_STATUSES = ['processing', 'preordered', 'sourcing', 'in_transit', 'arrived', 'ready', 'shipped', 'delivered', 'received', 'cancelled'];
const ITEM_STATUS_SET = new Set(ITEM_STATUSES);
const PREORDER_ONLY = new Set(['preordered', 'sourcing', 'in_transit', 'arrived']);

const ITEM_STATUS_LABELS = {
  processing: 'Processing',
  preordered: 'Preordered',
  sourcing: 'Sourcing',
  in_transit: 'In transit',
  arrived: 'Arrived',
  ready: 'Ready',
  shipped: 'Shipped',
  delivered: 'Delivered',
  received: 'Received',
  cancelled: 'Cancelled'
};

function defaultItemStatus(preorder, orderStatus) {
  const status = String(orderStatus || '');
  if (status === 'completed') return 'received';
  if (status === 'delivered') return 'delivered';
  if (status === 'cancelled') return 'cancelled';
  if (status === 'shipped' || status === 'partially_fulfilled') return 'shipped';
  if (status === 'ready') return 'ready';
  return preorder ? 'preordered' : 'processing';
}

async function hydrateItems(adminDb, rawItems, orderStatus) {
  const items = (Array.isArray(rawItems) ? rawItems : []).map(it => ({ ...it }));
  const needFlags = items.filter(it => typeof it.preorder !== 'boolean');
  const needStatus = items.filter(it => !it.itemStatus);
  if (!needFlags.length && !needStatus.length) return items;

  const ids = [...new Set(needFlags.map(it => it.productId).filter(Boolean))];
  const productMap = {};
  if (ids.length) {
    const snaps = await adminDb.getAll(...ids.map(id => adminDb.collection('mall-products').doc(id)));
    snaps.forEach(snap => { if (snap.exists) productMap[snap.id] = snap.data() || {}; });
  }

  return items.map(it => {
    const product = productMap[it.productId] || {};
    const preorder = typeof it.preorder === 'boolean' ? it.preorder : !!product.preorder;
    return {
      ...it,
      preorder,
      preorderEta: it.preorderEta || product.preorderEta || '',
      itemStatus: it.itemStatus || defaultItemStatus(preorder, orderStatus)
    };
  });
}

function shortRef(order, orderId) {
  return String(order.ref || order.paymentRef || orderId || '').slice(0, 18);
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed' });

  try {
    const admin = require('firebase-admin');
    const body = req.body || {};
    const { idToken, orderId, lineId } = body;
    const hasStatus = Object.prototype.hasOwnProperty.call(body, 'status') && body.status != null && String(body.status) !== '';
    const hasEta = Object.prototype.hasOwnProperty.call(body, 'preorderEta');

    if (!idToken || !orderId) return res.status(400).json({ success: false, message: 'Missing fields' });
    if (!hasStatus && !hasEta) return res.status(400).json({ success: false, message: 'Nothing to update' });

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
    const isBuyer = String(order.userId || '') === String(decoded.uid);
    const isAdmin = isOwner ? false : await isAdminUser(decoded.uid);
    if (!isOwner && !isAdmin && !isBuyer) return res.status(403).json({ success: false, message: 'Forbidden' });
    const buyerOnly = isBuyer && !isOwner && !isAdmin;
    const now = admin.firestore.Timestamp.now();

    const items = await hydrateItems(adminDb, order.items, order.orderStatus);
    if (!items.length) return res.status(400).json({ success: false, message: 'Order has no items' });

    const rawIndex = body.itemIndex;
    const requestedIndex = (rawIndex === null || rawIndex === undefined || rawIndex === '') ? NaN : Number(rawIndex);
    const hasIndex = Number.isInteger(requestedIndex) && requestedIndex >= 0 && requestedIndex < items.length;
    let index = hasIndex ? requestedIndex : -1;
    if (index < 0 && lineId) {
      index = items.findIndex(it =>
        String(it.lineId || '') === String(lineId) ||
        (String(it.productId || '') + '::' + String(it.fulfillment || '')) === String(lineId)
      );
    }

    const isBulk = index < 0;
    if (isBulk && (lineId || body.itemIndex != null)) {
      return res.status(400).json({ success: false, message: 'Item not found' });
    }
    if (isBulk && hasEta) {
      return res.status(400).json({ success: false, message: 'Choose an item to set a preorder date' });
    }

    const beforeStatuses = items.map(it => String(it.itemStatus || (it.preorder ? 'preordered' : 'processing')));
    const applied = [];
    let requestedStatus = hasStatus ? String(body.status) : '';
    if (requestedStatus === 'completed') requestedStatus = 'delivered';
    if (requestedStatus === 'awaiting_preorder') requestedStatus = 'preordered';
    if (requestedStatus === 'partially_fulfilled') requestedStatus = 'shipped';

    if (buyerOnly) {
      if (!hasStatus || requestedStatus !== 'received') {
        return res.status(403).json({ success: false, message: 'Only receipt confirmation is allowed' });
      }
      if (hasEta) {
        return res.status(403).json({ success: false, message: 'Only receipt confirmation is allowed' });
      }
      const targets = isBulk
        ? items.map((it, i) => (it.itemStatus === 'delivered' ? i : -1)).filter(i => i >= 0)
        : [index];
      if (!isBulk && items[index].itemStatus !== 'delivered') {
        return res.status(400).json({ success: false, message: 'This item has not been marked delivered yet' });
      }
      for (const i of targets) {
        if (items[i].itemStatus !== 'delivered') continue;
        items[i] = { ...items[i], itemStatus: 'received', buyerReceivedAt: now, autoReceived: false };
        applied.push({ index: i, status: 'received', byBuyer: true });
      }
      if (!applied.length) {
        return res.status(200).json({
          success: true,
          unchanged: true,
          orderStatus: computeOrderStatus(items),
          itemStatus: !isBulk ? items[index].itemStatus : undefined
        });
      }
    } else if (hasStatus) {
      if (!ITEM_STATUS_SET.has(requestedStatus)) {
        return res.status(400).json({ success: false, message: 'Invalid status' });
      }
      if (!isBulk && PREORDER_ONLY.has(requestedStatus) && !items[index].preorder) {
        return res.status(400).json({ success: false, message: 'That status only applies to preorder items' });
      }

      const targets = isBulk ? items.map((_, i) => i) : [index];
      let eligible = 0;
      for (const i of targets) {
        const item = items[i];
        let next = requestedStatus;
        if (next === 'processing' && item.preorder) next = 'preordered';
        if (PREORDER_ONLY.has(next) && !item.preorder) continue;
        eligible++;
        if (next !== beforeStatuses[i]) {
          const updated = { ...item, itemStatus: next };
          if (next === 'delivered') {
            updated.deliveredAt = now;
            updated.buyerReceivedAt = null;
          } else if (next === 'received') {
            updated.buyerReceivedAt = now;
          } else {
            updated.deliveredAt = null;
            updated.buyerReceivedAt = null;
          }
          items[i] = updated;
          applied.push({ index: i, status: next });
        }
      }

      if (!eligible) {
        return res.status(400).json({ success: false, message: 'That status does not apply to these items' });
      }
      if (!applied.length) {
        return res.status(200).json({
          success: true,
          unchanged: true,
          orderStatus: computeOrderStatus(items),
          itemStatus: !isBulk ? items[index].itemStatus : undefined
        });
      }
    }

    let etaChanged = false;
    let eta = '';
    if (hasEta && !isBulk) {
      if (!items[index].preorder) {
        return res.status(400).json({ success: false, message: 'Preorder dates only apply to preorder items' });
      }
      eta = String(body.preorderEta || '').trim().slice(0, 40);
      const currentEta = String(items[index].preorderEta || '');
      if (eta !== currentEta) {
        items[index] = { ...items[index], preorderEta: eta };
        etaChanged = true;
      }
    }

    if (!applied.length && !etaChanged) {
      return res.status(200).json({
        success: true,
        unchanged: true,
        orderStatus: computeOrderStatus(items),
        itemStatus: !isBulk ? items[index].itemStatus : undefined,
        preorderEta: !isBulk ? items[index].preorderEta || '' : undefined
      });
    }

    let trace = Array.isArray(order.trace) ? order.trace.slice(-49) : [];
    applied.forEach(entry => {
      trace.push({
        status: entry.status,
        at: now,
        note: entry.byBuyer ? 'Buyer confirmed receipt' : 'Updated by seller',
        itemTitle: items[entry.index].title || '',
        itemIndex: entry.index
      });
    });
    if (etaChanged) {
      trace.push({
        status: items[index].itemStatus || 'preordered',
        at: now,
        note: 'Preorder date: ' + (eta || 'cleared'),
        itemTitle: items[index].title || '',
        itemIndex: index
      });
    }
    if (trace.length > 50) trace = trace.slice(-50);

    const orderStatus = computeOrderStatus(items);
    await orderRef.update({
      items,
      orderStatus,
      trace,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    try {
      const firstApplied = applied[0];
      const label = firstApplied
        ? (ITEM_STATUS_LABELS[firstApplied.status] || firstApplied.status)
        : 'Preorder date updated';
      const itemTitle = !isBulk && items[index] ? (items[index].title || '') : '';
      if (buyerOnly) {
        await adminDb.collection('notifications').add({
          userId: order.sellerId || '_',
          type: 'order_received',
          title: 'Buyer confirmed receipt',
          body: 'Buyer confirmed receipt for order #' + shortRef(order, orderId) + (itemTitle ? ' (' + itemTitle + ')' : '') + '.',
          orderId: String(orderId),
          ref: order.paymentRef || order.ref || '',
          read: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
      } else {
        const notification = {
          userId: order.userId || '_',
          type: 'order_status',
          title: applied.length ? 'Order update: ' + label : 'Preorder date updated',
          body: applied.length
            ? (itemTitle
              ? 'Item "' + itemTitle + '" in your order #' + shortRef(order, orderId) + ' is now ' + label + '.'
              : 'Your order #' + shortRef(order, orderId) + ' is now ' + label + '.')
            : (eta
              ? 'The preorder item "' + itemTitle + '" in order #' + shortRef(order, orderId) + ' is now expected ' + eta + '.'
              : 'The preorder arrival date for "' + itemTitle + '" in order #' + shortRef(order, orderId) + ' was cleared.'),
          orderId: String(orderId),
          ref: order.paymentRef || order.ref || '',
          read: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        };
        await adminDb.collection('notifications').add(notification);
      }
    } catch (e) {
      console.warn('Order notification failed:', e);
    }

    try {
      if (!buyerOnly && (applied.length || etaChanged)) {
        const statuses = [...new Set(applied.map(a => a.status))];
        const emailStatus = applied.length
          ? (statuses.length === 1 ? statuses[0] : (orderStatus === 'processing' ? 'updated' : orderStatus))
          : 'preorder_eta';
        const emailIndex = !isBulk ? index : (applied.length === 1 ? applied[0].index : -1);
        const emailItem = emailIndex >= 0 ? items[emailIndex] : null;
        const itemTitle = emailItem ? (emailItem.title || '') : '';
        let to = '';
        if (order.userId) {
          try {
            const user = await admin.auth().getUser(order.userId);
            to = user.email || '';
          } catch (_) { /* ignore */ }
        }
        if (!to) to = String((order.shipping && order.shipping.email) || order.userEmail || '');
        if (to) {
          const { sendOrderStatusEmail, sendPreorderEtaEmail } = require('../lib/kindady-email');
          const common = {
            to,
            name: (order.shipping && (order.shipping.fullname || order.shipping.name)) || '',
            reference: order.paymentRef || order.ref || orderId,
            itemTitle,
            orderId: String(orderId),
            sellerName: order.sellerName,
            items: items,
            total: order.amount
          };
          const result = applied.length
            ? await sendOrderStatusEmail({
              ...common,
              status: emailStatus,
              preorderEta: emailItem ? (emailItem.preorderEta || '') : ''
            })
            : await sendPreorderEtaEmail({
              ...common,
              preorderEta: eta
            });
          await orderRef.set({
            lastStatusEmailAt: admin.firestore.FieldValue.serverTimestamp(),
            lastStatusEmailStatus: emailStatus,
            lastStatusEmailResult: JSON.parse(JSON.stringify(result))
          }, { merge: true });
        }
      }
    } catch (e) {
      console.warn('Status email failed:', e);
    }

    return res.status(200).json({
      success: true,
      orderStatus,
      itemStatus: !isBulk ? items[index].itemStatus : undefined,
      preorderEta: !isBulk ? items[index].preorderEta || '' : undefined,
      updatedItems: applied.length
    });
  } catch (e) {
    console.error('plaza-update-order-status error', e);
    return res.status(500).json({ success: false, message: 'Could not update order' });
  }
};

module.exports.computeOrderStatus = computeOrderStatus;
