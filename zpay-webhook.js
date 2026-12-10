'use strict';
const http=require('node:http');
const {createHmac,timingSafeEqual}=require('node:crypto');

function verifySignature(raw,headers,secret,now=Math.floor(Date.now()/1000)) {
  const timestamp=headers['x-zpay-timestamp'], signature=headers['x-zpay-signature'];
  if(typeof secret!=='string'||secret.length<16) return false;
  if(typeof timestamp!=='string'||!/^\d{10}$/.test(timestamp)||Math.abs(now-Number(timestamp))>300) return false;
  if(typeof signature!=='string'||! /^[a-f0-9]{64}$/i.test(signature)) return false;
  if(headers['x-zpay-signature-alg'] && headers['x-zpay-signature-alg']!=='sha256') return false;
  const expected=createHmac('sha256',secret).update(timestamp+'.').update(raw).digest();
  return timingSafeEqual(expected,Buffer.from(signature,'hex'));
}
function normalizeEvent(body,headers) {
  const statuses={'payment.created':'pending','payment.paid':'paid','payment.expired':'expired','payment.failed':'failed'};
  if(headers['x-zpay-sandbox'] || body?.livemode===false || body?.sandbox===true || body?.event?.startsWith('sandbox.')) return null;
  if(!Object.hasOwn(statuses,body?.event||'')) return null;
  if(headers['x-zpay-event'] && headers['x-zpay-event']!==body.event) throw Error('event_mismatch');
  const d=body.data;
  if(!d||typeof d.id!=='string'||!d.id||d.id.length>160||d.id.startsWith('sbx_')||d.paymentMethod!=='pix'||d.status!==statuses[body.event]) throw Error('invalid_payment');
  if(d.livemode===false||d.sandbox===true) return null;
  const amount=Number(d.amount);
  if(!['number','string'].includes(typeof d.amount)||!Number.isFinite(amount)||amount<=0||!Number.isSafeInteger(Math.round(amount*100))||Math.abs(amount*100-Math.round(amount*100))>0.000001) throw Error('invalid_amount');
  if(d.idempotencyKey!=null && (typeof d.idempotencyKey!=='string'||d.idempotencyKey.length>160)) throw Error('invalid_reference');
  return {event:body.event,paymentId:d.id,status:d.status,amountCents:Math.round(amount*100),reference:d.idempotencyKey||null,
    copyPaste:typeof d.pix?.copyPaste==='string'&&d.pix.copyPaste.length<=2000?d.pix.copyPaste:null};
}
function createWebhookServer({secret,receive,ready=()=>true,log=console.warn}) {
  const server=http.createServer(async(req,res)=>{
    const reply=(status,message)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({message}));};
    if(req.method==='GET'&&req.url==='/health') return reply(ready()?200:503,ready()?'ready':'not_ready');
    if(req.method!=='POST'||req.url!=='/webhooks/zpay') return reply(404,'not_found');
    if(!secret||secret.length<16) return reply(503,'webhook_not_configured');
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')) return reply(415,'json_required');
    let size=0; const chunks=[];
    try {
      for await(const chunk of req) {
        size+=chunk.length;
        if(size>65536) { reply(413,'too_large');req.resume();return; }
        chunks.push(chunk);
      }
      const raw=Buffer.concat(chunks);
      if(!verifySignature(raw,req.headers,secret)) return reply(401,'invalid_signature');
      let body,event;
      try { body=JSON.parse(raw.toString('utf8'));event=normalizeEvent(body,req.headers); }
      catch { return reply(400,'invalid_event'); }
      if(!event) return reply(200,'ignored');
      // Persist before ACK. Discord and license APIs are not called in this request.
      const result=receive(event);
      if(result==='saved') log('Webhook ZPay: '+event.event+' recebido e salvo.');
      reply(200,result);
    } catch(error) {
      log('Webhook ZPay: evento não persistido; aguardando reenvio.');
      if(!res.headersSent) reply(error?.code==='PAYMENT_MISMATCH'?409:503,'event_not_saved');
    }
  });
  server.requestTimeout=10000;server.headersTimeout=10000;server.timeout=10000;server.keepAliveTimeout=5000;
  return server;
}
module.exports={verifySignature,normalizeEvent,createWebhookServer};
