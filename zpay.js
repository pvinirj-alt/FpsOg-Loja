'use strict';
// HTTPS requests use the documented Z.PAY v1 REST API. No money-moving endpoints.
function createZpay({clientId, clientSecret}, transport = fetch) {
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret) throw Error('Configure ZPAY_CLIENT_ID e ZPAY_CLIENT_SECRET juntos.');
  async function request(route, body) {
    const res = await transport('https://zpaysolution.com/api/v1' + route, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: {'client-id':clientId, 'client-secret':clientSecret,'Content-Type':'application/json'},
      ...(body ? {body:JSON.stringify(body)} : {}),
    });
    if (!res.ok) { const e = Error(`ZPay HTTP ${res.status}`); e.status=res.status; throw e; }
    return res.json();
  }
  return {
    create: o => request('/payments', {amount:o.price_cents/100, payerName:o.user_tag,
      description:`Pedido ${o.id} - ${o.quantity} key(s) - ${o.plan}`,idempotencyKey:o.reference}),
    get: id => request('/payments/'+encodeURIComponent(id)),
  };
}
function verifyPaid(payment, order) {
  if (payment?.status !== 'paid') return false;
  if (String(payment.paymentId) !== String(order.payment_id) ||
      (payment.idempotencyKey && payment.idempotencyKey !== order.reference) ||
      (payment.paymentMethod && payment.paymentMethod !== 'pix') ||
      !Number.isFinite(Number(payment.amount)) || Math.round(Number(payment.amount)*100)!==order.price_cents ||
      String(payment.paymentId).startsWith('sbx_') || payment.sandbox === true || payment.livemode === false) {
    throw Error('Pagamento não corresponde ao pedido. A equipe precisa conferir ID, valor e ambiente.');
  }
  return true;
}
module.exports = {createZpay, verifyPaid};
