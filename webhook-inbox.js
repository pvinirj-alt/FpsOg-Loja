'use strict';
function createWebhookInbox(sql,store) {
  sql.exec(`CREATE TABLE IF NOT EXISTS zpay_events (
    payment_id TEXT NOT NULL, event TEXT NOT NULL, order_id INTEGER NOT NULL,
    payload TEXT NOT NULL, processed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
    PRIMARY KEY(payment_id,event));`);
  function mismatch(){const e=Error('Pagamento não corresponde ao pedido');e.code='PAYMENT_MISMATCH';throw e;}
  function match(p) {
    const byId=sql.prepare('SELECT order_id FROM carts WHERE payment_id=?').get(p.paymentId)?.order_id;
    const byRef=p.reference?sql.prepare('SELECT order_id FROM carts WHERE reference=?').get(p.reference)?.order_id:null;
    if(byId&&byRef&&byId!==byRef) mismatch();
    const id=byId||byRef;if(!id)return null;
    const o=store.get(id);
    if(!o.reference||o.state==='cart'||o.state==='manual'||o.price_cents!==p.amountCents||(o.payment_id&&o.payment_id!==p.paymentId)||(p.reference&&o.reference!==p.reference)) mismatch();
    return o;
  }
  return {
    receive(p) {
      const o=match(p);if(!o)return 'ignored_unknown_order';
      const inserted=sql.prepare('INSERT OR IGNORE INTO zpay_events(payment_id,event,order_id,payload,created_at) VALUES(?,?,?,?,?)').run(p.paymentId,p.event,o.id,JSON.stringify(p),Math.floor(Date.now()/1000));
      return inserted.changes?'saved':'duplicate';
    },
    pending(){return sql.prepare('SELECT * FROM zpay_events WHERE processed=0 ORDER BY rowid LIMIT 100').all();},
    apply(event,now) {
      sql.exec('BEGIN IMMEDIATE');
      try {
        const row=sql.prepare('SELECT * FROM zpay_events WHERE payment_id=? AND event=? AND processed=0').get(event.payment_id,event.event);
        if(!row){sql.exec('COMMIT');return null;}
        const p=JSON.parse(row.payload),o=match(p);
        let late=false;
        if(o) {
          sql.prepare('UPDATE carts SET payment_id=COALESCE(payment_id,?) WHERE order_id=?').run(p.paymentId,o.id);
          if(!['paid','delivered','review'].includes(o.state)) {
            if(o.status!=='pending'||o.cancel_requested) {
              if(p.status==='paid') {
                late=true;
                sql.prepare('UPDATE carts SET payment_note=? WHERE order_id=?').run('Webhook confirmou pagamento após encerramento. Conferir no painel e tratar via ticket; sem entrega automática.',o.id);
              }
            } else if(p.status==='paid') {
              sql.prepare("UPDATE carts SET state='paid',updated_at=?,failure_count=0,next_check_at=0,payment_note='Pagamento confirmado por webhook' WHERE order_id=?").run(now,o.id);
            } else if(p.status==='pending'&&['creating','pending','payment_review'].includes(o.state)) {
              sql.prepare("UPDATE carts SET state='pending',copy_paste=COALESCE(?,copy_paste),updated_at=?,failure_count=0,next_check_at=0,payment_note='Aguardando confirmação por webhook' WHERE order_id=?").run(p.copyPaste,now,o.id);
            } else if(['failed','expired'].includes(p.status)) {
              sql.prepare("UPDATE orders SET status='expired',finished_at=?,delete_at=? WHERE id=? AND status='pending'").run(now,now+10,o.id);
              sql.prepare('UPDATE carts SET state=?,updated_at=?,payment_note=? WHERE order_id=?').run(p.status,now,'Webhook confirmou '+p.status,o.id);
            }
          }
        }
        sql.prepare('UPDATE zpay_events SET processed=1 WHERE payment_id=? AND event=?').run(row.payment_id,row.event);
        sql.exec('COMMIT');return {orderId:o?.id,late};
      } catch(e) {sql.exec('ROLLBACK');throw e;}
    },
  };
}
module.exports={createWebhookInbox};
