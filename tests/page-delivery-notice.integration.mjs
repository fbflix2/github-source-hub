import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const {PGlite}=await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const db=new PGlite();
await db.exec(`
CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;
CREATE TABLE public.profiles(user_id uuid PRIMARY KEY,full_name text,phone text,reseller_id uuid,status text,staff boolean);
CREATE FUNCTION public.is_staff(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT COALESCE((SELECT staff FROM public.profiles WHERE user_id=$1),false)$$;
CREATE TABLE public.products(id uuid PRIMARY KEY,icon_type text);
CREATE TABLE public.orders(id uuid PRIMARY KEY,user_id uuid,code text,status text,proof boolean);
CREATE FUNCTION public.asset_order_payment_proof(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT COALESCE((SELECT proof FROM public.orders WHERE id=$1),false)$$;
CREATE TABLE public.order_items(id uuid PRIMARY KEY,order_id uuid,product_id uuid,quantity integer,delivery_data jsonb);
CREATE TABLE public.page_requests(id uuid PRIMARY KEY,order_item_id uuid,user_id uuid,order_code text,quantity integer,status text,profile_links text[],confirmed_at timestamptz,confirmed_by uuid,updated_at timestamptz);
CREATE TABLE public.whatsapp_logs(id uuid PRIMARY KEY,user_id uuid,phone text,message_sent text,status text,event_key text,metadata jsonb,message_type text,wapi_message_id text,updated_at timestamptz,error_message text);
INSERT INTO public.profiles VALUES('00000000-0000-0000-0000-000000000001','Operador',null,null,'active',true),('00000000-0000-0000-0000-000000000002','Cliente Teste','19999999999',null,'active',false),('00000000-0000-0000-0000-000000000003','Revenda Teste','19999999998','00000000-0000-0000-0000-000000000001','active',false);
INSERT INTO public.products VALUES('00000000-0000-0000-0000-000000000011','page'),('00000000-0000-0000-0000-000000000012','proxy');
`);
await db.exec(readFileSync(new URL("../supabase/migrations/20261228192500_page_delivery_notice.sql",import.meta.url),"utf8"));
const uid=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
async function fixture(n,{client=2,proof=true,status="completed",product=11,requestStatus="pending"}={}){
 await db.query("INSERT INTO orders VALUES($1,$2,$3,$4,$5)",[uid(n+100),uid(client),"ORD-TEST-"+n,status,proof]);
 await db.query("INSERT INTO order_items VALUES($1,$2,$3,1,'{}')",[uid(n+200),uid(n+100),uid(product)]);
 await db.query("INSERT INTO page_requests VALUES($1,$2,$3,$4,1,$5,ARRAY['https://www.facebook.com/teste','https://example.com/ignore'],NULL,NULL,NULL)",[uid(n),uid(n+200),uid(client),"ORD-TEST-"+n,requestStatus]);
}
const claim=async(n,operator=1)=>(await db.query("SELECT public.confirm_page_and_claim_notice($1,$2,'Página exemplo') AS a",[uid(n),uid(operator)])).rows[0].a;
await fixture(21);const a=await claim(21);assert.equal(a.claimed,true);assert.equal(a.notice_status,"pending");assert.equal(a.phone,"5519999999999");assert.match(a.message,/Página exemplo/);assert.doesNotMatch(a.message,/example\.com/);assert.equal((await db.query("SELECT status FROM page_requests WHERE id=$1",[uid(21)])).rows[0].status,"confirmed");assert.equal((await db.query("SELECT delivery_data->>'pageName' name FROM order_items WHERE id=$1",[uid(221)])).rows[0].name,"Página exemplo");
assert.equal((await claim(21)).claimed,false);
await db.query("SELECT public.finish_page_delivery_notice($1,'sent','fake-provider')",[uid(21)]);assert.equal((await claim(21)).notice_status,"sent");assert.equal((await db.query("SELECT count(*)::int n FROM whatsapp_logs")).rows[0].n,1);
await fixture(22,{proof:false});await assert.rejects(claim(22),/validar a compra/);
await fixture(23,{product:12});await assert.rejects(claim(23),/validar a compra/);
await fixture(24);await assert.rejects(claim(24,2),/não autorizado/);
await fixture(25,{client:3});assert.equal((await claim(25)).notice_status,"skipped");assert.equal((await db.query("SELECT count(*)::int n FROM whatsapp_logs")).rows[0].n,1);
await fixture(26,{requestStatus:"confirmed"});await assert.rejects(claim(26),/já processada/);
await fixture(27,{status:"abandoned"});await assert.rejects(claim(27),/validar a compra/);
assert.equal((await db.query("SELECT has_function_privilege('authenticated','public.confirm_page_and_claim_notice(uuid,uuid,text)','EXECUTE') allowed")).rows[0].allowed,false);
await fixture(28);await claim(28);await db.query("SELECT public.finish_page_delivery_notice($1,'unknown',null)",[uid(28)]);assert.equal((await claim(28)).notice_status,"unknown");assert.equal((await claim(28)).claimed,false);
await db.close();console.log("PASS page delivery: verified purchase, authorization, confirmation, duplicate, failure, reseller and immutable recipient cases.");
