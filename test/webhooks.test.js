'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {openDb}=require('../db');
const {createStore}=require('../commerce-store');
const {createWebhookInbox}=require('../webhook-inbox');
const {verifySignature,normalizeEvent,createWebhookServer}=require('../zpay-webhook');
const {createShop}=require('../shop');
const secret='zwhsec_test_fixture_only_123456789';
const now=()=>Math.floor(Date.now()/1000);
function signed(body, timestamp=now()) {
 const raw=JSON.stringify(body), ts=String(timestamp);
 return {raw,headers:{'content-type':'application/json','x-zpay-timestamp':ts,'x-zpay-event':body.event,
 'x-zpay-signature':createHmac('sha256',secret).update(ts+'.'+raw).digest('hex')}};
}
function fixture(t){
 const db=openDb(':memory:');t.after(()=>db.close());const store=createStore(db.raw),inbox=createWebhookInbox(db.raw,store);
 let i=0;const order=()=>{const id=db.createOrder({userId:'buyer'+(++i),userTag:'Buyer',plan:'1d',priceCents:500,now:now()});store.create(id);return store.checkout(id,now(),true);};
 return {db,store,inbox,order};
}
function body(o,type='paid',extra={}){return {event:'payment.'+type,livemode:true,data:{id:'pay-'+o.id,status:type==='created'?'pending':type,paymentMethod:'pix',amount:5,idempotencyKey:o.reference,pix:{copyPaste:'PIX'},...extra}};}
const normalized=b=>normalizeEvent(b,{});
test('HMAC accepts raw bytes and rejects tampering, stale/future timestamps and wrong secrets',()=>{
 const s=signed({event:'payment.paid'});assert.equal(verifySignature(Buffer.from(s.raw),s.headers,secret),true);
 assert.equal(verifySignature(Buffer.from(s.raw+' '),s.headers,secret),false);
 assert.equal(verifySignature(Buffer.from(s.raw),s.headers,'another-long-secret'),false);
 for(const ts of [now()-301,now()+301]){const old=signed({},ts);assert.equal(verifySignature(Buffer.from(old.raw),old.headers,secret),false);}
 assert.equal(verifySignature(Buffer.from(s.raw),{...s.headers,'x-zpay-signature':'00'},secret),false);
});
test('normalization rejects wrong methods/statuses and ignores sandbox',()=>{
 const b=body({id:1,reference:'ref'});
 assert.equal(normalizeEvent({...b,livemode:false},{}),null);
 assert.equal(normalizeEvent(b,{'x-zpay-sandbox':'1'}),null);
 for(const extra of [{paymentMethod:'card'},{status:'pending'},{amount:5.001},{id:'sbx_bad'}]) assert.throws(()=>normalized(body({id:1,reference:'ref'},'paid',extra)));
 assert.throws(()=>normalizeEvent(b,{'x-zpay-event':'payment.created'}));
});
test('signed payment is durably queued, applied once and matched by reference before POST response',t=>{
 const {store,inbox,order}=fixture(t),o=order(),p=normalized(body(o));
 assert.equal(inbox.receive(p),'saved');assert.equal(inbox.receive(p),'duplicate');assert.equal(store.get(o.id).state,'creating');
 const [event]=inbox.pending();inbox.apply(event,now());assert.equal(store.get(o.id).state,'paid');assert.equal(store.get(o.id).payment_id,p.paymentId);
 assert.equal(inbox.apply(event,now()),null);assert.equal(inbox.pending().length,0);
});
test('value, ID and reference conflicts cannot mark paid',t=>{
 const {store,inbox,order}=fixture(t),o=order(),other=order();
 store.payment(o.id,{paymentId:'pay-'+o.id,copyPaste:'PIX'});
 for(const extra of [{amount:4.5},{id:'wrong-payment'},{idempotencyKey:other.reference}])assert.throws(()=>inbox.receive(normalized(body(o,'paid',extra))),/corresponde/);
 assert.equal(store.get(o.id).state,'pending');assert.equal(inbox.pending().length,0);
});
test('unknown payments are ignored and payer details are not persisted',t=>{
 const {db,inbox,order}=fixture(t),o=order();assert.equal(inbox.receive(normalized(body({id:9,reference:'unknown'}))),'ignored_unknown_order');
 inbox.receive(normalized(body(o,'paid',{payer:{name:'Sensitive Person'},donorDocument:'123'})));
 assert.ok(!db.raw.prepare('SELECT payload FROM zpay_events').get().payload.includes('Sensitive'));
});
test('out of order created and expired events cannot downgrade paid',t=>{
 const {inbox,store,order}=fixture(t),o=order();
 for(const type of ['paid','created','expired']){inbox.receive(normalized(body(o,type)));for(const e of inbox.pending())inbox.apply(e,now());}
 assert.equal(store.get(o.id).state,'paid');assert.equal(store.get(o.id).status,'pending');
});
test('late payment after cancellation flags review and never reopens order',t=>{
 const {inbox,store,order}=fixture(t),o=order();store.cancelLocal(o.id,now(),'buyer');
 inbox.receive(normalized(body(o)));const result=inbox.apply(inbox.pending()[0],now());assert.equal(result.late,true);
 assert.equal(store.get(o.id).state,'cancelled');assert.match(store.get(o.id).payment_note,/pagamento após/);
});
test('paid after provider expiry is retained for human review',t=>{
 const {inbox,store,order}=fixture(t),o=order();
 inbox.receive(normalized(body(o,'expired')));inbox.apply(inbox.pending()[0],now());assert.equal(store.get(o.id).status,'expired');
 inbox.receive(normalized(body(o)));assert.equal(inbox.apply(inbox.pending()[0],now()).late,true);assert.equal(store.get(o.id).state,'expired');
});
test('delivery review is not retried by duplicate or later webhooks',t=>{
 const {inbox,store,order}=fixture(t),o=order();store.state(o.id,'review',now());
 inbox.receive(normalized(body(o)));inbox.apply(inbox.pending()[0],now());assert.equal(store.get(o.id).state,'review');
});
test('queued events survive store reinitialization',t=>{
 const {db,inbox,order}=fixture(t),o=order();inbox.receive(normalized(body(o)));
 const store2=createStore(db.raw),restarted=createWebhookInbox(db.raw,store2);restarted.apply(restarted.pending()[0],now());assert.equal(store2.get(o.id).state,'paid');
});
test('creation claim is persistent and legacy creating orders cannot be reissued',t=>{
 const {db,store,order}=fixture(t),o=order();assert.equal(store.beginCreate(o.id),true);assert.equal(store.beginCreate(o.id),false);
 assert.equal(createStore(db.raw).beginCreate(o.id),false);
});
test('migration adds sent flag to legacy pending payment without deleting data',t=>{
 const {db,store,order}=fixture(t),o=order();
 db.raw.exec('ALTER TABLE carts DROP COLUMN create_started');
 const migrated=createStore(db.raw);assert.equal(migrated.get(o.id).reference,o.reference);
 assert.equal(migrated.beginCreate(o.id),false);assert.equal(migrated.get(o.id).price_cents,500);
});
async function serverFixture(t,receive,configured=secret){
 const server=createWebhookServer({secret:configured,receive,log:()=>{}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 return 'http://127.0.0.1:'+server.address().port;
}
test('HTTP receiver saves before 200, rejects unsigned, ignores sandbox and retries storage failures',async t=>{
 let calls=0,fail=false;
 const url=await serverFixture(t,()=>{calls++;if(fail)throw Error('db unavailable');return 'saved';});
 const b=body({id:1,reference:'ref'}),s=signed(b);
 let res=await fetch(url+'/webhooks/zpay',{method:'POST',body:s.raw,headers:s.headers});assert.equal(res.status,200);assert.equal(calls,1);
 res=await fetch(url+'/webhooks/zpay',{method:'POST',body:s.raw,headers:{'content-type':'application/json'}});assert.equal(res.status,401);assert.equal(calls,1);
 const sb=signed({...b,livemode:false});res=await fetch(url+'/webhooks/zpay',{method:'POST',body:sb.raw,headers:sb.headers});assert.equal(res.status,200);assert.equal(calls,1);
 fail=true;res=await fetch(url+'/webhooks/zpay',{method:'POST',body:s.raw,headers:s.headers});assert.equal(res.status,503);
});
test('HTTP rejects oversized bodies and missing configuration',async t=>{
 const url=await serverFixture(t,()=>assert.fail('must not receive'));
 const res=await fetch(url+'/webhooks/zpay',{method:'POST',body:'x'.repeat(65537),headers:{'content-type':'application/json'}});assert.equal(res.status,413);
 const missing=await serverFixture(t,()=>{},'');assert.equal((await fetch(missing+'/webhooks/zpay',{method:'POST'})).status,503);
});
function shopFixture(t,transport={}){
 const f=fixture(t),issued=[],delivered=[],sent=[];let created=0;
 const gateway={create:async o=>{created++;if(transport.error)throw Error('creation timeout');return {paymentId:'pay-'+o.id,copyPaste:'PIX',status:'pending'};},get:async()=>assert.fail('GET must never be called')};
 const cfg={guildId:'guild',productName:'FPS OG',zpay:{webhookSecret:secret},pix:{},orderTtlMinutes:30,closeDelayMinutes:10,reminderMinutes:5};
 const deps={cfg,db:f.db,gateway,client:{channels:{fetch:async()=>null},users:{fetch:async()=>({send:async p=>sent.push(p)})}},isStaff:()=>true,
 emojiStyle:{text:(_,s)=>s,button:b=>b},vault:{seal:s=>s,open:s=>s},license:{issueKey:async plan=>{issued.push(plan);return {id:issued.length,plan,key:'KEY'};}},deliverToBuyer:async p=>delivered.push(p),sendLog:async()=>{}};
 const shop=createShop(deps);return {...f,shop,deps,issued,delivered,sent,created:()=>created};
}
test('shop creates once, never queries and delivers only from queued paid webhook',async t=>{
 const f=shopFixture(t),o=f.order();await f.shop.processOrder(o.id,true);await f.shop.processOrder(o.id,true);await f.shop.sweep();assert.equal(f.created(),1);assert.equal(f.issued.length,0);
 f.shop.receiveWebhook(normalized(body(o)));await f.shop.sweep();await f.shop.sweep();assert.equal(f.issued.length,1);assert.equal(f.delivered.length,1);
 f.shop.receiveWebhook(normalized(body(o)));await f.shop.sweep();assert.equal(f.issued.length,1);
});
test('failed creation is not replayed and paid webhook recovers it after restart',async t=>{
 const f=shopFixture(t,{error:true}),o=f.order();await f.shop.processOrder(o.id,true);await f.shop.processOrder(o.id,true);assert.equal(f.created(),1);
 const restarted=createShop(f.deps);restarted.receiveWebhook(normalized(body(o)));await restarted.sweep();assert.equal(f.issued.length,1);assert.equal(f.created(),1);
});
test('reminders and status button only read local state',async t=>{
 const f=shopFixture(t),o=f.order();await f.shop.processOrder(o.id,true);
 f.db.raw.prepare('UPDATE orders SET created_at=?,channel_id=?,message_id=? WHERE id=?').run(now()-301,'channel','message',o.id);
 await f.shop.sweep();assert.equal(f.sent.length,1);
 await f.shop.handle({customId:'shop:check:'+o.id,channelId:'channel',user:{id:o.user_id},member:{},deferReply:async()=>{},editReply:async()=>{}});
 assert.equal(f.created(),1);
});
test('new checkout is blocked without webhook secret',async t=>{
 const f=shopFixture(t);f.deps.cfg.zpay.webhookSecret='';
 const id=f.db.createOrder({userId:'x',userTag:'x',plan:'1d',priceCents:500,now:now()});f.store.create(id);f.db.setChannel(id,'channel','message');let message;
 await f.shop.handle({customId:'shop:checkout:'+id,channelId:'channel',user:{id:'x'},member:{},deferReply:async()=>{},editReply:async p=>{message=p.content;}});
 assert.match(message,/configurar/);assert.equal(f.created(),0);assert.equal(f.store.get(id).state,'cart');
});
