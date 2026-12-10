# Pix sem consulta periódica

O bot agora cria a cobrança com POST /payments e confirma por webhook assinado. Não chama GET /payments nem a rota de aprovação. “Atualizar status” e `/pagamento consultar` leem somente o banco local. `/pagamento retomar` retoma a espera por um aviso; não cria outra cobrança.

## Configuração obrigatória

1. Preserve `BOT_DB` e o volume persistente atual. Faça backup do banco e de `delivery.key`. As migrações são aditivas e não apagam pedidos.
2. Após o deploy, no serviço **do bot** no Railway: Settings → Networking → Public Networking → Generate Domain. Use a porta que aparece no log `Webhook ZPay: POST /webhooks/zpay na porta ...`. O servidor escuta a variável `PORT`; se ausente, usa 3000.
3. Na ZPay, Dashboard → Webhooks, cadastre `https://SEU-DOMINIO.up.railway.app/webhooks/zpay`. Substitua o domínio pelo do serviço do bot; não use o endereço do gerador de licenças. Ative os eventos `payment.created`, `payment.paid`, `payment.expired` e `payment.failed`, se houver seleção de eventos.
4. Copie o segredo gerado para essa URL (normalmente começa com `zwhsec_`) e coloque em **Variables** do Railway: `ZPAY_WEBHOOK_SECRET`. Não envie esse segredo no chat, no GitHub ou na própria URL. Mantenha `ZPAY_CLIENT_ID` e `ZPAY_CLIENT_SECRET` como estão.
5. Aplique as variáveis/redeploy. Sem o segredo, novas cobranças ZPay são bloqueadas. O bot ainda sobe para permitir a configuração do domínio. `/health` retorna 200 somente quando o Discord está conectado e a configuração necessária existe; isso não comprova que a URL já foi cadastrada na ZPay.
6. Valide uma compra ponta a ponta antes de liberar vendas. O webhook deve ter entrega HTTP 200 no painel da ZPay. Não use avisos de sandbox para liberar licenças reais; eles são ignorados.

## Como funciona

O aviso é verificado por HMAC-SHA256 do timestamp + ponto + corpo original, usando o segredo da URL. A tolerância do relógio é de cinco minutos. O receptor só aceita os eventos Pix previstos, confere valor e ID/referência com o pedido e grava uma fila no SQLite antes de responder 200. A manutenção processa a fila a cada 30 segundos, depois entrega as keys. Falha no banco responde 503 para que o provedor reenvie.

Avisos repetidos não emitem novas keys. Avisos de criação/expiração recebidos depois do pagamento não desfazem a confirmação. Pagamentos de pedidos cancelados ou expirados ficam registrados para conferência da equipe, sem entrega automática. Não são armazenados nome, documento ou banco do pagador no registro de eventos.

Uma criação com resposta incerta nunca é reenviada automaticamente. O bot aguarda o webhook e, depois de dez minutos sem recuperação, mostra conferência. Um aviso válido posterior ainda pode confirmar o pagamento. Se o webhook `payment.created` trouxer o Copia e Cola, o carrinho pode recuperar o Pix sem consulta. Se não trouxer, a equipe precisa conferir no painel.

Pedidos antigos também podem ser reconhecidos por ID ou referência persistida. A atualização não recupera eventos já perdidos: solicite reenvio pelo painel/suporte da ZPay para a URL configurada. Não faça POST novamente só porque o evento não chegou. Se os webhooks também estiverem indisponíveis, não há confirmação automática: será necessária conferência pelo suporte/painel.

O lembrete privado usa o estado local e avisa para aguardar caso o cliente já tenha pago. Um webhook atrasado pode fazer o lembrete chegar depois do pagamento. Pagamentos confirmados localmente não recebem o lembrete.

Os erros de criação 502/503 continuam exigindo diagnóstico na ZPay; remover a consulta não corrige a rota de criação. A disponibilidade real dos webhooks precisa ser confirmada com uma entrega de evento da sua conta.

## Verificação

Execute `npm ci` e `npm test`. Os testes usam APIs simuladas e um receptor HTTP local, sem cobranças reais. Cobrem assinatura, repetição, ordem de eventos, valores/IDs incorretos, reinício, cancelamento, tamanho da requisição e ausência de consultas Pix.

Referências: [webhooks ZPay](https://zpaysolution.com/docs/#webhooks), [formato público dos eventos](https://zpaysolution.com/llm.txt), [domínio Railway](https://docs.railway.com/networking/public-networking).
