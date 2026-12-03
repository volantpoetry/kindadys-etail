const { db } = require('../lib/plaza-admin');
const { sendOrderStatusEmail } = require('../lib/kindady-email');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ success:false, message:'Method not allowed' });
  try {
    const { idToken, orderId, status } = req.body || {};
    if(!idToken || !orderId || !status) return res.status(400).json({ success:false, message:'Missing fields' });
    const admin = require('firebase-admin');
    const decoded = await admin.auth().verifyIdToken(String(idToken));
    const adminDb = db();
    const orderRef = adminDb.collection('mall-orders').doc(String(orderId));
    const snap = await orderRef.get();
    if(!snap.exists) return res.status(404).json({ success:false, message:'Order not found' });
    const order = snap.data() || {};
    const isOwner = String(order.sellerId||'') === String(decoded.uid);
    const isAdmin = (await adminDb.collection('admins').doc(decoded.uid).get()).exists;
    if(!isOwner && !isAdmin) return res.status(403).json({ success:false, message:'Forbidden' });
    let to = '';
    if(order.userId){ try{ const u = await admin.auth().getUser(order.userId); to = u.email || ''; }catch(_){} }
    if(!to) to = String((order.shipping && order.shipping.email) || order.userEmail || '');
    if(!to) return res.status(200).json({ success:true, skipped:true, reason:'missing_email' });
    const result = await sendOrderStatusEmail({ to, name: (order.shipping && (order.shipping.fullname||order.shipping.name)) || '', reference: order.paymentRef || order.ref || orderId, status, orderId, sellerName: order.sellerName, items: order.items||[], total: order.amount });
    await orderRef.set({ lastStatusEmailAt: admin.firestore.FieldValue.serverTimestamp(), lastStatusEmailStatus: status, lastStatusEmailResult: JSON.parse(JSON.stringify(result)) }, { merge:true });
    return res.status(200).json({ success:true, result });
  } catch (e) {
    console.error('order-status-email error', e);
    return res.status(500).json({ success:false, message:'Could not send status email' });
  }
};
