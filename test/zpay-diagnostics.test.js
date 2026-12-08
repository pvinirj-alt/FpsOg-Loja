'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createZpay}=require('../zpay');
const credentials={clientId:'zpk_TEST_CLIENT',clientSecret:'zsk_TEST_SECRET'};
const order={id:2,price_cents:450,user_tag:'Nome Privado',quantity:1,plan:'1d',reference:'private-order-ref'};
const api=response=>createZpay(credentials,async()=>response);
async function capture(promise) { try { await promise; assert.fail('Expected failure'); } catch(e) { assert.ok(e.diagnostic); return {error:e,data:JSON.parse(e.diagnostic.slice(5))}; } }

test('503 creation logs operation, timing, safe message and request identifiers',async()=>{
  const {error,data}=await capture(api(new Response(JSON.stringify({code:'PROVIDER_DOWN',message:'Provedor indisponível'}),{status:503,headers:{'x-request-id':'req-abc','retry-after':'60','cf-ray':'abc-GRU'}})).create(order));
  assert.equal(error.status,503);assert.equal(data.operation,'criar_pix');assert.equal(data.method,'POST');
  assert.equal(data.apiCode,'PROVIDER_DOWN');assert.equal(data.apiMessage,'Provedor indisponível');assert.equal(data.requestId,'req-abc');assert.equal(data.retryAfter,'60');assert.ok(data.durationMs>=0);
});
test('lookup hides reference and preserves HTTP status for retry decisions',async()=>{
  const {error,data}=await capture(api(new Response(JSON.stringify({error:{code:'NOT_FOUND',message:'private-order-ref'}}),{status:404})).get('private-order-ref'));
  assert.equal(error.status,404);assert.equal(data.operation,'consultar_pix');assert.equal(data.endpoint,'/payments/{id_ou_referencia}');assert.ok(!error.message.includes('private-order-ref'));
});
test('echoed credentials, buyer information, controls and arbitrary detail fields are not emitted',async()=>{
  const message='zsk_TEST_SECRET zpk_TEST_CLIENT Nome Privado private-order-ref email: buyer@example.com CPF: 123.456.789-09\nAuthorization: Bearer hidden-token';
  const {error}=await capture(api(new Response(JSON.stringify({message,details:{token:'hidden-detail'},request:{secret:'hidden-request'}}),{status:403})).create(order));
  for(const value of ['zsk_TEST_SECRET','zpk_TEST_CLIENT','Nome Privado','private-order-ref','buyer@example.com','123.456.789-09','hidden-token','hidden-detail','hidden-request'])assert.ok(!error.message.includes(value),value);
  assert.ok(!error.message.includes('\n'));assert.equal(error.status,403);
});
test('HTML, plain text and oversized error bodies are omitted',async()=>{
  for(const [text,format] of [['<html>private</html>','html_body_omitted'],['private','non_json_body_omitted'],['x'.repeat(9000),'too_large']]) {
    const {data,error}=await capture(api(new Response(text,{status:503})).get('private-order-ref'));
    assert.equal(data.responseFormat,format);assert.ok(!error.message.includes('private</html>'));
  }
});
test('timeouts and DNS errors omit raw transport details',async()=>{
  for(const [error,kind] of [[Object.assign(Error('zsk_TEST_SECRET'),{name:'TimeoutError'}),'timeout'],[Object.assign(Error('zsk_TEST_SECRET'),{cause:{code:'ENOTFOUND'}}),'network_error']]) {
    const {data,error:out}=await capture(createZpay(credentials,async()=>{throw error;}).create(order));
    assert.equal(data.kind,kind);assert.equal(out.status,undefined);assert.ok(!out.message.includes('zsk_TEST_SECRET'));
  }
});
test('invalid successful JSON gives safe response diagnostic',async()=>{
  const {data}=await capture(api(new Response('secret invalid json',{status:200})).get('private-order-ref'));
  assert.equal(data.kind,'invalid_json');assert.equal(data.status,200);assert.ok(!JSON.stringify(data).includes('secret invalid'));
});
test('unreadable error body preserves original HTTP status',async()=>{
  const body=new ReadableStream({start(c){c.error(Error('sensitive-body-error'));}});
  const {error,data}=await capture(api(new Response(body,{status:503})).get('private-order-ref'));
  assert.equal(error.status,503);assert.equal(data.responseFormat,'body_read_failed');assert.ok(!error.message.includes('sensitive-body-error'));
});
test('successful API result and request contract remain unchanged with no extra requests',async()=>{
  let count=0;const payment={paymentId:'p1',copyPaste:'pix',status:'pending'};
  const gateway=createZpay(credentials,async(url,options)=>{
    count++;assert.equal(url,'https://zpaysolution.com/api/v1/payments');assert.equal(options.redirect,'error');
    assert.equal(JSON.parse(options.body).idempotencyKey,order.reference);assert.equal(JSON.parse(options.body).amount,4.5);
    return Response.json(payment);
  });
  assert.deepEqual(await gateway.create(order),payment);assert.equal(count,1);
});

