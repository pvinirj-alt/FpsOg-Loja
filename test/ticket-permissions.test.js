'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PermissionOverwrites,OverwriteType,PermissionFlagsBits}=require('discord.js');
const {ticketPermissions,ticketErrorMessage}=require('../ticket-permissions');
const guildId='123456789012345678',staffId='223456789012345678',buyerId='323456789012345678',botId='423456789012345678';
function fixture(fetch=async id=>({id})) {
  return {id:guildId,roles:{everyone:{id:guildId},fetch,resolve:()=>assert.fail('must not infer types from cache')},
    client:{users:{resolve:()=>assert.fail('must not look for users in cache')}}};
}
test('explicit overwrite types resolve even with empty role and user caches',async()=>{
  let calls=0;const guild=fixture(async(id,opts)=>{calls++;assert.equal(id,staffId);assert.equal(opts.force,true);return {id};});
  const entries=await ticketPermissions({guild,buyerId,botId,staffRoleId:staffId});
  const resolved=entries.map(entry=>PermissionOverwrites.resolve(entry,guild));
  assert.deepEqual(resolved.map(e=>e.type),[OverwriteType.Role,OverwriteType.Member,OverwriteType.Role,OverwriteType.Member]);
  assert.equal(resolved[0].deny,PermissionFlagsBits.ViewChannel.toString());
  assert.equal(resolved[0].allow,'0');assert.equal(calls,1);
  assert.deepEqual(resolved.map(e=>e.id),[guildId,buyerId,staffId,botId]);
});
test('invalid staff configuration and everyone are rejected before role lookup',async()=>{
  const guild=fixture(async()=>assert.fail('invalid config must not fetch'));
  for(const staffRoleId of ['staff','<@&'+staffId+'>',guildId,'',undefined]){
    await assert.rejects(ticketPermissions({guild,buyerId,botId,staffRoleId}),e=>e.code==='TICKET_CONFIGURATION'&&e.userMessage.includes('STAFF_ROLE_ID'));
  }
});
test('deleted or absent role gets actionable configuration message',async()=>{
  for(const fetch of [async()=>null,async()=>{throw Object.assign(Error('Unknown Role'),{code:10011});}]){
    await assert.rejects(ticketPermissions({guild:fixture(fetch),buyerId,botId,staffRoleId:staffId}),e=>e.code==='TICKET_CONFIGURATION'&&e.message.includes('não existe'));
  }
});
test('temporary role fetch failure is not misreported as bad configuration',async()=>{
  const error=Object.assign(Error('Network unavailable'),{code:'ECONNRESET'});
  await assert.rejects(ticketPermissions({guild:fixture(async()=>{throw error;}),buyerId,botId,staffRoleId:staffId}),e=>e===error);
  assert.match(ticketErrorMessage(error,'validar_permissoes'),/não significa necessariamente/);
});
test('permission denial is separated from message/configuration failures',()=>{
  assert.match(ticketErrorMessage({code:50013},'enviar_mensagem'),/enviar a mensagem/);
  assert.match(ticketErrorMessage({code:50001},'criar_canal'),/criar o ticket/);
  assert.match(ticketErrorMessage({code:'InvalidType'},'criar_canal'),/logs do Railway/);
  assert.equal(ticketErrorMessage({code:'TICKET_CONFIGURATION',userMessage:'Corrija STAFF_ROLE_ID'},'validar_permissoes'),'Corrija STAFF_ROLE_ID');
});
