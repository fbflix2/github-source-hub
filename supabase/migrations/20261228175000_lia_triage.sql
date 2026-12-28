-- Lia: inbound-only, deterministic contextual triage; disabled until validated.
CREATE SCHEMA IF NOT EXISTS lia_private;
REVOKE ALL ON SCHEMA lia_private FROM PUBLIC, anon, authenticated;
CREATE TABLE IF NOT EXISTS lia_private.settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled boolean NOT NULL DEFAULT false,
 activated_at timestamptz
);
INSERT INTO lia_private.settings(singleton,enabled) VALUES(true,false) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS lia_private.attempts (
 source_message_id text PRIMARY KEY,
 phone text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sent','failed','unknown','skipped')),
 kind text NOT NULL CHECK(kind IN ('ask','route')),
 provider_message_id text
);
CREATE INDEX IF NOT EXISTS lia_attempts_phone_idx ON lia_private.attempts(phone,created_at DESC);
ALTER TABLE lia_private.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE lia_private.attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA lia_private FROM PUBLIC,anon,authenticated;

ALTER TABLE public.whatsapp_conversations ADD COLUMN IF NOT EXISTS lia_routed_at timestamptz;
ALTER TABLE public.whatsapp_conversations ADD COLUMN IF NOT EXISTS lia_summary text;
ALTER TABLE public.whatsapp_conversations ADD COLUMN IF NOT EXISTS lia_routed_department_id uuid;
CREATE OR REPLACE FUNCTION lia_private.guard_metadata() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
 IF current_user IN ('authenticated','anon') AND
 ((TG_OP='INSERT' AND (NEW.lia_routed_at IS NOT NULL OR NEW.lia_summary IS NOT NULL OR NEW.lia_routed_department_id IS NOT NULL))
 OR (TG_OP='UPDATE' AND (NEW.lia_routed_at IS DISTINCT FROM OLD.lia_routed_at OR NEW.lia_summary IS DISTINCT FROM OLD.lia_summary OR NEW.lia_routed_department_id IS DISTINCT FROM OLD.lia_routed_department_id))) THEN
   RAISE EXCEPTION 'Metadados de triagem gerenciados pelo servidor' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER lia_guard_metadata BEFORE INSERT OR UPDATE ON public.whatsapp_conversations FOR EACH ROW EXECUTE FUNCTION lia_private.guard_metadata();

CREATE OR REPLACE FUNCTION public.lia_admin_settings(p_enabled boolean DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE cfg lia_private.settings%rowtype;
BEGIN
 IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(),'admin'::public.app_role) OR NOT staff_security.current_allowed() THEN
   RAISE EXCEPTION 'Acesso negado' USING ERRCODE='42501';
 END IF;
 IF p_enabled IS NOT NULL THEN
   UPDATE lia_private.settings SET enabled=p_enabled, activated_at=CASE WHEN p_enabled AND NOT enabled THEN now() ELSE activated_at END WHERE singleton;
 END IF;
 SELECT * INTO cfg FROM lia_private.settings WHERE singleton;
 RETURN jsonb_build_object('enabled',cfg.enabled,'activated_at',cfg.activated_at,
 'sent',(SELECT count(*) FROM lia_private.attempts WHERE status='sent' AND created_at>=cfg.activated_at),
 'routed',(SELECT count(*) FROM lia_private.attempts WHERE kind='route' AND created_at>=cfg.activated_at));
