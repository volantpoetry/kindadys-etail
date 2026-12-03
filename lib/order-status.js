const PREORDER_PENDING = new Set(['preordered', 'sourcing', 'in_transit']);
const READY_LIKE = new Set(['ready', 'arrived']);

function computeOrderStatus(items) {
  const active = (items || []).filter(it => String(it.itemStatus || 'processing') !== 'cancelled');
  if (!active.length) return 'cancelled';

  const statuses = active.map(it => String(it.itemStatus || 'processing'));

  if (statuses.every(s => s === 'received')) return 'completed';

  if (statuses.some(s => s === 'delivered' || s === 'received')) {
    if (statuses.every(s => s === 'delivered' || s === 'received')) return 'delivered';
    return 'partially_fulfilled';
  }

  if (statuses.some(s => s === 'shipped')) {
    if (statuses.every(s => s === 'shipped')) return 'shipped';
    return 'partially_fulfilled';
  }

  if (statuses.some(s => PREORDER_PENDING.has(s))) return 'awaiting_preorder';
  if (statuses.every(s => READY_LIKE.has(s))) return 'ready';
  return 'processing';
}

module.exports = { computeOrderStatus };
