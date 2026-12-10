'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {openDb}=require('../db');
const {createBot}=require('../bot');
const guildId='123456789012345678',staffId='223456789012345678',buyerId='323456789012345678',botId='423456789012345678';
function setup(t,failAt) {
  const db=openDb(':memory:');t.after(()=>db.close());
  const replies=[],errors=[];let creates=0,deletes=0,sends=0;
  const original=console.error;console.error=(...args)=>errors.push(args);t.after(()=>{console.error=original;});
  const channel={id:'523456789012345678',send:async()=>{
    sends++;if(failAt==='send')throw Error('Cannot send message');return {id:'623456789012345678'};
  },delete:async()=>{deletes++;},toString:()=>'<#523456789012345678>'};
  const guild={id:guildId,roles:{everyone:{id:guildId},fetch:async()=>failAt==='role'?null:{id:staffId}},channels:{create:async()=>{
    creates++;if(failAt==='channel')throw Object.assign(Error('Missing Permissions'),{code:50013});return channel;
  }}};
  const client={user:{id:botId},guilds:{cache:new Map()},channels:{fetch:async()=>null}};
  const cfg={guildId,staffRoleId:staffId,productName:'FPS OG',pix:{},zpay:{},orderTtlMinutes:30,closeDelayMinutes:10};
  const bot=createBot({cfg,db,client,license:{}});
  const interaction={guildId,guild,user:{id:buyerId,username:'Buyer'},customId:'buy:select',values:['1d'],
    isButton:()=>false,isModalSubmit:()=>false,isChatInputCommand:()=>false,isStringSelectMenu:()=>true,
    deferReply:async()=>{},editReply:async p=>replies.push(p)};
  return {db,bot,interaction,replies,errors,counts:()=>({creates,deletes,sends})};
}
test('plan selection succeeds through permission fetch, channel creation and message',async t=>{
  const f=setup(t);await f.bot.handleInteraction(f.interaction);
  assert.match(f.replies.at(-1),/Carrinho criado/);assert.equal(f.errors.length,0);
  assert.deepEqual(f.counts(),{creates:1,sends:1,deletes:0});assert.equal(f.db.getOpenOrderByUser(buyerId).status,'pending');
});
test('role validation failure reports stage and cancels order without ReferenceError',async t=>{
  const f=setup(t,'role');await f.bot.handleInteraction(f.interaction);
  assert.match(f.replies.at(-1),/STAFF_ROLE_ID/);assert.match(f.errors[0][0],/validar_permissoes/);
  assert.equal(f.db.getOrder(1).status,'cancelled');assert.equal(f.counts().creates,0);
});
test('channel failure reaches error handler and cancels order',async t=>{
  const f=setup(t,'channel');await f.bot.handleInteraction(f.interaction);
  assert.match(f.replies.at(-1),/Discord recusou/);assert.match(f.errors[0][0],/criar_canal/);
  assert.equal(f.db.getOrder(1).status,'cancelled');assert.equal(f.counts().sends,0);
});
test('message failure cleans up channel and reports correct stage',async t=>{
  const f=setup(t,'send');await f.bot.handleInteraction(f.interaction);
  assert.match(f.replies.at(-1),/logs do Railway/);assert.match(f.errors[0][0],/enviar_mensagem/);
  assert.equal(f.db.getOrder(1).status,'cancelled');assert.equal(f.counts().deletes,1);
});
