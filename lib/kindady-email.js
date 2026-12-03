const STORE_EMAIL = 'kindadyetail@gmail.com';
const STORE_PHONE_DISPLAY = '+233 59 573 6002';
const STORE_WHATSAPP = 'https://wa.me/233595736002';
const SENDER = { name: "Kindady's e-tail", email: 'reach.volant@gmail.com' };

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function money(n) { return 'GHS ' + (Number(n) || 0).toFixed(2); }

function contactLink(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  if (raw.includes('@')) return '<a href="mailto:' + esc(raw) + '" style="color:#4b2aad;text-decoration:underline">' + esc(raw) + '</a>';
  const tel = raw.replace(/[^\d+]/g, '');
  return tel
    ? '<a href="tel:' + esc(tel) + '" style="color:#4b2aad;text-decoration:underline">' + esc(raw) + '</a>'
    : esc(raw);
}

function mailLink(email) { return contactLink(email); }

function whatsappLink(label) {
  return '<a href="' + STORE_WHATSAPP + '" target="_blank" rel="noopener" style="color:#4b2aad;text-decoration:underline">' + esc(label || STORE_PHONE_DISPLAY) + '</a>';
}

function footerHtml() {
  return '<p style="margin:18px 0 0;color:#666;font-size:13px">Questions? Reply to ' + mailLink(STORE_EMAIL) + ' or WhatsApp ' + whatsappLink() + '.</p>'
    + '<p style="margin:14px 0 0;color:#999;font-size:12px">Sent via reach.volant@gmail.com on behalf of Kindady\'s e-tail.</p>';
}

function shell(subtitle, body) {
  return '<div style="font-family:Arial,sans-serif;background:#f6f2ff;padding:24px"><div style="max-width:640px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;border:1px solid #eadfff"><div style="background:#4b2aad;color:#fff;padding:24px"><h1 style="margin:0;font-size:24px">Kindady\'s e-tail</h1><p style="margin:8px 0 0;opacity:.9">' + esc(subtitle) + '</p></div><div style="padding:24px;color:#23183f">' + body + footerHtml() + '</div></div></div>';
}

async function sendBrevo({ to, subject, html, replyTo }) {
  const key = process.env.BREVO_API_KEY;
  if (!key || !to) return { sent: false, skipped: true, reason: !key ? 'missing_brevo' : 'missing_to' };
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': key, 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ sender: SENDER, to: [{ email: to }], subject, htmlContent: html, replyTo: replyTo ? { email: replyTo } : undefined })
  });
  if (res.ok) return { sent: true, provider: 'brevo' };
  const detail = await res.text().catch(() => '');
  console.error('[kindady-email] brevo failed', res.status, detail.slice(0, 400));
  return { sent: false, error: 'brevo:' + res.status };
}

function itemsRows(items) {
  return (items || []).map(it => {
    const preorder = it.preorder
      ? '<div style="color:#6b5a9c;font-size:12px">Preorder' + (it.preorderEta ? ' - expected ' + esc(it.preorderEta) : '') + '</div>'
      : '';
    return '<tr><td style="padding:10px 0;border-bottom:1px solid #eee">' + esc(it.title) + ' <span style="color:#666">x' + (Number(it.qty) || 1) + '</span>' + preorder + '</td><td style="padding:10px 0;border-bottom:1px solid #eee;text-align:right;vertical-align:top">' + money((Number(it.price) || 0) * (Number(it.qty) || 1) + (Number(it.deliveryFee) || 0)) + '</td></tr>';
  }).join('');
}

function receiptHtml({ name, reference, items, total, shipping, isOwner }) {
  const ship = shipping
    ? '<p style="margin:0 0 6px"><strong>' + esc(shipping.fullname || '') + '</strong></p>'
      + '<p style="margin:0 0 6px">' + esc(shipping.address || '') + (shipping.region ? ', ' + esc(shipping.region) : '') + '</p>'
      + '<p style="margin:0">' + contactLink(shipping.phone || shipping.email || '') + '</p>'
    : '<p style="margin:0">Pickup / no shipping details provided.</p>';
  const body = '<p style="margin-top:0">Hi ' + esc(name || (isOwner ? 'Miss Dora' : 'there')) + ',</p>'
    + '<p>' + (isOwner ? 'A customer has completed payment. Please prepare the order below.' : 'Thank you for your order. Your payment was received successfully.') + '</p>'
    + '<p><strong>Reference:</strong> ' + esc(reference) + '</p>'
    + '<table style="width:100%;border-collapse:collapse;margin:16px 0">' + itemsRows(items) + '<tr><td style="padding:12px 0;font-weight:bold">Total</td><td style="padding:12px 0;text-align:right;font-weight:bold">' + money(total) + '</td></tr></table>'
    + '<div style="background:#f7f4ff;border-radius:12px;padding:14px"><h3 style="margin:0 0 8px;font-size:14px">Customer / delivery</h3>' + ship + '</div>';
  return shell(isOwner ? 'New paid order received' : 'Payment receipt', body);
}

