// Regression fixture. Run with `node tests/finance-security.integration.cjs` in a dev environment where @electric-sql/pglite is installed. No production database or gateway is accessed.

const assert=require('node:assert/strict'); const {PGlite}=require('@electric-sql/pglite');
const migration=require('node:fs').readFileSync(require('node:path').join(__dirname,'../supabase/migrations/20261228130000_atomic_wallet_order_security.sql'),'utf8');
const db=new PGlite(); const q=sql=>db.exec(sql); const u='11111111-1111-4111-8111-111111111111',v='22222222-2222-4222-8222-222222222222', product='33333333-3333-4333-8333-333333333333', a='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', b='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', c='cccccccc-cccc-4ccc-8ccc-cccccccccccc', d='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
(async()=>{
await q("CREATE ROLE authenticated;CREATE ROLE anon;CREATE ROLE service_role BYPASSRLS;CREATE SCHEMA auth;CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;CREATE SCHEMA signup_security;CREATE FUNCTION signup_security.allowed(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;CREATE FUNCTION public.is_staff(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;CREATE TABLE public.profiles(user_id uuid PRIMARY KEY,status text,balance numeric,proxy_fixed_price numeric,proxy_price_multiplier numeric,department text);CREATE TABLE public.orders(id uuid default gen_random_uuid() PRIMARY KEY,user_id uuid,code text,status text,subtotal numeric,discount numeric,total numeric,payment_method text,coupon_code text,created_at timestamptz default now(),partner_id uuid,reseller_id uuid,push_notified_at timestamptz);CREATE TABLE public.products(id uuid PRIMARY KEY,available boolean,price numeric,icon_type text,stock integer,reseller_cost numeric);CREATE TABLE public.order_items(id uuid default gen_random_uuid() PRIMARY KEY,order_id uuid,product_id uuid,quantity integer,price numeric);CREATE TABLE public.coupons(id uuid PRIMARY KEY,code text,reseller_id uuid,status text,expires_at timestamptz,max_uses integer,used_count integer,product_id uuid,discount_type text,discount_value numeric);CREATE TABLE public.resellers(id uuid PRIMARY KEY,status text,slug text,user_id uuid,balance_credits numeric,updated_at timestamptz);CREATE TABLE public.order_bumps(product_id uuid,bump_product_id uuid,active boolean,fixed_price numeric,discount_percent numeric);CREATE TABLE public.payments(id uuid default gen_random_uuid() PRIMARY KEY,user_id uuid,order_id uuid,amount numeric,status text,gateway text,gateway_reference text,metadata jsonb);CREATE TABLE public.safebm_external_orders(order_id uuid,user_id uuid,expected_amount numeric,state text);CREATE TABLE public.wallet_transactions(user_id uuid,type text,title text,amount numeric,balance_after numeric,reference_id text);CREATE FUNCTION public.get_reseller_checkout_prices(text,uuid[]) RETURNS TABLE(product_id uuid,final_price numeric,enabled boolean) LANGUAGE sql AS $$SELECT null::uuid,null::numeric,false WHERE false$$;GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated,service_role;GRANT USAGE ON SCHEMA auth TO authenticated,anon,service_role;CREATE TABLE public.reseller_credit_ledger(reseller_id uuid,type text,amount numeric,balance_after numeric,reference_id uuid,description text);GRANT ALL ON public.reseller_credit_ledger TO service_role;"); await q(migration); await q(migration); assert.equal((await db.query('select finance_client_guards_enabled() enabled')).rows[0].enabled,false); await q('update financial_security_rollout set enforce_client_writes=true'); assert.equal((await db.query('select finance_client_guards_enabled() enabled')).rows[0].enabled,true); console.log('migration twice OK; dormant flag and activation confirmed');
await q(`INSERT INTO profiles VALUES('${u}','active',100,NULL,1,NULL),('${v}','active',100,NULL,1,NULL);
INSERT INTO products VALUES('${product}',true,25,'perfil',100,10);
INSERT INTO orders(id,user_id,code,status,subtotal,discount,total) VALUES('${a}','${u}','GOOD','processing',25,0,25),('${b}','${u}','LOW','processing',5,0,5),('${c}','${v}','FOREIGN','processing',25,0,25),('${d}','${u}','COUPON','processing',25,24,1);
INSERT INTO order_items(order_id,product_id,quantity,price) VALUES('${a}','${product}',1,25),('${b}','${product}',1,5),('${c}','${product}',1,25),('${d}','${product}',1,25)`);
await q(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${u}',false)`);
await assert.rejects(q(`UPDATE profiles SET status='blocked' WHERE user_id='${u}'`));
await assert.rejects(q(`UPDATE profiles SET department='admin' WHERE user_id='${u}'`));
await assert.rejects(q(`UPDATE orders SET status='completed' WHERE id='${a}'`));
await assert.rejects(q(`INSERT INTO orders(user_id,code,status,subtotal,discount,total) VALUES('${u}','INSERT','completed',25,0,25)`));
await assert.rejects(q(`INSERT INTO payments(user_id,amount,status) VALUES('${u}',1,'pending')`));
await assert.rejects(q(`SELECT checkout_wallet_order('${b}')`));
await assert.rejects(q(`SELECT checkout_wallet_order('${c}')`));
await assert.rejects(q(`SELECT checkout_wallet_order('${d}')`));
await q(`SELECT checkout_wallet_order('${a}')`); await q(`SELECT checkout_wallet_order('${a}')`);
await q('RESET ROLE'); let rows=(await db.query(`SELECT balance FROM profiles WHERE user_id='${u}'`)).rows;assert.equal(Number(rows[0].balance),75);
rows=(await db.query('SELECT count(*) n FROM wallet_checkout_receipts')).rows;assert.equal(Number(rows[0].n),1);
rows=(await db.query('SELECT count(*) n FROM wallet_transactions')).rows;assert.equal(Number(rows[0].n),1);
await assert.rejects(q(`INSERT INTO payments(user_id,order_id,amount,status) VALUES('${u}','${c}',25,'pending')`));
await assert.rejects(q(`INSERT INTO payments(user_id,order_id,amount,status) VALUES('${u}','${b}',5,'pending')`));
await q(`INSERT INTO payments(id,user_id,amount,status,gateway,gateway_reference,metadata) VALUES('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','${u}',10,'pending','openpix','fixture','{"type":"wallet_recharge"}')`); 
let ret=await db.query(`SELECT finance_credit_verified_recharge('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','openpix',10,'fixture') s`);assert.equal(ret.rows[0].s,'completed');
ret=await db.query(`SELECT finance_credit_verified_recharge('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','openpix',10,'fixture') s`);assert.equal(ret.rows[0].s,'already_completed');
rows=(await db.query(`SELECT balance FROM profiles WHERE user_id='${u}'`)).rows;assert.equal(Number(rows[0].balance),85);

const e='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', f='ffffffff-ffff-4fff-8fff-ffffffffffff';
const g='11111111-1111-4111-8111-111111111112', h='11111111-1111-4111-8111-111111111113';
await q(`INSERT INTO orders(id,user_id,code,status,subtotal,discount,total) VALUES('${f}','${u}','EXTERNAL','processing',25,0,25),('${g}','${u}','TAMPER','processing',25,0,25); INSERT INTO order_items(order_id,product_id,quantity,price) VALUES('${f}','${product}',1,25),('${g}','${product}',1,25)`);
await q(`SET ROLE service_role; INSERT INTO payments(id,user_id,order_id,amount,status,gateway,gateway_reference) VALUES('${h}','${u}','${f}',25,'pending','openpix','valid'); UPDATE payments SET status='completed' WHERE id='${h}'; RESET ROLE`);
assert.equal((await db.query(`SELECT status FROM payments WHERE id='${h}'`)).rows[0].status,'completed');
await q(`INSERT INTO payments(user_id,order_id,amount,status,gateway,gateway_reference) VALUES('${u}','${g}',25,'pending','openpix','tamper'); UPDATE order_items SET quantity=2 WHERE order_id='${g}'`);
await assert.rejects(q(`UPDATE payments SET status='completed' WHERE order_id='${g}'`));
assert.equal((await db.query(`SELECT status FROM payments WHERE order_id='${g}'`)).rows[0].status,'pending');


const rr='11111111-1111-4111-8111-111111111114', pp='11111111-1111-4111-8111-111111111115';
await q(`INSERT INTO resellers(id,status,slug,user_id,balance_credits) VALUES('${rr}','active','fixture','${v}',20); INSERT INTO payments(id,user_id,amount,status,gateway,gateway_reference,metadata) VALUES('${pp}','${v}',10,'pending','stripe','fixture2','{"type":"wallet_recharge"}')`);
assert.equal((await db.query(`SELECT finance_credit_verified_recharge('${pp}','stripe',10,'fixture2') s`)).rows[0].s,'completed');
assert.equal(Number((await db.query(`SELECT balance_credits FROM resellers WHERE id='${rr}'`)).rows[0].balance_credits),30);
assert.equal(Number((await db.query(`SELECT balance FROM profiles WHERE user_id='${v}'`)).rows[0].balance),100);
assert.equal((await db.query(`SELECT reference_id FROM reseller_credit_ledger WHERE reseller_id='${rr}'`)).rows[0].reference_id,pp);

console.log('PASS: status guard, UUID reseller conversion; legitimate gateway and changed snapshot; migration idempotence, direct order status+payment insert denied, amount/owner/coupon denied, atomic debit and replay, wrong external proof denied');
})().catch(e=>{console.error(e.message,e.detail??'',e.where??'',e.position??'');process.exitCode=1}).finally(()=>db.close());