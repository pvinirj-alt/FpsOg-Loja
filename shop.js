'use strict';
const {EmbedBuilder,ActionRowBuilder,ButtonBuilder,ButtonStyle,ModalBuilder,
  TextInputBuilder,TextInputStyle,MessageFlags,AttachmentBuilder}=require('discord.js');
const QRCode=require('qrcode');
const {getPlan,formatBRL}=require('./plans');
const {createStore}=require('./commerce-store');
const {createZpay}=require('./zpay');
const {createWebhookInbox}=require('./webhook-inbox');
const {createVault}=require('./key-vault');
const {nowSec}=require('./fulfillment');
const path=require('node:path');
const {createEmojiStyle}=require('./emoji-style');

function createShop({cfg,db,client,license,isStaff,deliverToBuyer,sendLog,vault: suppliedVault,gateway: suppliedGateway,emojiStyle: suppliedEmojiStyle}) {
  const store=createStore(db.raw);
  const inbox=createWebhookInbox(db.raw,store);
  const emoji=suppliedEmojiStyle || createEmojiStyle(client,cfg.guildId);
  const buttonIcons={checkout:'pix',quantity:'settings',more:'key',coupon:'coupon',cancel:'cancel',approve:'success',pix:'pix',check:'refresh'};
  const gateway=suppliedGateway===undefined ? createZpay(cfg.zpay || {}) : suppliedGateway;
  let vault=suppliedVault;
  const getVault=()=>vault || (vault=createVault(cfg.dbFile));
  const busy=new Set(), nextCheck=new Map();
  const retrySeconds=[15,30,60,120,300];
  const reviewAfter=600;
  const button=(id,action,label,style=ButtonStyle.Secondary)=>emoji.button(new ButtonBuilder()
    .setCustomId(`shop:${action}:${id}`).setLabel(label).setStyle(style),buttonIcons[action]);
  const row=(...buttons)=>new ActionRowBuilder().addComponents(...buttons);
  function payload(o) {
    const plan=getPlan(o.plan), cart=o.state==='cart';
    if(!o.cancel_requested && ['pending','paid','delivered','review'].includes(o.state)) {
      const waiting=o.state==='pending';
      const color=waiting || o.state==='review' ? 0xf0b232 : 0x248046;
      const number=String(o.id).padStart(3,'0');
      const lines=[
        emoji.text('product','**'+cfg.productName+' — '+plan.label+'**'),
        emoji.text('key','Quantidade: '+o.quantity+(o.quantity===1?' key':' keys')),
        ...(o.discount_cents ? [emoji.text('coupon','Desconto: −'+formatBRL(o.discount_cents)+(o.coupon?' ('+o.coupon+')':''))] : []),
        emoji.text('wallet','**Total: '+formatBRL(o.price_cents)+'**'),
      ];
      const summary=new EmbedBuilder().setColor(color)
        .setTitle(emoji.text(waiting?'pix':'success_green',(waiting?'Pagamento via Pix':'Pagamento confirmado')+' — #'+number))
        .setDescription(lines.join('\n'));
      const embeds=[summary],components=[];
      if(waiting) {
        if(o.copy_paste) {
          const details=new EmbedBuilder().setColor(color)
            .setDescription([emoji.text('pix','**Pix Copia e Cola**'),'\x60\x60\x60',o.copy_paste,'\x60\x60\x60',
              emoji.text('pending','**Aguardando pagamento**'),
              '*Após a confirmação, você receberá '+(o.quantity===1?'sua key':'suas keys')+' no privado.*'].join('\n'));
          embeds.push(details);
        } else summary.setFooter({text:'Aguardando o código da ZPay. Não faça outro pagamento.'});
        components.push(row(button(o.id,'check','Atualizar status'),button(o.id,'cancel','Cancelar pedido',ButtonStyle.Danger)));
      } else {
        summary.setFooter({text:o.state==='review'?'A equipe precisa conferir a entrega.':o.state==='delivered'?'Pagamento recebido. Confira a entrega no privado ou neste ticket.':'Preparando sua entrega…'});
      }
      return {embeds,components,files:[],attachments:[],allowedMentions:{parse:[]}};
    }
    const color=['failed','expired','cancelled'].includes(o.state)?0xda373c:o.state==='payment_review'||o.cancel_requested?0xf0b232:o.state==='paid'||o.state==='delivered'?0x248046:0xffffff;
    const statusIcon=cart?'cart':o.state==='cancelled'?'cancel_red':o.state==='failed'||o.state==='expired'?'warning_yellow':o.state==='paid'||o.state==='delivered'?'success_green':o.state==='payment_review'||o.failure_count||o.cancel_requested?'warning_yellow':'pix';
    const embed=new EmbedBuilder().setColor(color)
      .setTitle(emoji.text(statusIcon,`${cart?'Resumo do pedido':o.state==='cancelled'?'Pedido cancelado':'Pagamento'} • #${o.id}`))
      .setDescription(`**${cfg.productName} — ${plan.label}**\n${o.quantity} key(s) • ${formatBRL(plan.priceCents)} por unidade\nDuração de cada key: ${plan.duration}`)
      .addFields({name:emoji.text('wallet','Subtotal'),value:formatBRL(plan.priceCents*o.quantity),inline:true},
        {name:emoji.text('coupon','Desconto'),value:o.coupon?`${o.coupon} • −${formatBRL(o.discount_cents)}`:'Sem cupom',inline:true},
        {name:emoji.text('pix','Total à vista'),value:`**${formatBRL(o.price_cents)}**`,inline:true})
      .setFooter({text:'FPS OG • Cada key tem sua própria ativação.'});
    const components=[];
    if(cart) {
      embed.addFields({name:emoji.text('secure','Pagamento'),value:`Confira o total antes de gerar o Pix.\nCarrinho expira <t:${Math.floor(o.created_at+cfg.orderTtlMinutes*60)}:R>.`});
      if(cfg.panelImageUrl) embed.setImage(cfg.panelImageUrl);
      components.push(row(button(o.id,'checkout','Pagar via Pix',ButtonStyle.Success),button(o.id,'quantity','Editar quantidade'),button(o.id,'more','+ Mais uma key').setDisabled(o.quantity>=5)));
      components.push(row(button(o.id,'coupon','Aplicar cupom'),button(o.id,'cancel','Cancelar',ButtonStyle.Danger)));
    } else if(o.state==='manual') {
      embed.addFields({name:emoji.text('pix','Pix manual'),value:`Pague ${formatBRL(o.price_cents)} e envie o comprovante neste canal.\nFavorecido: ${cfg.pix.name || 'Consulte a equipe'}\nChave: ${cfg.pix.key}`});
      components.push(row(button(o.id,'approve','Aprovar pagamento (equipe)',ButtonStyle.Success),button(o.id,'cancel','Cancelar pedido',ButtonStyle.Danger)));
    } else if(o.state==='pending') {
      embed.addFields({name:emoji.text(o.cancel_requested?'warning_yellow':'pix',o.cancel_requested?'Cancelamento solicitado':'Pix gerado'),value:o.cancel_requested?'Aguardando a confirmação ou expiração da cobrança. Não efetue outro pagamento.':'Escaneie o QR Code ou copie o código Pix acima. A confirmação é automática.'});
      components.push(o.cancel_requested?row(button(o.id,'check','Atualizar status')):row(button(o.id,'check','Atualizar status'),button(o.id,'cancel','Cancelar pedido',ButtonStyle.Danger)));
    } else if(o.state==='creating') {
      embed.addFields({name:emoji.text(o.cancel_requested||o.failure_count?'warning_yellow':'pending',o.cancel_requested?'Cancelamento solicitado':o.failure_count?'Instabilidade no pagamento':'Gerando cobrança'),value:o.cancel_requested?'Aguardando aviso da ZPay. Não faça outro pagamento.':o.failure_count?'A criação não foi confirmada. Aguardando aviso da ZPay ou conferência da equipe. Não pague novamente.':'Estamos gerando o Pix. A confirmação chegará automaticamente.'});
      components.push(o.cancel_requested?row(button(o.id,'check','Atualizar status')):row(button(o.id,'check','Atualizar status'),button(o.id,'cancel','Cancelar pedido',ButtonStyle.Danger)));
    } else if(o.state==='payment_review') {
      embed.addFields({name:emoji.text('warning_yellow','Pagamento em conferência'),value:'Não foi possível confirmar a situação com a ZPay. Não faça outro pagamento. A equipe precisa conferir o pedido antes de liberá-lo.'});
      if(!o.cancel_requested) components.push(row(button(o.id,'cancel','Solicitar cancelamento',ButtonStyle.Danger)));
    } else if(o.state==='paid') {
      embed.addFields({name:emoji.text('success_green','Pagamento confirmado'),value:'Preparando suas keys. Se houver atraso, chame a equipe neste canal.'});
    } else {
      embed.addFields({name:emoji.text(o.state==='cancelled'?'cancel_red':o.state==='delivered'?'success_green':'warning_yellow','Situação'),value:({delivered:'Keys entregues.',review:'Pagamento recebido. A entrega precisa de conferência da equipe.',expired:'Pix expirado. Abra um novo pedido.',failed:'Cobrança não concluída. Abra um novo pedido.',cancelled:o.reference?'Pedido cancelado. Não pague o Pix anterior. Se já pagou, abra um ticket e informe o número do pedido.':'Pedido cancelado. Este canal será fechado.'})[o.state] || o.state});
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
    if(!o || !o.channel_id || o.channel_deleted || !o.message_id) return;
    try {
      const channel=await client.channels.fetch(o.channel_id);
      const message=await channel.messages.fetch(o.message_id);
      const current=store.get(id);
      if(!current) return false;
      const view=payload(current);
      view.content=null;
      if(current.state==='pending' && !current.cancel_requested && current.status==='pending' && current.copy_paste) {
          const qr=await QRCode.toBuffer(current.copy_paste,{width:400,margin:4});
          const latest=store.get(id);
          if(!latest || latest.state!=='pending' || latest.cancel_requested || latest.status!=='pending') return false;
          view.files.push(new AttachmentBuilder(qr,{name:'pix.png'}));
          view.embeds[0].setImage('attachment://pix.png');
      }
      await message.edit(view);
      return true;
    } catch {
      console.warn('Não foi possível atualizar a mensagem do pedido #'+id);
      return false;
    }
  }
  async function deleteCancelledChannel(id) {
    const o=store.get(id);
    if(!o || o.state!=='cancelled' || o.status!=='cancelled' || !o.channel_id || o.channel_deleted) return;
    try {
      const channel=await client.channels.fetch(o.channel_id,{force:true});
      if(channel) await channel.delete('Pedido #'+id+' cancelado');
      db.markChannelDeleted(id);
    } catch(e) {
      if(Number(e.code)===10003) db.markChannelDeleted(id);
      else console.warn('Canal do pedido #'+id+' não excluído; a manutenção tentará novamente.');
    }
  }
  function cancelNow(id,actor) {
    if(!store.cancelLocal(id,nowSec(),actor)) return false;
    nextCheck.delete(id);
    const o=store.get(id);
    // Closing is independent of the payment API and its polling loop.
    if(o.channel_id && !o.channel_deleted) setTimeout(()=>deleteCancelledChannel(id).catch(e=>console.warn('Falha ao fechar pedido #'+id+': '+e.message)),10000);
    if(o.reference) {
      void sendLog(new EmbedBuilder().setColor(0xf0b232).setTitle(emoji.text('cancel_red','Pedido cancelado localmente'))
        .setDescription('Pedido #'+id+' • cliente <@'+o.user_id+'> • referência '+o.reference+' • ID ZPay '+(o.payment_id||'—')+' • Pix não cancelado na gateway; conferir se houver pagamento.')).catch(()=>{});
    }
    return true;
  }
  async function recordLate(id,p) {
    if(store.recordLatePayment(id,p) && p.status==='paid') {
      await sendLog(new EmbedBuilder().setColor(0xf0b232).setTitle(emoji.text('warning_yellow','Pagamento recebido após cancelamento')).setDescription('Pedido #'+id+' • conferir pagamento pelo ID registrado e tratar via ticket. Nenhuma entrega automática.'));
    }
  }
  async function notify(o) {
    const keys=store.keys(o.id);
    const text=keys.map((k,i)=>`Key ${i+1} (licença ${k.license_id}): ${getVault().open(k.sealed_key)}`).join('\n');
    await deliverToBuyer({order:o,key:text,licenseId:keys.map(k=>k.license_id).join(', '),approvedBy:'ZPAY/LOJA'});
    store.notified(o.id,nowSec(),cfg.closeDelayMinutes*60);
    await sendLog(new EmbedBuilder().setTitle(emoji.text('success_green','Compra entregue')).setColor(0x39d98a)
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
    await refresh(o.id);
    await notify(store.get(o.id));
  }
  async function processOrder(id, initial=false) {
    if(busy.has(id)) return;
    const before=store.get(id);
    if(!before || before.state==='payment_review' || before.state==='cancelled' || (before.cancel_requested && before.state!=='paid')) return;
    if(!initial && ((nextCheck.get(id)||0)>Date.now() || before.next_check_at>nowSec())) return;
    busy.add(id); nextCheck.set(id,Date.now()+30000);
    try {
      let o=store.get(id);
      if(o.state==='delivered'&&!o.notified) { await notify(o); return; }
      if(gateway && o.state==='creating') {
        if(initial && !o.cancel_requested && store.beginCreate(id)) {
          const p=await gateway.create(o);
          if(store.get(id)?.state==='cancelled') { await recordLate(id,p); return; }
          store.payment(id,p); o=store.get(id); await refresh(id);
        } else if(nowSec()-(o.payment_updated_at||o.created_at)>=reviewAfter) {
          throw Object.assign(Error('Aguardando webhook ou conferência no painel'),{pause:true});
        }
      }
      // No GET /payments: pending payments wait for authenticated webhook events.
      if(o.state==='paid') {
        try { await fulfill(o); }
        catch(e) {
          if(store.get(id).state!=='delivered') {
            store.state(id,'review',nowSec());
            await refresh(id);
            await sendLog(new EmbedBuilder().setTitle(emoji.text('support','Conferir entrega')).setDescription(`Pedido #${id}: pagamento recebido; verifique as licenças no gerador. Use /entrega para consultar e resolver.`));
          }
          throw e;
        }
      }
      if(store.get(id)?.state!=='cancelled') store.clearFailures(id);
    } catch(e) {
      const current=store.get(id);
      const count=(current?.failure_count||0)+1;
      const pause=Boolean(e.pause || [401,403].includes(e.status) || count>retrySeconds.length);
      const wait=retrySeconds[Math.min(count-1,retrySeconds.length-1)];
      nextCheck.set(id,Date.now()+wait*1000);
      if(current && ['creating','pending'].includes(current.state)) {
        // Persist only sanitized errors, never credentials or raw gateway bodies.
        const note=e.status?'ZPay HTTP '+e.status:e.pause?'Conferência necessária':'Falha de comunicação ou resposta inválida';
        store.paymentFailure(id,count,nowSec()+wait,pause,note);
        await refresh(id);
        if(pause) await sendLog(new EmbedBuilder().setColor(0xf0b232).setTitle(emoji.text('warning_yellow','Pagamento precisa de conferência')).setDescription('Pedido #'+id+' • '+note+' • use /pagamento consultar ou retomar.'));
      }
      console.warn('Pedido #'+id+': '+(e.diagnostic || (e.status?'ZPay HTTP '+e.status:current && ['creating','pending'].includes(current.state)?'Falha de comunicação ou resposta inválida':e.message)));
    } finally { busy.delete(id); }
  }
  async function handle(i) {
    const [,action,raw]=i.customId.split(':'), id=Number(raw);
    let o=store.get(id);
    const reply=content=>i.reply({content,flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}});
    if(!o || i.channelId!==o.channel_id) return reply('Pedido não encontrado neste canal.');
    if(i.user.id!==o.user_id && !(action==='approve'&&isStaff(i.member))) return reply('Só o dono do pedido pode usar este carrinho.');
    if(action==='approve'&&!isStaff(i.member)) return reply('Só a equipe pode aprovar o Pix manual.');
    if(o.status!=='pending') return reply('Este pedido já foi finalizado.');
    if(action!=='cancel' && o.state==='cart' && nowSec()>=o.created_at+cfg.orderTtlMinutes*60) return reply('Carrinho expirado. Aguarde o fechamento e abra outro pedido.');
    if(['quantity','coupon'].includes(action)) {
      if(o.state!=='cart') return reply('O pagamento já foi iniciado; o carrinho está fechado para edição.');
      const input=new TextInputBuilder().setCustomId('value').setStyle(TextInputStyle.Short).setRequired(action==='quantity')
        .setLabel(action==='quantity'?'Quantidade de keys (1 a 5)':'Código do cupom')
        .setMaxLength(action==='quantity'?1:24);
      if(action==='quantity') input.setValue(String(o.quantity));
      if(action==='coupon') { input.setPlaceholder('Deixe vazio para retirar o cupom'); if(o.coupon) input.setValue(o.coupon); }
      return i.showModal(new ModalBuilder().setCustomId(`shop:${action}-submit:${id}`)
        .setTitle(action==='quantity'?'Editar quantidade':'Aplicar cupom').addComponents(row(input)));
    }
    await i.deferReply({flags:MessageFlags.Ephemeral});
    try {
      o=store.get(id);
      if(!o || o.status!=='pending') return i.editReply({content:'Este pedido já foi finalizado.'});
      if(action==='more') store.edit(id,{quantity:o.quantity+1},nowSec());
      else if(action==='quantity-submit') {
        const value=i.fields.getTextInputValue('value').trim();
        if(!/^[1-5]$/.test(value)) throw Error('Escolha de 1 a 5 keys.');
        store.edit(id,{quantity:Number(value)},nowSec());
      }
      else if(action==='coupon-submit') store.edit(id,{coupon:i.fields.getTextInputValue('value').trim().toUpperCase()},nowSec());
      else if(action==='remove') store.edit(id,{coupon:null},nowSec());
      else if(action==='cancel') {
        if(!cancelNow(id,i.user.id)) throw Error('Pagamento já confirmado ou pedido finalizado. Abra um ticket se precisar de ajuda.');
        await i.editReply({content:'Pedido #'+id+' cancelado. O canal será fechado. Não pague o Pix anterior; se já pagou, abra um ticket.',allowedMentions:{parse:[]}});
        await refresh(id);
        return;
      }
      else if(action==='checkout') {
        if(gateway && (!cfg.zpay?.webhookSecret || cfg.zpay.webhookSecret.length<16)) throw Error('Pagamento indisponível: a equipe precisa configurar a confirmação automática.');
        if(!gateway&&!cfg.pix.key) throw Error('Pagamento indisponível. Chame a equipe para configurar a ZPay.');
        store.checkout(id,nowSec(),Boolean(gateway)); await refresh(id);
        if(gateway) await processOrder(id,true);
      }
      else if(action==='approve') {
        if(o.state!=='manual' || o.payment_id) throw Error('A ZPay confirma este pagamento automaticamente.');
        store.paid(id,nowSec()); await processOrder(id,true);
      }
      else if(action==='check') await processOrder(id);
      const updated=await refresh(id);
      const state=store.get(id).state;
      if(state==='pending' && ['checkout','pix','check'].includes(action)) {
        if(!updated) return i.editReply({content:'Não consegui exibir o Pix no ticket. Use Atualizar status ou chame a equipe.'});
        return i.deleteReply();
      }
      const latest=store.get(id);
      const message=state==='cancelled'?'Pedido cancelado. Não pague o Pix anterior; se já pagou, abra um ticket.':latest.cancel_requested && ['creating','pending','payment_review'].includes(state)?'Cancelamento solicitado. A cobrança precisa ser conferida antes do fechamento.':state==='payment_review'?'Pagamento em conferência. Não faça outro pagamento.':state==='pending'?'O Pix está no ticket.':state==='creating'?'Aguardando aviso da ZPay. Não faça outro pagamento.':state==='delivered'?'Compra confirmada! Confira suas keys.':state==='review'?'Pagamento recebido. A equipe precisa conferir a entrega.':'Pedido atualizado. Confira o resumo no canal.';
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
  async function channelMissing(order) {
    if(!order) return;
    db.markChannelDeleted(order.id);
    const o=store.get(order.id);
    if(!o || o.status!=='pending') return;
    cancelNow(o.id,'CANAL EXCLUÍDO');
  }
  async function paymentCommand(i) {
    if(!isStaff(i.member)) return i.reply({content:'Comando exclusivo da equipe.',flags:MessageFlags.Ephemeral});
    const id=i.options.getInteger('pedido',true), sub=i.options.getSubcommand(), o=store.get(id);
    const reply=content=>i.reply({content,flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}});
    if(!o) return reply('Pedido não encontrado.');
    if(sub==='consultar') return reply('Pedido #'+id+' • '+o.state+'\nReferência: '+(o.reference||'—')+'\nID ZPay: '+(o.payment_id||'—')+'\nFalhas: '+o.failure_count+' • '+(o.payment_note||'Sem alerta')+'\nCancelamento solicitado: '+(o.cancel_requested?'sim':'não'));
    if(busy.has(id)) return reply('Operação em andamento. Tente novamente.');
    if(sub==='retomar') {
      if(!gateway || o.status!=='pending' || !store.resumePayment(id,i.user.id,nowSec())) return reply('Só pagamentos em conferência podem ser retomados.');
      // Retomar apenas a espera do webhook; nunca reenviar a criação.
      nextCheck.delete(id);
      await i.deferReply({flags:MessageFlags.Ephemeral});
      await processOrder(id); await refresh(id);
      return i.editReply('Pedido #'+id+' • '+store.get(id).state);
    }
    if(sub==='encerrar') {
      if(o.state!=='payment_review' || o.payment_id || !i.options.getBoolean('confirmado',true)) return reply('Somente cobrança sem ID, em conferência, após verificar no painel que não existe Pix. Se houver ID, aguarde o webhook ou confira no painel.');
      if(!store.finishUnpaid(id,'cancelled',nowSec(),nowSec()+10,'Equipe confirmou ausência de cobrança no painel',i.user.id)) return reply('O estado do pedido mudou.');
      await refresh(id);
      await sendLog(new EmbedBuilder().setTitle(emoji.text('success','Pedido encerrado após conferência')).setDescription('Pedido #'+id+' • equipe '+i.user.id));
      return reply('Pedido encerrado. O histórico foi preservado.');
    }
    return reply('Ação inválida.');
  }
  function recoverCancellations() {
    for(const o of store.requestedCancellations()) {
      if(cancelNow(o.id,'RECUPERAÇÃO')) void refresh(o.id).catch(()=>{});
    }
  }
  return {store,payload,receiveWebhook:inbox.receive,handle,couponCommand,deliveryCommand,processOrder,paymentCommand,channelMissing,recoverCancellations,
    async sweep() {
      recoverCancellations();
      for(const event of inbox.pending()) {
        if(busy.has(event.order_id)) continue;
        const result=inbox.apply(event,nowSec());
        if(result?.orderId) {
          nextCheck.delete(result.orderId);
          await refresh(result.orderId);
          if(result.late) {
            console.warn('Webhook ZPay: pagamento recebido após encerramento do pedido #'+result.orderId+'; conferir no painel.');
            await sendLog(new EmbedBuilder().setTitle('Pagamento recebido após encerramento').setDescription('Pedido #'+result.orderId+' — conferir no painel e tratar via ticket. Sem entrega automática.'));
          }
        }
      }
      for(const o of store.active()) await processOrder(o.id);
      for(const o of store.reminders(nowSec(),(cfg.reminderMinutes||5)*60)) {
        if(['cart','manual'].includes(o.state) && nowSec()>=o.created_at+cfg.orderTtlMinutes*60) continue;
        if(o.state==='pending' && (!cfg.zpay?.webhookSecret || busy.has(o.id))) continue;
        const current=store.get(o.id);
        if(current.status!=='pending' || current.state!==o.state || !store.claimReminder(o.id)) continue;
        try {
          const user=await client.users.fetch(o.user_id);
          const latest=store.get(o.id);
          if(latest.status!=='pending' || latest.state!==o.state || latest.channel_deleted || latest.cancel_requested) continue;
          await user.send({embeds:[new EmbedBuilder().setColor(0xf4c542).setTitle('🛍️ Lembrete de pedido')
            .setDescription(`Ainda não recebemos a confirmação da sua compra na **${cfg.productName}**.\nSeu pedido #${o.id} tem ${o.quantity} key(s), no total de **${formatBRL(o.price_cents)}**.\nClique abaixo para voltar ao carrinho. Se acabou de pagar, aguarde a confirmação.`)],
            components:[row(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Voltar ao carrinho')
              .setURL(`https://discord.com/channels/${cfg.guildId}/${o.channel_id}`))],allowedMentions:{parse:[]}});
        } catch { console.warn(`Lembrete #${o.id}: privado indisponível; não será reenviado.`); }
      }
    },
    protected(id) { const o=store.get(id); return o && (!['cart','manual'].includes(o.state) || (o.state==='manual' && o.channel_deleted)); },
  };
}
module.exports={createShop};