async function sendOrderEmails({ reference, orders, customerEmail, customerName, shipping }) {
  const allItems = orders.flatMap(o => o.items || []);
  const total = orders.reduce((s, o) => s + (Number(o.amount) || 0), 0);
  const customer = await sendBrevo({ to: customerEmail, subject: 'Your Kindady receipt - ' + reference, html: receiptHtml({ name: customerName, reference, items: allItems, total, shipping, isOwner: false }), replyTo: STORE_EMAIL });
  const owner = await sendBrevo({ to: STORE_EMAIL, subject: 'New paid order - ' + reference, html: receiptHtml({ name: 'Miss Dora', reference, items: allItems, total, shipping, isOwner: true }), replyTo: customerEmail });
  return { customer, owner };
}

const STATUS_LABELS = {
  processing: 'Processing',
  preordered: 'Preordered',
  sourcing: 'Being sourced',
  in_transit: 'In transit',
  arrived: 'Arrived',
  ready: 'Ready for pickup',
  shipped: 'Out for delivery',
  delivered: 'Delivered',
  received: 'Received',
  cancelled: 'Cancelled',
  awaiting_preorder: 'Awaiting preorder',
  partially_fulfilled: 'Partially fulfilled',
  completed: 'Completed',
  updated: 'Updated'
};

async function sendOrderStatusEmail({ to, name, reference, status, itemTitle, preorderEta, orderId, sellerName, items, total }) {
  const label = STATUS_LABELS[status] || status;
  const subject = 'Order update - ' + (reference || orderId || 'Kindady');
  const itemLine = itemTitle ? '<p>Item: <strong>' + esc(itemTitle) + '</strong></p>' : '';
  const etaLine = preorderEta ? '<p>Estimated arrival: <strong>' + esc(preorderEta) + '</strong></p>' : '';
  const body = '<p style="margin-top:0">Hi ' + esc(name || 'there') + ',</p>'
    + '<p>Your order <strong>' + esc(reference || orderId || '') + '</strong> from ' + esc(sellerName || "Kindady's e-tail") + ' is now: <strong>' + esc(label) + '</strong>.</p>'
    + itemLine + etaLine
    + (items && items.length ? '<table style="width:100%;border-collapse:collapse;margin:16px 0">' + itemsRows(items) + (total ? '<tr><td style="padding:12px 0;font-weight:bold">Total</td><td style="padding:12px 0;text-align:right;font-weight:bold">' + money(total) + '</td></tr>' : '') + '</table>' : '');
  return sendBrevo({ to, subject, html: shell('Order status update', body), replyTo: STORE_EMAIL });
}

async function sendPreorderEtaEmail({ to, name, reference, itemTitle, preorderEta, orderId, sellerName, items, total }) {
  const subject = 'Preorder update - ' + (reference || orderId || 'Kindady');
  const itemText = itemTitle
    ? 'Your preorder for <strong>' + esc(itemTitle) + '</strong> in order <strong>' + esc(reference || orderId || '') + '</strong>'
    : 'Your preorder in order <strong>' + esc(reference || orderId || '') + '</strong>';
  const updateText = preorderEta
    ? ' is now expected <strong>' + esc(preorderEta) + '</strong>.'
    : ' has had its expected arrival date cleared.';
  const body = '<p style="margin-top:0">Hi ' + esc(name || 'there') + ',</p>'
    + '<p>' + itemText + ' from ' + esc(sellerName || "Kindady's e-tail") + updateText + '</p>'
    + (items && items.length ? '<table style="width:100%;border-collapse:collapse;margin:16px 0">' + itemsRows(items) + (total ? '<tr><td style="padding:12px 0;font-weight:bold">Total</td><td style="padding:12px 0;text-align:right;font-weight:bold">' + money(total) + '</td></tr>' : '') + '</table>' : '');
  return sendBrevo({ to, subject, html: shell('Preorder update', body), replyTo: STORE_EMAIL });
}

module.exports = { sendOrderEmails, sendOrderStatusEmail, sendPreorderEtaEmail, STORE_EMAIL };
