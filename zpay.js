'use strict';

// Never log request bodies, credentials, payer data, raw HTML or transport errors.
function redact(value, sensitive) {
  let text = String(value);
  for (const secret of sensitive.filter(v => typeof v === 'string' && v.length)) {
    for (const variant of new Set([secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1,-1)])) {
      text = text.split(variant).join('[REDACTED]');
    }
  }
  return text
    .replace(/\b(?:zsk_|zpk_|zadm_|ghp_|github_pat_)[A-Za-z0-9_-]+/gi,'[REDACTED]')
    .replace(/\bBearer\s+\S+/gi,'Bearer [REDACTED]')
    .replace(/((?:client[-_]?secret|client[-_]?id|token|password|authorization|api[-_]?key|cpf|cnpj|payerName|donorName|payerDocument|email|phone|telefone)\s*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,'$1[REDACTED]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[EMAIL]')
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g,'[DOCUMENTO]')
    .replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g,'[DOCUMENTO]')
    .replace(/(?:\+?55[\s.-]?)?\(?\d{2}\)?[\s.-]?\d{4,5}[\s.-]?\d{4}\b/g,'[TELEFONE]')
    .replace(/[A-Za-z0-9_+/=-]{40,}/g,'[IDENTIFICADOR]')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,' ')
    .slice(0,400);
}

async function errorBody(response, sensitive) {
  // Read at most 8 KiB. An oversized response is omitted, never partially logged.
  if (!response.body || typeof response.body.getReader !== 'function') return {responseFormat:'empty'};
  const reader=response.body.getReader();
  const chunks=[]; let size=0;
  try {
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      size+=value.byteLength;
      if(size>8192) { await reader.cancel().catch(()=>{}); return {responseFormat:'too_large'}; }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  const text=Buffer.concat(chunks).toString('utf8').trim();
  if(!text) return {responseFormat:'empty'};
  let data;
  try { data=JSON.parse(text); }
  catch { return {responseFormat:/^\s*</.test(text)?'html_body_omitted':'non_json_body_omitted'}; }
  if(!data || typeof data!=='object' || Array.isArray(data)) return {responseFormat:'json'};
  const nested=data.error && typeof data.error==='object' && !Array.isArray(data.error) ? data.error : {};
  const result={responseFormat:'json'};
  const code=data.code ?? nested.code;
  const message=data.message ?? nested.message ?? (typeof data.error==='string'?data.error:undefined);
  if(typeof code==='string' || typeof code==='number') result.apiCode=redact(code,sensitive);
  if(typeof message==='string') result.apiMessage=redact(message,sensitive);
  return result;
}

function createZpay({clientId, clientSecret}, transport = fetch) {
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret) throw Error('Configure ZPAY_CLIENT_ID e ZPAY_CLIENT_SECRET juntos.');
  async function request(route, body) {
    const started=Date.now();
    const operation=body?'criar_pix':'consultar_pix';
    const method=body?'POST':'GET';
    const endpoint=body?'/payments':'/payments/{id_ou_referencia}';
    const sensitive=[clientId,clientSecret, ...(body ?
      [body.payerName,body.description,body.idempotencyKey] : [decodeURIComponent(route.slice('/payments/'.length))])];
    let response;
    const failure=(kind, extra={})=>{
      const info={operation,method,endpoint,kind,...(response?{status:response.status}:{}),durationMs:Date.now()-started,...extra};
      const diagnostic='ZPay '+JSON.stringify(info);
      const error=new Error(diagnostic);
      if(response) error.status=response.status;
      error.diagnostic=diagnostic;
      return error;
    };
    try {
      response=await transport('https://zpaysolution.com/api/v1'+route,{
        method,redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{'client-id':clientId,'client-secret':clientSecret,'Content-Type':'application/json'},
        ...(body?{body:JSON.stringify(body)}:{}),
      });
    } catch(error) {
      const timeout=['TimeoutError','AbortError'].includes(error?.name);
      const codes=new Set(['ENOTFOUND','EAI_AGAIN','ECONNRESET','ECONNREFUSED','ETIMEDOUT',
        'UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE']);
      const code=error?.cause?.code ?? error?.code;
      throw failure(timeout?'timeout':'network_error',codes.has(code)?{networkCode:code}:{});
    }
    if(!response.ok) {
      const meta={};
      for(const [header,label] of [['x-request-id','requestId'],['x-correlation-id','correlationId'],['cf-ray','cfRay'],['retry-after','retryAfter']]) {
        const value=response.headers?.get(header);
        if(value) meta[label]=redact(value,sensitive).slice(0,160);
      }
      let detail;
      try { detail=await errorBody(response,sensitive); }
      catch { detail={responseFormat:'body_read_failed'}; }
      throw failure('http_error',{...meta,...detail});
    }
    try { return await response.json(); }
    catch(error) {
      throw failure(['TimeoutError','AbortError'].includes(error?.name)?'response_timeout':'invalid_json');
    }
  }
  return {
    create: o => request('/payments', {amount:o.price_cents/100, payerName:o.user_tag,
      description:'Pedido '+o.id+' - '+o.quantity+' key(s) - '+o.plan,idempotencyKey:o.reference}),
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
