const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { formatBRL } = require('./plans');

function createAdmin({ db, license, fmtPlan, sendLog }) {
  // One in-flight revocation per ID. The server operation itself is idempotent.
  const revoking = new Set();
  function history(i, page, customer, since) {
    const rows = db.sales.all(customer, since, 9, page * 8);
    const lines = rows.slice(0, 8).map(o =>
      `**#${o.id}** · <@${o.user_id}> · ${fmtPlan(o)} · ${formatBRL(o.price_cents)}\n<t:${o.paid_at || o.created_at}:d> · Licença ${o.license_id ?? 'sem ID'}${o.revoked_at ? ' · Revogada' : ''}`);
    const row = new ActionRowBuilder();
    for (const [name, next, disabled] of [['Anterior', page-1, page===0], ['Próxima', page+1, rows.length<=8]]) {
      row.addComponents(new ButtonBuilder().setLabel(name).setStyle(ButtonStyle.Secondary)
        .setCustomId(`sales:${next}:${customer || '-'}:${since}`).setDisabled(disabled));
    }
    const payload = { embeds: [new EmbedBuilder().setTitle('Histórico de compras')
      .setDescription(lines.join('\n\n') || 'Nenhuma compra encontrada.')
      .setFooter({text: `Página ${page+1}`})], components: [row] };
    return i.isButton() ? i.update(payload) : i.reply({...payload, ephemeral:true});
  }

  async function revoke(i) {
    const orderId = i.options.getInteger('pedido');
    const direct = i.options.getInteger('id');
    if (Boolean(orderId) === Boolean(direct)) return i.reply({content:'Informe o pedido ou o ID da licença.', ephemeral:true});
    const order = orderId ? db.getOrder(orderId) : db.byLicense.get(direct) || db.raw.prepare('SELECT o.* FROM orders o JOIN order_keys k ON k.order_id=o.id WHERE k.license_id=?').get(direct);
    if (orderId) {
      const keys = db.raw.prepare('SELECT license_id FROM order_keys WHERE order_id=? AND license_id IS NOT NULL').all(orderId);
      if (keys.length > 1) return i.reply({content:`Este pedido tem várias licenças: ${keys.map(k=>k.license_id).join(', ')}. Use /revogar id: para escolher uma licença.`,ephemeral:true});
    }
    const id = direct || order?.license_id;
    if (!id) return i.reply({content:'Pedido sem licença vinculada ou inexistente.', ephemeral:true});
    const reason = i.options.getString('motivo') || 'Sem motivo informado';
    const action = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('confirm-revoke')
      .setLabel('Confirmar revogação').setStyle(ButtonStyle.Danger));
    const msg = await i.reply({content:`Revogar a licença **${id}**${order ? ` do pedido #${order.id} (<@${order.user_id}> · ${fmtPlan(order)})` : ''}?\nMotivo: ${reason}`,
      components:[action], ephemeral:true, fetchReply:true, allowedMentions:{parse:[]}});
    let click;
    try { click = await msg.awaitMessageComponent({filter:b=>b.user.id===i.user.id && b.customId==='confirm-revoke', time:60000}); }
    catch { return i.editReply({content:'Confirmação expirada.', components:[]}); }
    await click.deferUpdate();
    if (revoking.has(id)) return i.editReply({content:'Revogação em andamento. Aguarde a confirmação.',components:[]});
    revoking.add(id);
    try {
      // Preserve prior audit records; a failed request never permanently blocks a retry.
      db.claimRevoke.run(id,i.user.id,reason);
      try { await license.revokeLicense(id); }
      catch { /* A timeout can occur after the server has committed the revocation. */ }
      let result;
      try { result = await license.getStatus(id); }
      catch {
        return i.editReply({content:'Revogação NÃO confirmada: gerador indisponível. Execute /revogar novamente para tentar e conferir. Não considere a licença bloqueada.',components:[]});
      }
      if (!result.license) {
        return i.editReply({content:'Licença não encontrada no gerador consultado. Revogação não confirmada; confira o serviço correto.',components:[]});
      }
      if (result.license.revoked!==1) {
        return i.editReply({content:'Revogação NÃO confirmada: a licença ainda não está revogada no gerador. Tente /revogar novamente.',components:[]});
      }
      db.finishRevoke.run(Math.floor(Date.now()/1000),id);
      await i.editReply({content:`Licença ${id} revogada. Status confirmado no gerador.`,components:[]});
      await sendLog(new EmbedBuilder().setTitle('Licença revogada • confirmada').setDescription(`Licença ${id} · <@${i.user.id}>\n${reason}`));
    } finally { revoking.delete(id); }
  }
  return {history,revoke};
}
module.exports = {createAdmin};
