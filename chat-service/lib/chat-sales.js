// Chat sales attribution (feat/chat-advanced).
//
// Pure numbers over rows the server already loaded: chat_orders
// (one row per order placed from chat, written when the shop
// confirms the real order) + conversations in the same window.
// Conversion = chats that produced at least one order / chats.
// Revenue is the shop-confirmed order total (COD, so it is
// "ordered value" until delivered — the UI labels it honestly).
'use strict';

function inWindow(date, fromMs, toMs) {
  const t = date ? new Date(date).getTime() : NaN;
  return Number.isFinite(t) && t >= fromMs && t <= toMs;
}

function salesSummary(input) {
  const o = input || {};
  const fromMs = Number(o.fromMs) || 0;
  const toMs = Number(o.toMs) || Date.now();
  const orders = (Array.isArray(o.orders) ? o.orders : [])
    .filter((r) => r && inWindow(r.created_at, fromMs, toMs));
  const chats = (Array.isArray(o.conversations) ? o.conversations : [])
    .filter((c) => c && inWindow(c.created_at, fromMs, toMs));
  const revenue = orders.reduce((s, r) => s + (Number(r.total) || 0), 0);
  const orderingChats = new Set(orders.map((r) => Number(r.conversation_id)));
  const byDay = {};
  for (const r of orders) {
    const day = new Date(r.created_at).toISOString().slice(0, 10);
    if (!byDay[day]) byDay[day] = { orders: 0, revenue: 0 };
    byDay[day].orders += 1;
    byDay[day].revenue += Number(r.total) || 0;
  }
  const productCounts = new Map();
  for (const r of orders) {
    const name = String(r.product_name || '').trim();
    if (!name) continue;
    const cur = productCounts.get(name) || { name, orders: 0, quantity: 0, revenue: 0 };
    cur.orders += 1;
    cur.quantity += Number(r.quantity) || 0;
    cur.revenue += Number(r.total) || 0;
    productCounts.set(name, cur);
  }
  return {
    orders: orders.length,
    revenue: Math.round(revenue * 100) / 100,
    averageOrder: orders.length ? Math.round((revenue / orders.length) * 100) / 100 : null,
    chats: chats.length,
    orderingChats: orderingChats.size,
    conversionPercent: chats.length
      ? Math.round((orderingChats.size / chats.length) * 1000) / 10 : null,
    byDay,
    topProducts: [...productCounts.values()]
      .sort((a, b) => b.orders - a.orders || b.revenue - a.revenue).slice(0, 5),
    recent: [...orders]
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 5)
      .map((r) => ({
        shopOrderId: Number(r.shop_order_id),
        conversationId: Number(r.conversation_id),
        productName: String(r.product_name || ''),
        quantity: Number(r.quantity) || 1,
        total: Number(r.total) || 0,
        status: String(r.status || 'Pending'),
        createdAt: r.created_at,
      })),
  };
}

module.exports = { salesSummary, inWindow };
