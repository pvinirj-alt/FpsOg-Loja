'use strict';
const {EmbedBuilder,ActionRowBuilder,ButtonBuilder,ButtonStyle,ModalBuilder,
  TextInputBuilder,TextInputStyle,MessageFlags,AttachmentBuilder}=require('discord.js');
const QRCode=require('qrcode');
const {getPlan,formatBRL}=require('./plans');
const {createStore}=require('./commerce-store');
const {createZpay,verifyPaid}=require('./zpay');
const {createVault}=require('./key-vault');
const {nowSec}=require('./fulfillment');
const path=require('node:path');

function createShop({cfg,db,client,license,isStaff,deliverToBuyer,sendLog,vault: suppliedVault,gateway: suppliedGateway}) {
  const store=createStore(db.raw);
  const gateway=suppliedGateway===undefined ? createZpay(cfg.zpay || {}) : suppliedGateway;
  let vault=suppliedVault;
  const getVault=()=>vault || (vault=createVault(cfg.dbFile));
  const busy=new Set(), nextCheck=new Map(), failures=new Map();
  const button=(id,action,label,style=ButtonStyle.Secondary)=>new ButtonBuilder()
    .setCustomId(`shop:${action}:${id}`).setLabel(label).setStyle(style);
  const row=(...buttons)=>new ActionRowBuilder().addComponents(...buttons);
  function payload(o) {
    const plan=getPlan(o.plan), cart=o.state==='cart';
    const embed=new EmbedBuilder().setColor(0x39d98a)
      .setTitle(`${cart?'Revisão do pedido':'Pagamento'} • #${o.id}`)
      .setDescription(`**${cfg.productName} — ${plan.label}**\n${o.quantity} key(s) • ${formatBRL(plan.priceCents)} por unidade\nDuração de cada key: ${plan.duration}`)
      .addFields({name:'Subtotal',value:formatBRL(plan.priceCents*o.quantity),inline:true},
        {name:'Desconto',value:o.coupon?`${o.coupon} • −${formatBRL(o.discount_cents)}`:'Sem cupom',inline:true},
        {name:'Total à vista',value:`**${formatBRL(o.price_cents)}**`,inline:true})
      .setFooter({text:'FPS OG • Cada key tem sua própria ativação.'});
    const components=[];
    if(cart) {
      embed.addFields({name:'Que tal levar mais uma key?',value:'Adicione outra key do mesmo plano para usar depois ou presentear alguém. O total é atualizado antes de pagar.'},
        {name:'Próximo passo',value:`Revise a quantidade e aplique seu cupom antes de gerar o Pix.\nCarrinho válido até <t:${Math.floor(o.created_at+cfg.orderTtlMinutes*60)}:t>.`});
      if(cfg.panelImageUrl) embed.setImage(cfg.panelImageUrl);
      components.push(row(button(o.id,'checkout','Ir para o pagamento',ButtonStyle.Success),button(o.id,'quantity','Editar quantidade'),button(o.id,'more','+ Mais uma key').setDisabled(o.quantity>=5)));
      components.push(row(button(o.id,'coupon','Usar cupom'),button(o.id,'remove','Remover cupom').setDisabled(!o.coupon),button(o.id,'cancel','Cancelar',ButtonStyle.Danger)));
    } else if(o.state==='manual') {
      embed.addFields({name:'Pix manual',value:`Pague ${formatBRL(o.price_cents)} e envie o comprovante neste canal.\nFavorecido: ${cfg.pix.name || 'Consulte a equipe'}\nChave: ${cfg.pix.key}`});
      components.push(row(button(o.id,'approve','Aprovar pagamento (equipe)',ButtonStyle.Success)));
    } else if(o.state==='pending') {
      embed.addFields({name:'Pix gerado',value:'Use o botão abaixo para copiar o código ou ver o QR Code. A confirmação é automática; não precisa enviar comprovante.'});
      components.push(row(button(o.id,'pix','Pix Copia e Cola',ButtonStyle.Success),button(o.id,'check','Verificar pagamento')));
    } else if(o.state==='creating') {
      embed.addFields({name:'Consultando a cobrança',value:'Estamos aguardando a ZPay. Não faça outro pagamento. A mesma cobrança será recuperada automaticamente; se demorar, chame a equipe.'});
      components.push(row(button(o.id,'check','Verificar novamente')));
    } else if(o.state==='paid') {
      embed.addFields({name:'Pagamento confirmado',value:'Preparando suas keys. Se houver atraso, chame a equipe neste canal.'});
    } else {
      embed.addFields({name:'Situação',value:({delivered:'Keys entregues.',review:'Pagamento recebido. A entrega precisa de conferência da equipe.',expired:'Pix expirado. Abra um novo pedido.',failed:'Cobrança não concluída. Abra um novo pedido.',cancelled:'Carrinho cancelado.'})[o.state] || o.state});
    }
    const files=[];
    if(cart && !cfg.panelImageUrl) {
      embed.setImage('attachment://fpsog-external.png');
      files.push(new AttachmentBuilder(path.join(__dirname,'fpsog-external.png'),{name:'fpsog-external.png'}));
    }
    return {embeds:[embed],components,files,attachments:[],allowedMentions:{parse:[]}};
  }
  async function refresh(id) {
    const o=store.get(id);
    try { const c=await client.channels.fetch(o.channel_id), m=await c.messages.fetch(o.message_id); await m.edit(payload(o)); }
    catch { /* O monitor continua mesmo se a mensagem do carrinho foi removida. */ }
  }
  async function notify(o) {
    const keys=store.keys(o.id);
    const text=keys.map((k,i)=>`Key ${i+1} (licença ${k.license_id}): ${getVault().open(k.sealed_key)}`).join('\n');
    await deliverToBuyer({order:o,key:text,licenseId:keys.map(k=>k.license_id).join(', '),approvedBy:'ZPAY/LOJA'});
    store.notified(o.id,nowSec(),cfg.closeDelayMinutes*60);
    await sendLog(new EmbedBuilder().setTitle('Compra entregue').setColor(0x39d98a)
      .setDescription(`Pedido #${o.id} • <@${o.user_id}>\n${o.quantity} key(s) • ${formatBRL(o.price_cents)}\nLicenças: ${keys.map(k=>k.license_id).join(', ')}${o.coupon?'\nCupom: '+o.coupon:''}`));
  }
  async function fulfill(o) {
    // Grava cada posição antes de chamar o gerador, que não oferece idempotência.
    // Uma resposta incerta exige conferência humana; nunca emitir de novo às cegas.
    const v=getVault();
    for(let slot=1;slot<=o.quantity;slot++) {
      const existing=store.keys(o.id).find(k=>k.slot===slot);
      if(existing?.state==='ready') continue;
      if(existing || !store.claimSlot(o.id,slot)) throw Error('Uma key tem emissão incerta. Confira no gerador antes de resolver a entrega.');
      const issued=await license.issueKey(o.plan);
      if(!issued || issued.plan!==o.plan || !Number.isInteger(issued.id) || typeof issued.key!=='string' || !issued.key) throw Error('Resposta inválida do gerador.');
      store.saveKey(o.id,slot,issued,v.seal(issued.key));
    }
    store.complete(o.id,nowSec());
    await notify(store.get(o.id));
  }
  async function processOrder(id, initial=false) {
    if(busy.has(id)) return;
    if(!initial && (nextCheck.get(id)||0)>Date.now()) return;
    busy.add(id); nextCheck.set(id,Date.now()+30000);
    try {
      let o=store.get(id);
      if(o.state==='delivered'&&!o.notified) { await notify(o); return; }
      if(gateway && o.state==='creating') {
        let p;
        if(initial) p=await gateway.create(o);
        else {
          try { p=await gateway.get(o.reference); }
          catch(e) {
            if(e.status!==404 || nowSec()-o.updated_at<60) throw e;
            // Only a confirmed not-found allows replay with the SAME persistent reference.
            p=await gateway.create(o);
          }
        }
        store.payment(id,p); o=store.get(id); await refresh(id);
      }
      if(gateway && o.state==='pending') {
        const p=await gateway.get(o.payment_id);
        if(verifyPaid(p,o)) { store.paid(id,nowSec()); o=store.get(id); await refresh(id); }
        else if(['failed','expired'].includes(p.status)) {
          store.state(id,p.status,nowSec()); db.cancel(id,'expired',nowSec(),nowSec()+600);
          await refresh(id); return;
        }
      }
      if(o.state==='paid') {
        try { await fulfill(o); }
        catch(e) {
          if(store.get(id).state!=='delivered') {
            store.state(id,'review',nowSec());
            await refresh(id);
            await sendLog(new EmbedBuilder().setTitle('Conferir entrega').setDescription(`Pedido #${id}: pagamento recebido; verifique as licenças no gerador. Use /entrega para consultar e resolver.`));
          }
          throw e;
        }
      }
      failures.delete(id);
    } catch(e) {
      const count=(failures.get(id)||0)+1; failures.set(id,count);
      nextCheck.set(id,Date.now()+Math.min(300000,30000*2**Math.min(count,4)));
      console.warn(`Pedido #${id}: ${e.message}`);
    } finally { busy.delete(id); }
  }
  async function handle(i) {
    const [,action,raw]=i.customId.split(':'), id=Number(raw), o=store.get(id);
    const reply=content=>i.reply({content,flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}});
    if(!o || i.channelId!==o.channel_id) return reply('Pedido não encontrado neste canal.');
    if(i.user.id!==o.user_id && !(action==='approve'&&isStaff(i.member))) return reply('Só o dono do pedido pode usar este carrinho.');
    if(action==='approve'&&!isStaff(i.member)) return reply('Só a equipe pode aprovar o Pix manual.');
    if(o.status!=='pending') return reply('Este pedido já foi finalizado.');
    if(o.state==='cart' && nowSec()>=o.created_at+cfg.orderTtlMinutes*60) return reply('Carrinho expirado. Aguarde o fechamento e abra outro pedido.');
    if(['quantity','coupon'].includes(action)) {
      if(o.state!=='cart') return reply('O pagamento já foi iniciado; o carrinho está fechado para edição.');
      const input=new TextInputBuilder().setCustomId('value').setStyle(TextInputStyle.Short).setRequired(true)
        .setLabel(action==='quantity'?'Quantidade de keys (1 a 5)':'Código do cupom')
        .setMaxLength(action==='quantity'?1:24);
      if(action==='quantity') input.setValue(String(o.quantity));
      return i.showModal(new ModalBuilder().setCustomId(`shop:${action}-submit:${id}`)
        .setTitle(action==='quantity'?'Editar quantidade':'Aplicar cupom').addComponents(row(input)));
    }
    await i.deferReply({flags:MessageFlags.Ephemeral});
    try {
      if(action==='pix') {
        if(!o.copy_paste || o.state!=='pending') throw Error('Não há Pix pendente neste pedido.');
        const qr=await QRCode.toBuffer(o.copy_paste,{width:400,margin:2});
        return i.editReply({content:o.copy_paste,files:[new AttachmentBuilder(qr,{name:'pix.png'})]});
      }
      if(action==='more') store.edit(id,{quantity:o.quantity+1},nowSec());
      else if(action==='quantity-submit') {
        const value=i.fields.getTextInputValue('value').trim();
        if(!/^[1-5]$/.test(value)) throw Error('Escolha de 1 a 5 keys.');
        store.edit(id,{quantity:Number(value)},nowSec());
      }
      else if(action==='coupon-submit') store.edit(id,{coupon:i.fields.getTextInputValue('value').trim().toUpperCase()},nowSec());
      else if(action==='remove') store.edit(id,{coupon:null},nowSec());
      else if(action==='cancel') {
        if(o.state!=='cart') throw Error('O Pix já foi iniciado. Aguarde a confirmação ou a expiração; cancelar o canal não cancela a cobrança.');
        db.cancel(id,'cancelled',nowSec(),nowSec()+5); store.state(id,'cancelled',nowSec());
      }
      else if(action==='checkout') {
        if(!gateway&&!cfg.pix.key) throw Error('Pagamento indisponível. Chame a equipe para configurar a ZPay.');
        store.checkout(id,nowSec(),Boolean(gateway)); await refresh(id);
        if(gateway) await processOrder(id,true);
      }
      else if(action==='approve') {
        if(o.state!=='manual' || o.payment_id) throw Error('A ZPay confirma este pagamento automaticamente.');
        store.paid(id,nowSec()); await processOrder(id,true);
      }
      else if(action==='check') await processOrder(id);
      await refresh(id);
      const state=store.get(id).state;
      const message=state==='pending'?'Pix pronto! Use “Pix Copia e Cola” no pedido.':state==='creating'?'Aguardando a ZPay; vamos recuperar a mesma cobrança.':state==='delivered'?'Compra confirmada! Confira suas keys.':state==='review'?'Pagamento recebido. A equipe precisa conferir a entrega.':'Pedido atualizado. Confira o resumo no canal.';
      return i.editReply({content:message,allowedMentions:{parse:[]}});
    } catch(e) { return i.editReply({content:e.message,allowedMentions:{parse:[]}}); }
  }
  async function couponCommand(i) {
    if(!isStaff(i.member)) return i.reply({content:'Comando exclusivo da equipe.',flags:MessageFlags.Ephemeral});
    const sub=i.options.getSubcommand();
    try {
      let content;
      if(sub==='criar') {
        const code=i.options.getString('codigo',true).trim().toUpperCase();
        store.coupon({code,percent:i.options.getInteger('percentual',true),minCents:i.options.getInteger('minimo_centavos')||0,
          maxUses:i.options.getInteger('usos',true),expiresAt:nowSec()+i.options.getInteger('dias',true)*86400});
        content=`Cupom ${code} criado. Não acumula com outro cupom.`;
      } else if(sub==='desativar') content=store.disable(i.options.getString('codigo',true).trim().toUpperCase())?'Cupom desativado. Cobranças já geradas mantêm o desconto.':'Cupom não encontrado.';
      else content=store.coupons().map(c=>`**${c.code}** • ${c.percent}% • mínimo ${formatBRL(c.min_cents)} • ${c.max_uses===2147483647?'sem limite de usos':'limite '+c.max_uses} • ${c.expires_at?'até <t:'+c.expires_at+':d>':'sem vencimento'} • ${c.active?'ativo':'desativado'}`).join('\n')||'Nenhum cupom criado.';
      return i.reply({content,flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}});
    } catch(e) { return i.reply({content:e.code?.startsWith('ERR_SQLITE')?'Código já existente ou dados inválidos.':e.message,flags:MessageFlags.Ephemeral}); }
  }
  async function deliveryCommand(i) {
    if(!isStaff(i.member)) return i.reply({content:'Comando exclusivo da equipe.',flags:MessageFlags.Ephemeral});
    const id=i.options.getInteger('pedido',true),o=store.get(id);
    if(!o) return i.reply({content:'Pedido não encontrado.',flags:MessageFlags.Ephemeral});
    if(i.options.getSubcommand()==='consultar') {
      const keys=store.keys(id);
      return i.reply({content:`Pedido #${id} • ${o.state} • ${o.quantity} key(s)\n`+ (keys.map(k=>`Posição ${k.slot}: ${k.state} • licença ${k.license_id||'incerta'}`).join('\n')||'Nenhuma licença emitida.'),flags:MessageFlags.Ephemeral});
    }
    if(o.state!=='review') return i.reply({content:'Este pedido não está aguardando conferência.',flags:MessageFlags.Ephemeral});
    const slot=i.options.getInteger('posicao',true), existing=store.keys(id).find(k=>k.slot===slot);
    if(existing?.state!=='issuing') return i.reply({content:'Esta posição não está com emissão incerta.',flags:MessageFlags.Ephemeral});
    // Staff explicitly supplies a verified replacement/existing license, never reissues silently.
    const licenseId=i.options.getInteger('licenca',true), key=i.options.getString('key',true);
    store.saveKey(id,slot,{id:licenseId},getVault().seal(key));
    store.state(id,'paid',nowSec());
    await i.deferReply({flags:MessageFlags.Ephemeral});
    await processOrder(id,true);
    return i.editReply('Licença registrada e entrega retomada. Use /entrega consultar para conferir.');
  }
  return {store,payload,handle,couponCommand,deliveryCommand,processOrder,
    async sweep() {
      for(const o of store.active()) await processOrder(o.id);
      for(const o of store.reminders(nowSec(),(cfg.reminderMinutes||5)*60)) {
        if(['cart','manual'].includes(o.state) && nowSec()>=o.created_at+cfg.orderTtlMinutes*60) continue;
        if(o.state==='pending') {
          // Confirmar estado atual antes do lembrete; falha na API não permite presumir falta de pagamento.
          if(!gateway || busy.has(o.id)) continue;
          try { const p=await gateway.get(o.payment_id); if(p.status!=='pending') continue; }
          catch { continue; }
        }
        const current=store.get(o.id);
        if(current.status!=='pending' || current.state!==o.state || !store.claimReminder(o.id)) continue;
        try {
          const user=await client.users.fetch(o.user_id);
          const latest=store.get(o.id);
          if(latest.status!=='pending' || latest.state!==o.state) continue;
          await user.send({embeds:[new EmbedBuilder().setColor(0xf4c542).setTitle('🛍️ Lembrete de pedido')
            .setDescription(`Você ainda não finalizou sua compra na **${cfg.productName}**.\nSeu pedido #${o.id} tem ${o.quantity} key(s), no total de **${formatBRL(o.price_cents)}**.\nClique abaixo para voltar ao carrinho. Se acabou de pagar, aguarde a confirmação.`)],
            components:[row(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Voltar ao carrinho')
              .setURL(`https://discord.com/channels/${cfg.guildId}/${o.channel_id}`))],allowedMentions:{parse:[]}});
        } catch { console.warn(`Lembrete #${o.id}: privado indisponível; não será reenviado.`); }
      }
    },
    protected(id) { const o=store.get(id); return o && !['cart','manual'].includes(o.state); },
  };
}
module.exports={createShop};
