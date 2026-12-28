# Confirmação de cadastro pelo WhatsApp

Estado inicial: **desativada**. Nunca configure o estado de produção ativo antes dos testes controlados.

- O cadastro por e-mail e o login Google entram na mesma tela de confirmação; a revenda retoma o formulário após a confirmação sem guardar senha.
- A autorização do servidor é independente do navegador. O banco privado conserva o número confirmado, os hashes de códigos e limites; os clientes antigos e os papéis de equipe são preservados.
- O envio usa a instância W-API existente e somente código transacional. Não há envio em status nem cobrança nova configurada. O código de seis dígitos expira em dez minutos, tem cinco tentativas, reenvio após 60 segundos, máximo de 3 por hora/5 por dia por conta ou número; há limites adicionais por IP e global. Nenhum código é gravado nos logs da função, ou mantido na conversa CRM (redação do webhook/armazenamento).
- A alteração do telefone confirmado exige tratamento por suporte. É proibido atribuir o mesmo número confirmado a duas contas. Conflitos com números legados também são recusados.
- O banco mantém a data de início em eventual rollback: reabilitar não transforma contagens pendentes em clientes antigos.

## Validação e rollout

1. Valide em ambiente isolado: `node scripts/test-signup-whatsapp-helpers.ts` (Node 24+); `node scripts/test-signup-whatsapp-db.mjs` (depende de PGlite instalado numa árvore de teste). Rode também o build normal. As verificações não enviam código real.
2. Aplique a migração com flag desligada. Confirme status de clientes atuais, RLS, RPCs e operações sem efeito financeiro. Integre a função pre-request existente, se houver, antes de aplicar; a migração recusará substituição silenciosa.
3. Publique primeiro a redação de OTP no webhook CRM, a função de verificação e as proteções de funções financeiras. Depois publique o frontend. Cada função Edge precisa ser atualizada conforme o fluxo de deploy do projeto; a publicação da interface sozinha não garante isso.
4. Confirme o acesso de clientes anteriores ao corte e equipe. Use apenas uma conta nova de teste controlada pelo proprietário. Seleção do piloto: inserir o UUID **da conta de teste explicitamente autorizada** em `signup_security.pilot_users`, sem ativar globalmente. Teste código entregue em número próprio autorizado, código errado/expirado, reaproveitamento, número duplicado, ligações diretas ao backend negadas, e acesso após sucesso. Não envie mensagens de teste a clientes.
5. Antes de ativar, audite também chamadores dos fluxos internos legados de provisionamento/renovação de proxy e assegure autenticação entre serviços em separado, preservando as entregas legítimas. O guard adicionado neste PR atua nas chamadas com usuário autenticado ou token B2B, não substitui a autenticação dos fluxos internos.
6. Somente após essas etapas, para os novos cadastros, determine explicitamente a data de corte: `UPDATE signup_security.config SET enabled_at=coalesce(enabled_at,clock_timestamp()),enabled=true WHERE id;`. Não escolha uma data anterior ao frontend disponível.
7. Rollback rápido: `UPDATE signup_security.config SET enabled=false WHERE id;` e retire apenas os usuários de piloto autorizados. Não apague a tabela de verificações, números ou histórico; códigos antigos são removidos após 7 dias em novos envios.

O projeto não incluiu, nesta entrega, alteração de credenciais ou envio de OTP para números de clientes. Use a integração existente, sem copiar chaves para código ou navegador.
