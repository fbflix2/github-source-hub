# Aviso automático de vencimento Safe BM

O ciclo existente, às 9h de Brasília, avisa pelo WhatsApp após o vencimento quando a renovação via saldo não ocorreu. Não altera valor, débito, cartão, suspensão, ofertas ou roteamento das conversas. Não envia na simulação, em execução manual, em ciclos anteriores à ativação, fora da janela de 24 horas ou se já houver tentativa no ciclo. O provedor e suas exclusões existentes não foram alterados.

A migração inicia desligada. Depois de validar a função publicada, habilitar definindo starts_at no registro único de public.safebm_expiry_notice_config. Para desligar, voltar starts_at para NULL. Conferir o evento safebm_expired_auto em whatsapp_logs e as tentativas em safebm_expiry_notice_attempts. Não repetir manualmente tentativa incerta sem verificar o provedor.
