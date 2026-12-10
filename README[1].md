# FPS OG — bot de compras

Node.js 22.13+ / Discord.js / SQLite / Pix ZPay.

## O que mudou

- Carrinho privado com banner, resumo, subtotal, desconto e total.
- De 1 a 5 keys do mesmo plano por pedido. Botão “+ Mais uma key” e edição de quantidade.
- Cupom **FPSOG10**: **10%**, cadastrado automaticamente, sem vencimento ou limite comercial de usos. Não acumula com outro cupom. O total mínimo é R$ 2,00.
- Pix com QR Code e Copia e Cola; confirmação por webhook assinado, sem consultar Pix. Veja [configuração obrigatória](WEBHOOK-SETUP.md).
- Carrinho bloqueado depois de iniciar o pagamento. Uma referência persistente evita criar cobranças diferentes em caso de timeout.
- Entrega de cada key no privado, com alternativa no ticket privado se a DM estiver fechada.
- Lembrete privado após 5 minutos, uma única tentativa por pedido, com “Voltar ao carrinho”. Usa o estado local e não é enviado para pedidos já confirmados, cancelados ou expirados. Se o webhook atrasar, o lembrete pode chegar depois do pagamento; o texto orienta aguardar a confirmação.
- Cupons, carrinhos, referências Pix, histórico de lembretes e entregas sobrevivem ao reinício quando o banco está em volume persistente.
- Pedidos antigos mantêm seu fluxo manual anterior. Sem credenciais ZPay, novos pedidos usam o Pix manual já configurado.

## Atualizar no Railway

1. Faça backup do banco SQLite existente. Preserve suas variáveis atuais, especialmente as do Discord e do gerador de licenças.
2. Confirme que a pasta do `BOT_DB` está em um volume persistente. No Docker deste projeto, o caminho padrão é `/data/bot.sqlite3`: monte um volume em `/data`. Se já usa outro caminho, preserve-o e monte o volume na pasta correspondente. Não aponte para um banco vazio sem migrar o anterior.
3. Substitua/adicione os arquivos deste pacote na raiz do repositório, incluindo `package.json`, `package-lock.json`, `Dockerfile` e os novos arquivos `.js`. Não envie `node_modules`, `.env` ou bancos para o GitHub.
4. No serviço do bot, aba **Variables**, adicione:

   ```text
   ZPAY_CLIENT_ID=seu_client_id_da_ZPay
   ZPAY_CLIENT_SECRET=seu_client_secret_da_ZPay
   CART_REMINDER_MINUTES=5
   ```

   O `CLIENT_ID` já existente continua sendo o do Discord. `BOT_DB=/data/bot.sqlite3` só deve ser usado se esse for o caminho escolhido no passo 2.
5. Faça o deploy da atualização. O Docker instala as dependências com `npm ci`. Mantenha uma única instância do bot usando este SQLite.
6. No Discord, envie `/painel` para publicar o painel atualizado. `/cupom listar` deve mostrar apenas `FPSOG10`, se não havia outros cupons neste banco.
7. Confira em um servidor de testes o carrinho, quantidade, desconto, cancelamento e lembrete. Antes de abrir as vendas, valide uma cobrança ponta a ponta com suas credenciais e confira a entrega. Os testes incluídos usam simulações; nenhuma cobrança real foi feita durante o desenvolvimento.

O fluxo exige um domínio público no Railway e um webhook cadastrado na ZPay. Configure `ZPAY_WEBHOOK_SECRET` conforme [WEBHOOK-SETUP.md](WEBHOOK-SETUP.md) antes de abrir as vendas. Sem esse segredo, novas cobranças são bloqueadas. A conta ZPay precisa estar habilitada para gerar cobranças e enviar webhooks.

## Comandos da equipe

- `/cupom listar`: listar os cupons.
- `/cupom desativar codigo:FPSOG10`: impedir novas cobranças com o desconto; cobranças já geradas mantêm o valor.
- `/cupom criar`: cadastrar outros códigos futuramente, com percentual, validade, limite de usos e mínimo opcional. Nenhum outro cupom foi pré-cadastrado.
- `/entrega consultar pedido:123`: consultar todas as posições e IDs de licença.
- `/revogar id:456`: revogar uma licença específica. Em pedidos com várias keys, use o ID, pois revogar pelo pedido seria ambíguo.
- `/entrega resolver pedido:123 posicao:2 licenca:456 key:...`: retomar uma entrega com emissão incerta após conferir a licença no gerador. É um comando exclusivo da equipe, com resposta privada. Confira o plano e o ID; não use uma licença já entregue em outra compra.

Os comandos existentes `/painel`, `/pedidos`, `/logs`, `/gerar` e `/revogar` continuam disponíveis. As permissões padrão dos comandos administrativos exigem Gerenciar Servidor, além da verificação de equipe no código.

## Falhas e recuperação

O gerador de licenças atual não oferece uma referência idempotente para emissão. Se ele cair durante a emissão, o bot não tenta gerar a mesma posição novamente automaticamente: mantém as keys já recebidas, coloca o pedido em conferência e avisa no canal de logs configurado. Confira a emissão no gerador; se necessário, revogue a licença incerta e gere uma substituta com `/gerar`, depois registre a licença correta com `/entrega resolver`.

As keys recebidas ficam cifradas com AES-256-GCM no banco para permitir reenvio após uma falha no Discord. A chave de cifragem é criada automaticamente em **delivery.key**, na mesma pasta do banco. Faça backup do banco e desse arquivo juntos; não publique nenhum dos dois. O arquivo tem permissão restrita no Linux. Quem controla o host e os dois arquivos pode acessar as keys.

Se a entrega falhar tanto na DM quanto no ticket, o bot tenta reenviar as mesmas keys, sem gerar outras. Uma queda entre o envio no Discord e a gravação da confirmação pode repetir a mensagem com as mesmas keys. O ticket só entra na fila de exclusão depois de um envio bem-sucedido.

Pedidos com Pix iniciado não expiram pelo relógio local: aguardam o estado retornado pela ZPay. Isso evita descartar uma compra paga enquanto a API estiver indisponível. A API pode atrasar; chame a equipe se a cobrança ficar pendente por muito tempo. O cancelamento local só existe antes de gerar a cobrança; estornos não são automáticos.

`FPSOG10` é criado uma vez com `INSERT OR IGNORE`. Desativá-lo não é desfeito no próximo reinício. O desconto usa centavos inteiros, arredondando a parcela do desconto para baixo quando necessário.

## Desenvolvimento e testes

```sh
npm ci
npm test
```

Os testes cobrem permissões, cálculo de descontos, reserva de uso de cupons, bloqueio do carrinho, resposta pendente/paga/expirada, valor incorreto, ambiente de teste, recuperação após timeout, entrega parcial e lembretes.

Documentação consultada: [ZPay](https://zpaysolution.com/docs/#payments-create), [consulta Pix](https://zpaysolution.com/docs/#payments-get), [variáveis Railway](https://docs.railway.com/variables), [volumes Railway](https://docs.railway.com/volumes).
