# Aviso automático do Suporte FBFLIX

## Escopo
- Fuso America/Sao_Paulo. Segunda a sexta: 09:00–12:00 e 13:00–18:00. Sábado: 09:00–12:00. Domingo: fechado.
- Reage apenas a mensagem individual recebida em conversa já roteada ao departamento Suporte. Conversas de Comercial, sem setor, grupos, reações, mensagens enviadas pela equipe e webhooks antigos não disparam.
- Máximo de um aviso por telefone e intervalo contínuo de ausência. Se o aviso de primeiro contato existente ganhar para a mesma mensagem, não há segundo aviso.
- As configurações e mensagens de vendas não mudam.

## Homologação e ativação (não executadas neste PR)
1. Aplicar a migração SQL no ambiente de homologação; confirmações de horário em testes/wa-support-away-window.sql.
2. Publicar a Edge Function `wapi-webhook` em homologação. Usar a instância W-API existente e o webhook autenticado, sem trocar o número comercial nem expor o segredo no chat.
3. Configurar no servidor `WA_SUPPORT_AWAY_DEPARTMENT_ID` com o UUID do departamento ativo Suporte. Só após confirmação da rota, ativar `WA_SUPPORT_AWAY_ENABLED=true` em homologação. A ausência desta chave mantém tudo desligado.
4. Testar com contato interno: 12h/13h, 18h/9h, sábado e domingo, Comercial, sem setor, duplicatas e repetição de webhooks. Confirmar a mensagem no WhatsApp e no CRM, sem envio duplo.
5. Em produção: requer merge revisado, migração, deploy da Edge Function e habilitação explícita. Publicar o front-end na Lovable, sozinho, não configura o envio. Desligar a chave e redeploy se preciso para rollback operacional. Não ligar nem testar com clientes reais antes da validação autorizada.

Limites: sem regras de feriados; apenas departamento já atribuído; não reenvia automaticamente em caso de resposta incerta da W-API.
