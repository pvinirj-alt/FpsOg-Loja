
'use strict';

const path = require('node:path');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
} = require('discord.js');

const { PLANS, getPlan, formatBRL } = require('./plans');
const { fulfill, nowSec } = require('./fulfillment');

const EPHEMERAL = MessageFlags.Ephemeral;
const BLACK = 0x010101;
const COLOR = { main: BLACK, ok: BLACK, warn: BLACK, off: BLACK };

const CANCEL_DELETE_SEC = 5;
const EXPIRED_DELETE_SEC = 60;
const FEEDBACK_CHANNEL_ID = '1561083129765306448';

// A imagem está na mesma pasta do bot.js.
const BANNER_PATH = path.join(__dirname, 'fpsog-external.png');
const BANNER_NAME = 'fpsog-external.png';

const STATUS_LABEL = {
  pending: 'aguardando',
  delivering: 'entregando',
  delivered: 'entregue',
  cancelled: 'cancelado',
  expired: 'expirado',
};

function bannerAttachment() {
  return new AttachmentBuilder(BANNER_PATH, {
    name: BANNER_NAME,
  });
}

function createBot({ client, cfg, db, license }) {
  const emoji=require('./emoji-style').createEmojiStyle(client,cfg.guildId);

  // ───────────── HELPERS ─────────────

  const isStaff = (member) =>
    Boolean(
      member &&
        (member.permissions?.has(PermissionFlagsBits.Administrator) ||
          member.roles?.cache?.has(cfg.staffRoleId))
    );

  const fmtPlan = (order) => {
    const plan = getPlan(order.plan);
    return plan
      ? `${cfg.productName} — ${plan.label}`
      : order.plan;
  };

  async function fetchChannel(id) {
    if (!id) return null;
    try {
      return await client.channels.fetch(id);
    } catch {
      return null;
    }
  }

  async function sendLog(embed, channelId = cfg.logChannelId) {
    if (!channelId) return;

    try {
      const channel = await client.channels.fetch(channelId);
      await channel.send({ embeds: [embed], allowedMentions:{parse:[]} });
    } catch (err) {
      console.warn('Erro no canal de logs:', err.message);
    }
  }

  async function removeOrderButtons(order, channel) {
    if (!order.message_id) return;

    try {
      const ch = channel || await fetchChannel(order.channel_id);
      const message = await ch?.messages.fetch(order.message_id);
      await message?.edit({ components: [] });
    } catch {
      // A mensagem pode já ter sido removida.
    }
  }

  // ───────────── PAINEL DE VENDAS ─────────────

  function panelPayload() {
    const embed = new EmbedBuilder()
      .setColor(COLOR.main)
      .setTitle("FpsOg' Community")
      .setDescription([
        "**AIM & SILENT**",
        "> Aimbot e Silent Aim configuráveis.",
        "",
        "**VISUAIS**",
        "> ESP com esqueleto, box, vida, nome, ID e distância.",
        "> Players, NPCs, cavalos e animais.",
        "> Cores, contorno e prévia personalizáveis.",
        "",
        "**PLAYER & WEAPONS**",
        "> Stamina infinita para jogador e cavalo.",
        "> God Mode com key configurável.",
        "> Infinite Ammo",
        "> No recharge",
        "",
        "**PAINEL**",
        "> Interface com animações suaves e configurações salvas.",
        "> StreamMode, Borderless Fix e teclas configuráveis.",
        "> Perfil com status e duração da key.",
        "",
        "**COMO COMPRAR**",
        "• Escolha seu plano no menu abaixo.",
        "• Revise a quantidade e aplique seu **cupom de desconto**.",
        "• Pague via **Pix** no canal privado.",
        "• Após a aprovação, receba sua **key no privado**.",
        "",
        "> O prazo começa na primeira ativação da key.",
      ].join('\n'))
      .setImage(`attachment://${BANNER_NAME}`);

    const files = [bannerAttachment()];

    const menu = new StringSelectMenuBuilder()
      .setCustomId('buy:select')
      .setPlaceholder('Clique aqui para ver as opções')
      .addOptions(
        PLANS.map((p) => ({
          label: `${cfg.productName} - ${p.label}`.slice(0, 100),
          description:
            `Preço: ${formatBRL(p.priceCents)} | Duração: ${p.duration}`.slice(0, 100),
          value: p.id,
        }))
      );

    return {
      embeds: [embed],
      components: [new ActionRowBuilder().addComponents(menu)],
      files,
    };
  }

  // ───────────── CANAL DO PEDIDO ─────────────

  function orderPayload(order, plan) {
    const cart = shop.store.get(order.id);
    if (cart) return shop.payload(cart);
    const expiresAt =
      order.created_at + cfg.orderTtlMinutes * 60;

    const pix = cfg.pix.key
      ? [
          `**Chave Pix (${cfg.pix.keyType}):**`,
          '```',
          cfg.pix.key,
          '```',
          cfg.pix.name
            ? `**Favorecido:** ${cfg.pix.name}`
            : '',
        ].filter(Boolean).join('\n')
      : '_Chave Pix ainda não configurada — aguarde a equipe enviar os dados de pagamento._';

    const embed = new EmbedBuilder()
      .setColor(COLOR.main)
      .setTitle(`Pedido #${order.id}`)
      .addFields(
        {
          name: 'Produto',
          value: `${cfg.productName} — ${plan.label}`,
          inline: true,
        },
        {
          name: 'Duração',
          value: plan.duration,
          inline: true,
        },
        {
          name: 'Valor',
          value: `**${formatBRL(order.price_cents)}**`,
          inline: true,
        },
        {
          name: 'Pagamento via Pix',
          value: pix,
        },
        {
          name: 'Como funciona',
          value: [
            '1. Faça o Pix no **valor exato**.',
            '2. Envie o **comprovante** aqui neste canal.',
            '3. Aguarde a equipe aprovar — a key chega no seu **privado**.',
            '',
            `Este pedido expira <t:${expiresAt}:R>.`,
          ].join('\n'),
        }
      );

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`order:approve:${order.id}`)
        .setLabel('Aprovar pagamento (equipe)')
        .setStyle(ButtonStyle.Success),

      new ButtonBuilder()
        .setCustomId(`order:cancel:${order.id}`)
        .setLabel('Cancelar pedido')
        .setStyle(ButtonStyle.Danger)
    );

    return {
      embeds: [embed],
      components: [row],
    };
  }

  // ───────────── MENSAGEM PRIVADA ─────────────

  function keyEmbed(order, key) {
    const plan = getPlan(order.plan);

    return new EmbedBuilder()
      .setColor(0x777777)
      .setTitle('Compra confirmada!')
      .setDescription(
        `Obrigado por comprar **FpsOg’ External — ${plan?.label ?? order.plan}**!`
      )
      .addFields(
        {
          name: 'Plano',
          value: plan?.label ?? order.plan,
          inline: false,
        },
        {
          name: 'Valor pago',
          value: formatBRL(order.price_cents),
          inline: false,
        },
        {
          name: 'Seu produto',
          value: key.length > 900 ? 'Suas keys estão no arquivo keys.txt anexado.' : `\`\`\`\n${key}\n\`\`\``,
          inline: false,
        },
        {
          name: 'ID da compra',
          value: `\`V-${order.id}\``,
          inline: false,
        },
        {
          name: 'Deixe seu feedback',
          value:
            `Gostou da experiência? Deixe sua avaliação em <#${FEEDBACK_CHANNEL_ID}>!`,
          inline: false,
        }
      )
      .setImage(`attachment://${BANNER_NAME}`)
      .setFooter({
        text: 'O tempo do plano começa na primeira ativação. Não compartilhe sua key.',
      });
  }

  function keyMessagePayload(order, key) {
    return {
      embeds: [keyEmbed(order, key)],
      files: [bannerAttachment(), ...(key.length>900 ? [new AttachmentBuilder(Buffer.from(key),{name:'keys.txt'})] : [])],
    };
  }

  // ───────────── CRIAÇÃO DO PEDIDO ─────────────

  async function onPlanSelected(interaction) {
    await interaction.deferReply({ flags: EPHEMERAL });

    const resetPanel = () =>
      interaction.message?.edit(panelPayload()).catch(() => {});

    const plan = getPlan(interaction.values[0]);

    if (!plan) {
      await interaction.editReply('Plano inválido. Tente novamente.');
      return resetPanel();
    }

    shop.recoverCancellations();
    let existing = db.getOpenOrderByUser(interaction.user.id);
    if(existing) {
      await checkOrderChannel(existing);
      existing=db.getOpenOrderByUser(interaction.user.id);
    }

    if (existing) {
      const where = existing.channel_id && !existing.channel_deleted
        ? `<#${existing.channel_id}>`
        : `pedido #${existing.id} (canal indisponível; procure a equipe para conferir a cobrança)`;

      await interaction.editReply(
        `Você já tem um pedido em andamento: ${where}. Conclua ou cancele antes de abrir outro.`
      );
      return resetPanel();
    }

    const { guild, user } = interaction;

    const orderId = db.createOrder({
      userId: user.id,
      userTag: user.tag ?? user.username,
      plan: plan.id,
      priceCents: plan.priceCents,
      now: nowSec(),
    });
    shop.store.create(orderId);

    let channel;

    try {
      const slug =
        user.username
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '')
          .slice(0, 20) || 'cliente';

      const allow = [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
      ];

      channel = await guild.channels.create({
        name: `pedido-${orderId}-${slug}`,
        type: ChannelType.GuildText,
        parent: cfg.ticketCategoryId || undefined,
        topic:
          `Pedido #${orderId} • ${user.tag ?? user.username} • ${plan.label}`,
        permissionOverwrites: [
          {
            id: guild.roles.everyone.id,
            deny: [PermissionFlagsBits.ViewChannel],
          },
          {
            id: user.id,
            allow,
          },
          {
            id: cfg.staffRoleId,
            allow: [
              ...allow,
              PermissionFlagsBits.ManageMessages,
            ],
          },
          {
            id: client.user.id,
            allow: [
              ...allow,
              PermissionFlagsBits.ManageChannels,
              PermissionFlagsBits.ManageMessages,
            ],
          },
        ],
      });

      const order = db.getOrder(orderId);

      const message = await channel.send({
        content: `<@${user.id}>`,
        ...orderPayload(order, plan),
      });

      db.setChannel(orderId, channel.id, message.id);

      await interaction.editReply(
        `Carrinho criado! Vá até ${channel} para revisar seu pedido e pagar.`
      );

    } catch (err) {
      console.error(`Falha ao criar o pedido #${orderId}:`, err);

      shop.store.finishUnpaid(orderId,'cancelled',nowSec(),nowSec(),'Falha ao criar canal');

      await channel?.delete('Falha ao criar pedido').catch(() => {});

      await interaction.editReply(
        'Não consegui criar o canal do pedido. Avise a equipe (o bot precisa da permissão **Gerenciar Canais**).'
      );
    }

    return resetPanel();
  }

  // ───────────── ENTREGA AUTOMÁTICA ─────────────

  async function deliverToBuyer({
    order,
    key,
    licenseId,
    approvedBy,
  }) {
    const channel = await fetchChannel(order.channel_id);

    await removeOrderButtons(order, channel);

    let dmOk = false;
    let channelOk = false;

    try {
      const user = await client.users.fetch(order.user_id);

      await user.send(keyMessagePayload(order, key));

      dmOk = true;
    } catch (err) {
      console.warn(
        `DM falhou para ${order.user_id} (pedido #${order.id}): ${err.message}`
      );
    }

    const closeMin = cfg.closeDelayMinutes;

    try {
      if (dmOk) {
        await channel?.send({
          content: `<@${order.user_id}>`,
          embeds: [
            new EmbedBuilder()
              .setColor(COLOR.ok)
              .setTitle(emoji.text('success_green','Pagamento aprovado!'))
              .setDescription(
                `Sua compra foi enviada no seu **privado**. Este canal fecha em ${closeMin} min.`
              ),
          ],
        });
      } else {
        if (!channel) throw new Error('Canal de entrega indisponível');
        await channel.send({
          content: `<@${order.user_id}>`,
          embeds: [
            keyEmbed(order, key),
            new EmbedBuilder()
              .setColor(COLOR.warn)
              .setTitle(emoji.text('warning_yellow','Seu privado está fechado'))
              .setDescription(
                `Não consegui te enviar por DM, então a key está acima — **copie agora**. Este canal fecha em ${closeMin} min.`
              ),
          ],
          files: [bannerAttachment(), ...(key.length>900 ? [new AttachmentBuilder(Buffer.from(key),{name:'keys.txt'})] : [])],
        });
        channelOk = true;
      }
    } catch (err) {
      console.error(
        `ATENÇÃO: pedido #${order.id} (licença ${licenseId}) — falha ao avisar no canal. DM=${dmOk}. Se o cliente não recebeu, use /revogar ${licenseId} e /gerar.`,
        err
      );
    }

    if (!dmOk && !channelOk) throw new Error('Não foi possível entregar no privado nem no canal. As keys serão reenviadas.');

    if (cfg.customerRoleId) {
      try {
        const member = await client.guilds.cache
          .get(cfg.guildId)
          ?.members.fetch(order.user_id);

        await member?.roles.add(cfg.customerRoleId);
      } catch (err) {
        console.warn('Não consegui dar o cargo de cliente:', err.message);
      }
    }


  }

  async function onApprove(interaction, orderId) {
    if (shop.store.get(orderId)) return interaction.reply({content:'Use os controles do novo carrinho. Pagamentos ZPay são confirmados pela API.', flags:EPHEMERAL});
    if (!isStaff(interaction.member)) {
      return interaction.reply({
        content: 'Só a equipe pode aprovar pagamentos.',
        flags: EPHEMERAL,
      });
    }

    await interaction.deferReply({ flags: EPHEMERAL });

    const result = await fulfill({
      db,
      license,
      orderId,
      approvedBy: interaction.user.id,
      closeDelaySec: cfg.closeDelayMinutes * 60,
    });

    if (!result.ok) {
      if (result.reason === 'issue_failed') {
        console.error(
          `Falha ao emitir key do pedido #${orderId}:`,
          result.error
        );

        return interaction.editReply(
          'Não consegui gerar a key (o gerador não respondeu). O pedido continua pendente — tente aprovar de novo em instantes.'
        );
      }

      const status = result.order
        ? STATUS_LABEL[result.order.status] ?? result.order.status
        : '—';

      return interaction.editReply(
        `Esse pedido não pode mais ser aprovado (status: ${status}).`
      );
    }

    await sendLog(new EmbedBuilder().setColor(COLOR.ok).setTitle(emoji.text('success_green','Venda confirmada!'))
      .setDescription('🎉 Mais uma compra aprovada na FPS OG!')
      .addFields({name:'Pedido',value:'#'+orderId,inline:true},
        {name:'Cliente',value:'<@'+result.order.user_id+'>',inline:true},
        {name:'Plano',value:fmtPlan(result.order),inline:true},
        {name:'Valor',value:formatBRL(result.order.price_cents),inline:true},
        {name:'Aprovado por',value:'<@'+interaction.user.id+'>',inline:true},
        {name:'ID da licença',value:result.licenseId != null ? String(result.licenseId) : 'Não identificado',inline:true})
      .setTimestamp(), '1577164393949696140');
    await deliverToBuyer({
      order: result.order,
      key: result.key,
      licenseId: result.licenseId,
      approvedBy: interaction.user.id,
    });

    return interaction.editReply(
      `Pedido #${orderId} aprovado e key entregue.`
    );
  }

  // ───────────── CANCELAMENTO ─────────────

  async function onCancel(interaction, orderId) {
    if (shop.store.get(orderId)) return interaction.reply({content:'Use o botão Cancelar do novo carrinho.', flags:EPHEMERAL});
    const order = db.getOrder(orderId);

    if (!order) {
      return interaction.reply({
        content: 'Pedido não encontrado.',
        flags: EPHEMERAL,
      });
    }

    if (
      interaction.user.id !== order.user_id &&
      !isStaff(interaction.member)
    ) {
      return interaction.reply({
        content: 'Só o dono do pedido ou a equipe pode cancelar.',
        flags: EPHEMERAL,
      });
    }

    const now = nowSec();

    if (!db.cancel(
      orderId,
      'cancelled',
      now,
      now + CANCEL_DELETE_SEC
    )) {
      return interaction.reply({
        content: 'Esse pedido já foi finalizado.',
        flags: EPHEMERAL,
      });
    }

    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setColor(COLOR.off)
          .setTitle(`Pedido #${orderId} cancelado`)
          .setDescription(
            'Este canal será fechado em instantes.'
          ),
      ],
      components: [],
    });

    await sendLog(
      new EmbedBuilder()
        .setColor(COLOR.off)
        .setTitle(`Pedido #${orderId} cancelado`)
        .setDescription(
          `${fmtPlan(order)} • <@${order.user_id}> • por <@${interaction.user.id}>`
        )
    );
  }

  // ───────────── COMANDOS ─────────────

  const staffGuard = (interaction) => {
    if (isStaff(interaction.member)) return true;

    interaction.reply({
      content: 'Comando exclusivo da equipe.',
      flags: EPHEMERAL,
    });

    return false;
  };

  async function cmdPainel(interaction) {
    if (!staffGuard(interaction)) return;

    await interaction.channel.send(panelPayload());

    await interaction.reply({
      content: 'Painel enviado neste canal.',
      flags: EPHEMERAL,
    });
  }

  async function cmdPedidos(interaction) {
    if (!staffGuard(interaction)) return;

    const rows = db.listRecent(
      15,
      interaction.options.getString('status')
    );

    const result = rows.length
      ? rows.map((o) =>
          `**#${o.id}** • <@${o.user_id}> • ${fmtPlan(o)} • ${formatBRL(o.price_cents)} • ${STATUS_LABEL[o.status] ?? o.status}${o.license_id ? ` • licença \`${o.license_id}\`` : ''}`
        ).join('\n')
      : 'Nenhum pedido encontrado.';

    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(COLOR.main)
          .setTitle(emoji.text('cart','Últimos pedidos'))
          .setDescription(result),
      ],
      flags: EPHEMERAL,
    });
  }

  async function cmdGerar(interaction) {
    if (!staffGuard(interaction)) return;

    await interaction.deferReply({ flags: EPHEMERAL });

    try {
      const issued = await license.issueKey(
        interaction.options.getString('plano', true)
      );

      await interaction.editReply({
        content:
          `Licença \`${issued.id}\` • plano **${issued.plan}**\n\`\`\`${issued.key}\`\`\``,
      });

      await sendLog(
        new EmbedBuilder()
          .setColor(COLOR.warn)
          .setTitle('Key gerada manualmente')
          .setDescription(
            `Plano **${issued.plan}** • licença \`${issued.id}\` • por <@${interaction.user.id}>`
          )
      );
    } catch (err) {
      console.error('/gerar falhou:', err);

      await interaction.editReply(
        'Não consegui gerar a key. Veja o console do bot.'
      );
    }
  }

  async function cmdActiveKeys(interaction) {
    if(!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({content:'Comando exclusivo da administração.',flags:EPHEMERAL});
    await interaction.deferReply({flags:EPHEMERAL});
    try {
      const find=db.raw.prepare("SELECT DISTINCT o.id,o.status FROM orders o LEFT JOIN order_keys k ON k.order_id=o.id WHERE o.license_id=? OR k.license_id=? ORDER BY o.id LIMIT 10");
      const linked=x=>{
        const matches=find.all(x.id,x.id);
        return matches.length?'Pedido '+matches.map(o=>'#'+o.id+(o.status==='delivered'?' (entregue)':'')).join(', '):'Sem pedido vinculado • entrega manual não verificável';
      };
      const state=(x,now)=>x.revoked?'Revogada':x.expires!==null&&x.expires<=now?'Expirada':x.activated===null?'Não ativada':x.activated>now?'Data de ativação inconsistente':'Ativa';
      const plan=x=>getPlan(x.plan)?.label||x.plan;
      if(interaction.options.getSubcommand()==='consultar'){
        const id=interaction.options.getInteger('licenca',true);
        const result=await license.getStatus(id);
        const x=result.license;
        if(!x)return interaction.editReply('Licença #'+id+' não encontrada no serviço consultado.');
        const status=state(x,result.now);
        const embed=new EmbedBuilder().setColor(status==='Ativa'?0x248046:status==='Não ativada'?0xf0b232:0xda373c)
          .setTitle(emoji.text('key','Licença #'+id)).addFields(
            {name:'Situação',value:status},{name:'Plano',value:plan(x)},
            {name:'Pedido',value:linked(x)},
            {name:'Emissão',value:'<t:'+x.created+':F>'},
            {name:'Primeira ativação',value:x.activated===null?'Não registrada':'<t:'+x.activated+':F>'},
            {name:'Vencimento',value:x.activated===null&&x.expires===null?'Ainda não iniciado':x.expires===null?'Vitalícia':'<t:'+x.expires+':F> (<t:'+x.expires+':R>)'});
        return interaction.editReply({embeds:[embed],allowedMentions:{parse:[]}});
      }
      const page=interaction.options.getInteger('pagina')||1;
      const result=await license.listInventory(page);
      const pages=Math.max(1,Math.ceil(result.total/result.pageSize));
      if(page>pages)return interaction.editReply('Página inexistente. Total de páginas: '+pages+'.');
      const active=[],pending=[];
      for(const x of result.licenses){
        const line='**Licença #'+x.id+'** • '+linked(x)+'\nPlano: '+plan(x)+' • '+(x.activated===null?'Validade não iniciada':x.expires===null?'Vitalícia':'Expira <t:'+x.expires+':R>');
        (x.activated===null?pending:active).push(line);
      }
      const sections=[];
      if(active.length)sections.push(emoji.text('success_green','**ATIVAS**')+'\n'+active.join('\n\n'));
      if(pending.length)sections.push(emoji.text('pending','**NÃO ATIVADAS**')+'\n'+pending.join('\n\n'));
      const embed=new EmbedBuilder().setColor(0xffffff).setTitle(emoji.text('key','Keys ativas e não ativadas'))
        .setDescription('**Ativas:** '+result.active+' • **Não ativadas:** '+result.pending+'\n**Total:** '+result.total+' • Página '+page+'/'+pages+'\n\n'+(sections.join('\n\n')||'Nenhuma licença válida ou não ativada.'))
        .setFooter({text:'Revogadas e vencidas não aparecem. Emissão manual não comprova entrega.'});
      if(pages>page)embed.addFields({name:'Próxima página',value:'/key ativas pagina:'+(page+1)});
      return interaction.editReply({embeds:[embed],allowedMentions:{parse:[]}});
    } catch(err) {
      console.warn('Consulta de licenças falhou:',err.message);
      return interaction.editReply('Não foi possível consultar as licenças agora. Confira se o serviço está atualizado e tente novamente.');
    }
  }

  const admin = require('./admin').createAdmin({db, license, fmtPlan, sendLog});
  const shop = require('./shop').createShop({cfg,db,client,license,isStaff,deliverToBuyer,sendLog,emojiStyle:emoji});

  async function handleInteraction(interaction) {
    if (interaction.guildId !== cfg.guildId) return;
    if ((interaction.isButton() || interaction.isModalSubmit()) && interaction.customId.startsWith('shop:')) return shop.handle(interaction);

    if (interaction.isButton() && interaction.customId.startsWith('sales:')) {
      if (!staffGuard(interaction)) return;
      const [,page,customer,since] = interaction.customId.split(':');
      return admin.history(interaction, Number(page), customer==='-' ? '' : customer, Number(since));
    }
    if (interaction.isChatInputCommand()) {
      const handlers = {
        cupom: shop.couponCommand,
        entrega: shop.deliveryCommand,
        pagamento: shop.paymentCommand,
        key: cmdActiveKeys,
        painel: cmdPainel,
        pedidos: cmdPedidos,
        gerar: cmdGerar,
        revogar: i => staffGuard(i) && admin.revoke(i),
        logs: i => {
          if (!staffGuard(i)) return;
          const days = i.options.getInteger('dias');
          return admin.history(i, 0, i.options.getUser('cliente')?.id || '', days ? nowSec()-days*86400 : 0);
        },
      };

      return handlers[interaction.commandName]?.(interaction);
    }

    if (
      interaction.isStringSelectMenu() &&
      interaction.customId === 'buy:select'
    ) {
      return onPlanSelected(interaction);
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith('order:')
    ) {
      const [, action, rawId] =
        interaction.customId.split(':');

      const orderId = Number(rawId);

      if (!Number.isInteger(orderId)) return;

      if (action === 'approve') {
        return onApprove(interaction, orderId);
      }

      if (action === 'cancel') {
        return onCancel(interaction, orderId);
      }
    }
  }

  // ───────────── MANUTENÇÃO ─────────────

  // A Discord 10003 is definitive; a timeout/403 is not proof of deletion.
  async function checkOrderChannel(order) {
    if(order.channel_deleted) return;
    if(!order.channel_id) {
      if(nowSec()-order.created_at>=120) await shop.channelMissing(order);
      return;
    }
    try {
      const channel=await client.channels.fetch(order.channel_id,{force:true});
      if(!channel) await shop.channelMissing(order);
    } catch(err) {
      if(Number(err.code)===10003) await shop.channelMissing(order);
      else console.warn('Não foi possível conferir canal do pedido #'+order.id);
    }
  }
  async function onChannelDelete(channel) {
    const order=db.getOrderByChannel(channel.id);
    if(order && !order.channel_deleted) await shop.channelMissing(order);
  }
  let sweeping = false;

  async function sweep() {
    if (sweeping) return;

    sweeping = true;

    try {
      const now = nowSec();
      shop.recoverCancellations();
      for(const order of db.openOrders()) await checkOrderChannel(order);

      for (const order of db.expirablePending(
        now - cfg.orderTtlMinutes * 60
      )) {
        if (shop.protected(order.id)) continue;
        const cart=shop.store.get(order.id);
        const ended=cart?shop.store.finishUnpaid(order.id,'expired',now,now+EXPIRED_DELETE_SEC,'Prazo do carrinho encerrado'):db.cancel(order.id,'expired',now,now+EXPIRED_DELETE_SEC);
        if(!ended) continue;

        const channel = await fetchChannel(order.channel_id);

        await removeOrderButtons(order, channel);

        await channel?.send({
          content: `<@${order.user_id}>`,
          embeds: [
            new EmbedBuilder()
              .setColor(COLOR.off)
              .setTitle(emoji.text('warning_yellow',`Pedido #${order.id} expirado`))
              .setDescription(
                'O prazo para pagamento acabou. Abra um novo pedido no painel quando quiser.'
              ),
          ],
        }).catch(() => {});

        await sendLog(
          new EmbedBuilder()
            .setColor(COLOR.off)
            .setTitle(emoji.text('warning_yellow',`Pedido #${order.id} expirou`))
            .setDescription(
              `${fmtPlan(order)} • <@${order.user_id}>`
            )
        );
      }

      for (const order of db.dueForDeletion(now)) {
        try {
          const channel=await client.channels.fetch(order.channel_id,{force:true});
          if(channel) await channel.delete('Pedido #'+order.id+' finalizado');
          db.markChannelDeleted(order.id);
        } catch(err) {
          if(Number(err.code)===10003) db.markChannelDeleted(order.id);
          else console.warn('Não consegui apagar canal do pedido #'+order.id+'; nova tentativa na próxima manutenção.');
        }
      }
      // Channel cleanup runs before any possibly slow gateway request.
      await shop.sweep();
    } catch (err) {
      console.error('Erro na manutenção periódica:', err);
    } finally {
      sweeping = false;
    }
  }

  return {
    receiveWebhook: shop.receiveWebhook,
    handleInteraction,
    loadEmojis: emoji.load,
    onChannelDelete,
    sweep,
    panelPayload,
    deliverToBuyer,
  };
}

module.exports = { createBot };
