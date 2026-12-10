'use strict';
const { PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { PLANS } = require('./plans');

const planChoices = PLANS.map((p) => ({ name: `${p.label} (${p.duration})`, value: p.id }));

// Visíveis só para quem tem "Gerenciar Servidor"; dentro do bot também checamos o cargo da equipe.
const staffOnly = PermissionFlagsBits.ManageGuild;

const definitions = [
  new SlashCommandBuilder().setName('key').setDescription('Consultar licenças').setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(s=>s.setName('ativas').setDescription('Listar licenças válidas e ainda não ativadas')
      .addIntegerOption(o=>o.setName('pagina').setDescription('Página da consulta').setMinValue(1).setMaxValue(1000000)))
    .addSubcommand(s=>s.setName('consultar').setDescription('Consultar situação de uma licença pelo ID')
      .addIntegerOption(o=>o.setName('licenca').setDescription('ID da licença').setRequired(true).setMinValue(1))),
  new SlashCommandBuilder().setName('pagamento').setDescription('Conferir cobranças com falha').setDefaultMemberPermissions(staffOnly)
    .addSubcommand(s=>s.setName('consultar').setDescription('Ver estado local e referência da cobrança').addIntegerOption(o=>o.setName('pedido').setDescription('Número do pedido').setRequired(true).setMinValue(1)))
    .addSubcommand(s=>s.setName('retomar').setDescription('Retomar espera da confirmação via webhook').addIntegerOption(o=>o.setName('pedido').setDescription('Número do pedido').setRequired(true).setMinValue(1)))
    .addSubcommand(s=>s.setName('encerrar').setDescription('Encerrar somente após conferir ausência de cobrança no painel').addIntegerOption(o=>o.setName('pedido').setDescription('Número do pedido').setRequired(true).setMinValue(1)).addBooleanOption(o=>o.setName('confirmado').setDescription('Confirmei no painel que não existe cobrança').setRequired(true))),
  new SlashCommandBuilder().setName('cupom').setDescription('Gerenciar cupons da loja').setDefaultMemberPermissions(staffOnly)
    .addSubcommand(s=>s.setName('listar').setDescription('Ver cupons cadastrados'))
    .addSubcommand(s=>s.setName('desativar').setDescription('Desativar um cupom para novas cobranças')
      .addStringOption(o=>o.setName('codigo').setDescription('Código do cupom').setRequired(true)))
    .addSubcommand(s=>s.setName('criar').setDescription('Criar um cupom percentual')
      .addStringOption(o=>o.setName('codigo').setDescription('Código do cupom').setRequired(true).setMaxLength(24))
      .addIntegerOption(o=>o.setName('percentual').setDescription('Desconto em porcentagem').setRequired(true).setMinValue(1).setMaxValue(90))
      .addIntegerOption(o=>o.setName('dias').setDescription('Dias de validade').setRequired(true).setMinValue(1).setMaxValue(365))
      .addIntegerOption(o=>o.setName('usos').setDescription('Máximo de pedidos com este cupom').setRequired(true).setMinValue(1).setMaxValue(1000000))
      .addIntegerOption(o=>o.setName('minimo_centavos').setDescription('Valor mínimo do pedido em centavos').setMinValue(0).setMaxValue(1000000))),
  new SlashCommandBuilder().setName('entrega').setDescription('Conferir entregas de múltiplas keys').setDefaultMemberPermissions(staffOnly)
    .addSubcommand(s=>s.setName('consultar').setDescription('Ver os IDs das licenças de um pedido')
      .addIntegerOption(o=>o.setName('pedido').setDescription('Número do pedido').setRequired(true).setMinValue(1)))
    .addSubcommand(s=>s.setName('resolver').setDescription('Registrar uma licença conferida no gerador para uma emissão incerta')
      .addIntegerOption(o=>o.setName('pedido').setDescription('Número do pedido pago').setRequired(true).setMinValue(1))
      .addIntegerOption(o=>o.setName('posicao').setDescription('Posição da key com emissão incerta').setRequired(true).setMinValue(1).setMaxValue(5))
      .addIntegerOption(o=>o.setName('licenca').setDescription('ID da licença conferida no gerador').setRequired(true).setMinValue(1))
      .addStringOption(o=>o.setName('key').setDescription('Key da licença conferida, no plano correto').setRequired(true).setMaxLength(200))),
  new SlashCommandBuilder()
    .setName('painel')
    .setDescription('Envia o painel de vendas neste canal')
    .setDefaultMemberPermissions(staffOnly),

  new SlashCommandBuilder()
    .setName('pedidos')
    .setDescription('Lista os últimos pedidos')
    .setDefaultMemberPermissions(staffOnly)
    .addStringOption((o) =>
      o
        .setName('status')
        .setDescription('Filtrar por status')
        .addChoices(
          { name: 'Aguardando pagamento', value: 'pending' },
          { name: 'Entregues', value: 'delivered' },
          { name: 'Cancelados', value: 'cancelled' },
          { name: 'Expirados', value: 'expired' },
        ),
    ),

  new SlashCommandBuilder()
    .setName('gerar')
    .setDescription('Gera uma key manualmente (suporte, sorteio, teste)')
    .setDefaultMemberPermissions(staffOnly)
    .addStringOption((o) =>
      o.setName('plano').setDescription('Plano da key').setRequired(true).addChoices(...planChoices),
    ),

  new SlashCommandBuilder().setName('logs').setDescription('Consultar compras aprovadas')
    .setDefaultMemberPermissions(staffOnly)
    .addUserOption(o => o.setName('cliente').setDescription('Filtrar por cliente'))
    .addIntegerOption(o => o.setName('dias').setDescription('Últimos N dias').setMinValue(1).setMaxValue(3650)),
  new SlashCommandBuilder()
    .setName('revogar')
    .setDescription('Revoga uma licença pelo ID (aparece no log da venda e em /pedidos)')
    .setDefaultMemberPermissions(staffOnly)
    .addIntegerOption((o) =>
      o.setName('id').setDescription('ID da licença').setMinValue(1),
    )
    .addIntegerOption(o => o.setName('pedido').setDescription('Número do pedido').setMinValue(1))
    .addStringOption(o => o.setName('motivo').setDescription('Motivo da revogação').setMaxLength(300)),
].map((c) => c.toJSON());

module.exports = { definitions };
