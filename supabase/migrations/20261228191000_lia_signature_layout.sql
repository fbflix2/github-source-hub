-- Adjust Lia's signature layout; leave routing, authorization and deduplication unchanged.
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
 RETURN '*Lia* | Atendimento FBFLIX'||E'\n'||response;
END $fn$;
NOTIFY pgrst,'reload schema';
