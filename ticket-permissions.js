'use strict';
const {OverwriteType,PermissionFlagsBits}=require('discord.js');

function configurationError(message) {
  const error=new Error(message);
  error.code='TICKET_CONFIGURATION';
  error.userMessage=message;
  return error;
}
async function ticketPermissions({guild,buyerId,botId,staffRoleId}) {
  if(typeof staffRoleId!=='string'||!/^\d{17,20}$/.test(staffRoleId)) {
    throw configurationError('A equipe precisa corrigir STAFF_ROLE_ID no Railway: use o ID numérico de um cargo deste servidor.');
  }
  if(staffRoleId===guild.id || staffRoleId===guild.roles.everyone.id) {
    throw configurationError('STAFF_ROLE_ID não pode ser o cargo @everyone. Configure um cargo exclusivo da equipe.');
  }
  let staff;
  try { staff=await guild.roles.fetch(staffRoleId,{force:true}); }
  catch(error) {
    if(Number(error.code)===10011) throw configurationError('O cargo de equipe não existe neste servidor. Confira STAFF_ROLE_ID no Railway.');
    throw error;
  }
  if(!staff) throw configurationError('O cargo de equipe não existe neste servidor. Confira STAFF_ROLE_ID no Railway.');
  const allow=[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory,PermissionFlagsBits.AttachFiles,PermissionFlagsBits.EmbedLinks];
  // Explicit types avoid cache-based inference of a Role versus a User.
  return [
    {id:guild.roles.everyone.id,type:OverwriteType.Role,deny:[PermissionFlagsBits.ViewChannel]},
    {id:buyerId,type:OverwriteType.Member,allow},
    {id:staff.id,type:OverwriteType.Role,allow:[...allow,PermissionFlagsBits.ManageMessages]},
    {id:botId,type:OverwriteType.Member,allow:[...allow,PermissionFlagsBits.ManageChannels,PermissionFlagsBits.ManageMessages]},
  ];
}
function ticketErrorMessage(error,stage) {
  if(error.code==='TICKET_CONFIGURATION') return error.userMessage;
  if([50001,50013].includes(Number(error.code))) {
    return 'O Discord recusou uma permissão ao '+(stage==='enviar_mensagem'?'enviar a mensagem do pedido':'criar o ticket')+'. A equipe deve conferir as permissões do bot no servidor e na categoria.';
  }
  return 'Não foi possível abrir o pedido. A equipe deve conferir o erro nos logs do Railway; isso não significa necessariamente falta de permissão.';
}
module.exports={ticketPermissions,ticketErrorMessage};
