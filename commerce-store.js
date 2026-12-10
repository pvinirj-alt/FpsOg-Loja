'use strict';
const { randomUUID } = require('node:crypto');
const { getPlan } = require('./plans');

function createStore(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS carts (
    order_id INTEGER PRIMARY KEY, quantity INTEGER NOT NULL DEFAULT 1,
    coupon TEXT, discount_cents INTEGER NOT NULL DEFAULT 0,
    reference TEXT UNIQUE, payment_id TEXT UNIQUE, copy_paste TEXT,
    state TEXT NOT NULL DEFAULT 'cart', notified INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS coupons (code TEXT PRIMARY KEY, percent INTEGER NOT NULL,
    min_cents INTEGER NOT NULL, max_uses INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS order_keys (order_id INTEGER NOT NULL, slot INTEGER NOT NULL,
    state TEXT NOT NULL, license_id INTEGER UNIQUE, sealed_key TEXT,
    PRIMARY KEY(order_id, slot));`);
  sql.prepare('INSERT OR IGNORE INTO coupons(code,percent,min_cents,max_uses,expires_at) VALUES(?,10,0,2147483647,0)').run('FPSOG10');
  if (!sql.prepare('PRAGMA table_info(carts)').all().some(c=>c.name==='reminder_sent')) sql.exec('ALTER TABLE carts ADD COLUMN reminder_sent INTEGER NOT NULL DEFAULT 0');
  // Additive migration: preserve all existing orders.
  const columns = new Set(sql.prepare('PRAGMA table_info(carts)').all().map(c=>c.name));
  for (const [name, definition] of [
    ['failure_count','INTEGER NOT NULL DEFAULT 0'],
    ['create_started','INTEGER NOT NULL DEFAULT 1'],
    ['next_check_at','INTEGER NOT NULL DEFAULT 0'],
    ['cancel_requested','INTEGER NOT NULL DEFAULT 0'],
    ['payment_note','TEXT'],
    ['review_actor','TEXT']
  ]) if (!columns.has(name)) sql.exec('ALTER TABLE carts ADD COLUMN '+name+' '+definition);
  const get = id => sql.prepare('SELECT o.*, c.quantity, c.coupon, c.discount_cents, c.reference, c.payment_id, c.copy_paste, c.state, c.notified, c.updated_at AS payment_updated_at, c.failure_count, c.next_check_at, c.cancel_requested, c.payment_note, c.review_actor FROM orders o JOIN carts c ON c.order_id=o.id WHERE o.id=?').get(id);
  function transaction(fn) {
    sql.exec('BEGIN IMMEDIATE');
    try { const out = fn(); sql.exec('COMMIT'); return out; }
    catch (e) { sql.exec('ROLLBACK'); throw e; }
  }
  function price(o, now) {
    const subtotal = getPlan(o.plan).priceCents * o.quantity;
    let discount = 0;
    if (o.coupon) {
      const c = sql.prepare('SELECT * FROM coupons WHERE code=?').get(o.coupon);
      if (!c || !c.active || (c.expires_at > 0 && c.expires_at <= now)) throw Error('Cupom inválido, desativado ou vencido. Use Aplicar cupom para trocar o código ou limpar o campo.');
      if (subtotal < c.min_cents) throw Error('O pedido não atingiu o valor mínimo do cupom.');
      const used = sql.prepare(`SELECT count(*) AS n FROM carts c JOIN orders o ON o.id=c.order_id WHERE c.coupon=? AND c.reference IS NOT NULL AND o.status NOT IN ('cancelled','expired') AND o.id<>?`).get(c.code, o.id).n;
      if (used >= c.max_uses) throw Error('O limite de usos deste cupom foi atingido.');
      discount = Math.floor(subtotal * c.percent / 100);
    }
    if (subtotal - discount < 200) throw Error('O total com desconto precisa ser de pelo menos R$ 2,00.');
    return { total: subtotal - discount, discount };
  }
  function editable(id, now) {
    const o = get(id);
    if (!o || o.status !== 'pending' || o.state !== 'cart') throw Error('Este carrinho já foi fechado para edição.');
    return o;
  }
  return {
    get,
    reminders(now, delay) { return sql.prepare("SELECT o.id FROM orders o JOIN carts c ON o.id=c.order_id WHERE o.status='pending' AND c.state IN ('cart','pending','manual') AND c.reminder_sent=0 AND o.created_at<=? AND o.channel_id IS NOT NULL AND o.channel_deleted=0 AND c.cancel_requested=0 AND c.failure_count=0").all(now-delay).map(o=>get(o.id)); },
    claimReminder(id) { return sql.prepare('UPDATE carts SET reminder_sent=1 WHERE order_id=? AND reminder_sent=0').run(id).changes===1; },
    create(id) { sql.prepare('INSERT INTO carts(order_id) VALUES(?)').run(id); return get(id); },
    edit(id, patch, now) {
      return transaction(() => {
        const o = {...editable(id, now), ...patch};
        if (!Number.isInteger(o.quantity) || o.quantity < 1 || o.quantity > 5) throw Error('Escolha de 1 a 5 keys.');
        const p = price(o, now);
        sql.prepare('UPDATE carts SET quantity=?, coupon=?, discount_cents=? WHERE order_id=?').run(o.quantity, o.coupon || null, p.discount, id);
        sql.prepare('UPDATE orders SET price_cents=? WHERE id=?').run(p.total, id);
        return get(id);
      });
    },
    checkout(id, now, gateway) {
      return transaction(() => {
        const o = editable(id, now), p = price(o, now);
        sql.prepare('UPDATE orders SET price_cents=?, created_at=? WHERE id=?').run(p.total, now, id);
        sql.prepare('UPDATE carts SET reference=?, state=?, discount_cents=?, updated_at=?, create_started=0 WHERE order_id=?').run(randomUUID(), gateway ? 'creating' : 'manual', p.discount, now, id);
        return get(id);
      });
    },
    beginCreate(id) {
      return sql.prepare("UPDATE carts SET create_started=1 WHERE order_id=? AND state='creating' AND create_started=0").run(id).changes===1;
    },
    payment(id, p) {
      if (!p || typeof p.paymentId !== 'string' || !p.paymentId || (!['paid','failed','expired'].includes(p.status) && (typeof p.copyPaste !== 'string' || !p.copyPaste.length))) throw Error('Resposta Pix incompleta. Aguardando webhook ou conferência da equipe.');
      sql.prepare("UPDATE carts SET payment_id=?, copy_paste=?, state='pending' WHERE order_id=? AND state='creating'").run(p.paymentId, p.copyPaste || null, id);
    },
    // Persist retries across restarts. Review does not mean unpaid.
    paymentFailure(id, count, nextAt, pause, note) {
      return sql.prepare("UPDATE carts SET failure_count=?, next_check_at=?, state=CASE WHEN ? THEN 'payment_review' ELSE state END, payment_note=? WHERE order_id=? AND state IN ('creating','pending')").run(count,nextAt,pause?1:0,note,id).changes===1;
    },
    clearFailures(id) { sql.prepare('UPDATE carts SET failure_count=0,next_check_at=0,payment_note=NULL WHERE order_id=?').run(id); },
    requestCancel(id) {
      return sql.prepare("UPDATE carts SET cancel_requested=1,next_check_at=0 WHERE order_id=? AND state IN ('creating','pending','payment_review')").run(id).changes===1;
    },
    resumePayment(id, actor, now) {
      return sql.prepare("UPDATE carts SET state=CASE WHEN payment_id IS NULL THEN 'creating' ELSE 'pending' END,failure_count=0,next_check_at=0,updated_at=?,review_actor=? WHERE order_id=? AND state='payment_review'").run(now,actor,id).changes===1;
    },
    finishUnpaid(id, state, now, deleteAt, note, actor=null, localCancel=false) {
      return transaction(()=>{
        const o=get(id);
        if(!o || o.status!=='pending' || !['cart','creating','pending','payment_review','manual'].includes(o.state)) return false;
        if(!['cancelled','expired','failed'].includes(state)) throw Error('Estado final inválido.');
        const result=sql.prepare("UPDATE orders SET status=?,finished_at=?,delete_at=? WHERE id=? AND status='pending'").run(state==='failed'?'expired':state,now,deleteAt,id);
        if(result.changes!==1) return false;
        if(localCancel) note=o.state==='cart'?'Cancelado localmente antes de iniciar o pagamento':'Cancelado localmente; situação financeira não confirmada. Conferir Pix no painel ou ticket.';
        sql.prepare('UPDATE carts SET state=?,updated_at=?,next_check_at=0,payment_note=?,review_actor=COALESCE(?,review_actor),cancel_requested=CASE WHEN ? THEN 1 ELSE cancel_requested END WHERE order_id=?').run(state,now,note,actor,localCancel?1:0,id);
        return true;
      });
    },
    cancelLocal(id, now, actor) {
      return this.finishUnpaid(id,'cancelled',now,now+10,null,actor,true);
    },
    requestedCancellations() {
      return sql.prepare("SELECT o.id FROM orders o JOIN carts c ON c.order_id=o.id WHERE o.status='pending' AND c.state IN ('cart','creating','pending','payment_review','manual') AND (c.cancel_requested=1 OR o.channel_deleted=1)").all().map(x=>get(x.id));
    },
    recordLatePayment(id,p) {
      const o=get(id);
      if(!o || o.state!=='cancelled' || typeof p?.paymentId!=='string' || !p.paymentId || (p.idempotencyKey && p.idempotencyKey!==o.reference)) return false;
      const other=sql.prepare('SELECT order_id FROM carts WHERE payment_id=? AND order_id<>?').get(p.paymentId,id);
      if(other) return false;
      const status=['paid','pending','failed','expired'].includes(p.status)?p.status:'desconhecido';
      return sql.prepare("UPDATE carts SET payment_id=COALESCE(payment_id,?),payment_note=? WHERE order_id=? AND state='cancelled' AND (payment_id IS NULL OR payment_id=?)").run(p.paymentId,'Cancelado localmente; resposta posterior da ZPay: '+status+'. Conferir no painel ou ticket.',id,p.paymentId).changes===1;
    },
    state(id, state, now) { sql.prepare('UPDATE carts SET state=?, updated_at=? WHERE order_id=?').run(state, now, id); },
    paid(id, now) { sql.prepare("UPDATE carts SET state='paid', updated_at=? WHERE order_id=? AND state IN ('pending','creating','manual')").run(now, id); },
    active() { return sql.prepare("SELECT c.order_id FROM carts c JOIN orders o ON o.id=c.order_id WHERE (o.status='pending' AND (c.state='paid' OR (c.cancel_requested=0 AND c.state IN ('creating','pending')))) OR (o.status='delivered' AND c.state='delivered' AND c.notified=0)").all().map(x=>get(x.order_id)); },
    keys(id) { return sql.prepare('SELECT * FROM order_keys WHERE order_id=? ORDER BY slot').all(id); },
    claimSlot(id, slot) { return sql.prepare("INSERT OR IGNORE INTO order_keys(order_id,slot,state) VALUES(?,?,'issuing')").run(id,slot).changes===1; },
    saveKey(id, slot, issued, sealed) { sql.prepare("UPDATE order_keys SET state='ready',license_id=?,sealed_key=? WHERE order_id=? AND slot=?").run(issued.id,sealed,id,slot); },
    complete(id, now) {
      transaction(() => {
        const keys = this.keys(id), o=get(id);
        if (keys.length !== o.quantity || keys.some(k=>k.state!=='ready')) throw Error('Entrega incompleta.');
        sql.prepare("UPDATE orders SET status='delivered', license_id=?, approved_by='ZPAY/LOJA', paid_at=?,finished_at=?,delete_at=NULL WHERE id=? AND status='pending'").run(keys[0].license_id,now,now,id);
        this.state(id,'delivered',now);
      });
    },
    notified(id, now, delay) { transaction(()=>{
      sql.prepare('UPDATE carts SET notified=1 WHERE order_id=?').run(id);
      sql.prepare('UPDATE orders SET delete_at=? WHERE id=?').run(now+delay,id);
    }); },
    coupon(c) {
      if (!/^[A-Z0-9_-]{2,24}$/.test(c.code)) throw Error('Use 2 a 24 letras, números, _ ou - no código.');
      sql.prepare('INSERT INTO coupons(code,percent,min_cents,max_uses,expires_at) VALUES(?,?,?,?,?)').run(c.code,c.percent,c.minCents,c.maxUses,c.expiresAt);
    },
    disable(code) { return sql.prepare('UPDATE coupons SET active=0 WHERE code=?').run(code).changes; },
    coupons() { return sql.prepare('SELECT * FROM coupons ORDER BY expires_at DESC LIMIT 20').all(); },
  };
}
module.exports = {createStore};