END $fn$;
REVOKE ALL ON FUNCTION public.lia_admin_settings(boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.lia_admin_settings(boolean) TO authenticated;

-- Categorize conservatively. Explicit purchase intent wins for products except
-- existing subscription trouble; vague or conflicting topics require clarification.
CREATE OR REPLACE FUNCTION lia_private.classify(p_text text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $fn$
DECLARE t text := translate(lower(coalesce(p_text,'')), 'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc');
 buy boolean; help boolean; sub boolean; proxy boolean;
BEGIN
 buy := t ~ '(^|[^a-z])(comprar|compra(r)? mais|quero (um|uma|comprar)|preco|valor|quanto custa|orcamento|estoque|disponivel|oferta|vendas|comercial|adquirir|contratar)([^a-z]|$)';
 help := t ~ '(^|[^a-z])(suporte|problema|erro|nao (funciona|recebi|consigo|entrou|chegou|abre|entrega)|ajuda|bloquead[a-z]*|suspens[a-z]*|pedido|pagamento|paguei|pix|reembolso|arquivo|link|acesso|login|senha|entrega|troca|repor|reposicao)([^a-z]|$)';
 sub := t ~ '(^|[^a-z])(safe[ -]?bm|scale[ -]?pro|assinatura[s]?|renova[a-z]*|venciment[a-z]*|mensalidade|cancelamento)([^a-z]|$)';
 proxy := t ~ '(^|[^a-z])(proxy|proxies|proxys)([^a-z]|$)';
 IF t ~ '(^|[^a-z])(parceria[s]?|revenda|revendedor[a-z]*)([^a-z]|$)' AND NOT help AND NOT sub THEN RETURN 'parcerias'; END IF;
 IF sub AND NOT (buy AND help) THEN RETURN 'assinaturas'; END IF;
 IF buy AND NOT help THEN RETURN 'comercial'; END IF;
 IF help AND NOT buy THEN RETURN 'suporte'; END IF;
 IF proxy THEN RETURN NULL; END IF;
 RETURN NULL;
END $fn$;

CREATE OR REPLACE FUNCTION public.wa_lia_claim(p_phone text,p_message_id text,p_event_at timestamptz,p_secret text)
RETURNS text LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE
 cfg lia_private.settings%rowtype; cv public.whatsapp_conversations%rowtype;
 msg public.whatsapp_messages%rowtype; last_attempt lia_private.attempts%rowtype;
 dept uuid; category text; label text; greeting text; fname text; seq int;
 response text; normalized text; now_local timestamp; previous_ask boolean:=false;
BEGIN
 IF p_phone !~ '^[0-9]{8,15}$' OR length(p_message_id) NOT BETWEEN 1 AND 180 OR p_event_at IS NULL
 OR p_event_at<now()-interval '2 minutes' OR p_event_at>now()+interval '10 seconds'
 OR p_secret !~ '^[a-f0-9]{64}$' THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.wa_new_contact_notice_settings WHERE id=1 AND webhook_secret=p_secret FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO cfg FROM lia_private.settings WHERE singleton AND enabled FOR SHARE;
 IF NOT FOUND OR cfg.activated_at IS NULL OR p_event_at<cfg.activated_at THEN RETURN NULL; END IF;
 -- Do not compete with the established away notice, even if it already sent.
 IF EXISTS(SELECT 1 FROM public.wa_support_away_window(now()) WHERE window_start IS NOT NULL)
 OR EXISTS(SELECT 1 FROM public.wa_support_away_window(p_event_at) WHERE window_start IS NOT NULL) THEN RETURN NULL; END IF;
 -- Preserve segregated reseller contacts, including legacy Brazilian phone formats.
 IF EXISTS(SELECT 1 FROM public.profiles p WHERE p.reseller_id IS NOT NULL
 AND public.wa_notice_phone_key(p.phone) IN (public.wa_notice_phone_key(p_phone),
 CASE WHEN p_phone~'^55[0-9]{2}9[0-9]{8}$' THEN substring(p_phone from 1 for 4)||substring(p_phone from 6)
 WHEN p_phone~'^55[0-9]{2}[6-9][0-9]{7}$' THEN substring(p_phone from 1 for 4)||'9'||substring(p_phone from 5) ELSE p_phone END))
 THEN RETURN NULL; END IF;
 SELECT * INTO cv FROM public.whatsapp_conversations WHERE phone=p_phone FOR UPDATE;
 IF NOT FOUND OR cv.status<>'open' OR cv.assigned_to IS NOT NULL OR cv.department_id IS NOT NULL OR cv.crm_transfer_pending THEN RETURN NULL; END IF;
 SELECT * INTO msg FROM public.whatsapp_messages WHERE phone=p_phone AND wapi_message_id=p_message_id AND direction='in' AND NOT from_me AND raw->>'_fbflix_verified_safe_reply'='true';
 IF NOT FOUND OR msg.message_type NOT IN ('text','image','audio','document','video') THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM lia_private.attempts WHERE source_message_id=p_message_id) OR
 EXISTS(SELECT 1 FROM public.wa_new_contact_notice_attempts WHERE source_message_id=p_message_id) OR
 EXISTS(SELECT 1 FROM public.wa_support_away_attempts WHERE source_message_id=p_message_id) THEN RETURN NULL; END IF;
 SELECT * INTO last_attempt FROM lia_private.attempts WHERE phone=p_phone ORDER BY created_at DESC LIMIT 1;
 previous_ask := FOUND AND last_attempt.kind='ask' AND last_attempt.status='sent' AND last_attempt.created_at>now()-interval '24 hours';
 IF FOUND AND last_attempt.created_at>now()-interval '24 hours' AND NOT previous_ask THEN RETURN NULL; END IF;
 -- Never interrupt a currently manual/recent conversation, or retry ambiguous sales sends.
 IF EXISTS(SELECT 1 FROM public.whatsapp_messages m WHERE m.phone=p_phone AND m.direction='out'
   AND m.created_at>now()-interval '24 hours' AND NOT EXISTS(SELECT 1 FROM lia_private.attempts a WHERE a.provider_message_id=m.wapi_message_id))
 THEN RETURN NULL; END IF;
 -- A user can opt out or request a human; no automated sales/marketing.
 normalized:=translate(lower(coalesce(msg.body,'')),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc');
 IF normalized~'^\s*(sair|stop|parar|descadastrar|nao quero receber)(\s|$)' THEN RETURN NULL; END IF;
 category:=lia_private.classify(msg.body);
 IF category IS NULL AND (previous_ask OR msg.message_type<>'text' OR normalized~'(humano|atendente|pessoa|falar com alguem)') THEN category:='suporte'; END IF;
 now_local:=p_event_at AT TIME ZONE 'America/Sao_Paulo';
 greeting:=CASE WHEN now_local::time<time '12:00' THEN 'Bom dia' WHEN now_local::time<time '18:00' THEN 'Boa tarde' ELSE 'Boa noite' END;
 fname:=split_part(btrim(coalesce(cv.contact_name,'')),' ',1);
 IF fname !~ '^[[:alpha:]]{2,24}$' THEN fname:=''; END IF;
 greeting:=greeting||CASE WHEN fname<>'' THEN ', '||fname ELSE '' END||'!';
 seq:=get_byte(decode(md5(p_message_id),'hex'),0)%3;
 IF category IS NOT NULL THEN
   SELECT d.id,d.name INTO dept,label FROM public.departments d WHERE lower(trim(d.name))=category AND d.active
   AND EXISTS(SELECT 1 FROM public.profiles p JOIN public.user_roles r ON r.user_id=p.user_id WHERE p.department_id=d.id AND r.role::text IN ('moderator','admin')) LIMIT 1;
   IF dept IS NULL THEN RETURN NULL; END IF;
   UPDATE public.whatsapp_conversations SET department_id=dept,crm_transfer_pending=true,
    lia_routed_at=now(),lia_routed_department_id=dept,lia_summary=CASE category WHEN 'assinaturas' THEN 'Assunto identificado: Safe BM, assinatura ou renovação.' WHEN 'comercial' THEN 'Assunto identificado: produtos, valores ou nova compra.' WHEN 'parcerias' THEN 'Assunto identificado: parceria ou revenda.' ELSE 'Assunto identificado: suporte, acesso, pedido ou solicitação de atendimento.' END,
    updated_at=now() WHERE phone=p_phone;
   response:=CASE WHEN previous_ask THEN 'Entendi! ' ELSE greeting||' ' END||
    CASE seq WHEN 0 THEN 'Vou encaminhar sua mensagem ao setor de '||label||' para dar continuidade.' WHEN 1 THEN 'Vou passar seu atendimento para '||label||'. Assim o pessoal já consegue te ajudar por aqui.' ELSE 'Vou direcionar sua conversa ao setor de '||label||', tudo bem?' END;
 ELSE
   response:=greeting||' '||CASE seq WHEN 0 THEN 'Tudo bem? Me conta como posso te ajudar. É sobre alguma compra, proxy, Safe BM ou suporte?' WHEN 1 THEN 'Como posso te ajudar hoje? Se for sobre proxy, Safe BM, uma compra ou outra dúvida, pode me contar por aqui.' ELSE 'Tudo certo? Me fala um pouquinho do que você precisa, pode ser sobre uma compra, assinatura, proxy ou suporte.' END;
 END IF;
 INSERT INTO lia_private.attempts(source_message_id,phone,kind) VALUES(p_message_id,p_phone,CASE WHEN category IS NULL THEN 'ask' ELSE 'route' END);
 RETURN response||E'\n\n*Lia | Atendimento FBFLIX*'||E'\nAtendimento digital';
END $fn$;
REVOKE ALL ON FUNCTION public.wa_lia_claim(text,text,timestamptz,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wa_lia_claim(text,text,timestamptz,text) TO service_role;
GRANT USAGE ON SCHEMA lia_private TO service_role;
GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA lia_private TO service_role;
CREATE OR REPLACE FUNCTION public.wa_lia_result(p_message_id text,p_status text,p_provider_id text)
RETURNS void LANGUAGE sql SET search_path='' AS $fn$
 UPDATE lia_private.attempts SET status=p_status,provider_message_id=p_provider_id
 WHERE source_message_id=p_message_id AND status='pending' AND p_status IN ('sent','failed','unknown','skipped')
$fn$;
REVOKE ALL ON FUNCTION public.wa_lia_result(text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wa_lia_result(text,text,text) TO service_role;
NOTIFY pgrst,'reload schema';
