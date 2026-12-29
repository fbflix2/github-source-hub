import {test} from 'node:test'; import assert from 'node:assert/strict';
import {adminProxyReclaim} from '../supabase/functions/_shared/admin-proxy-reclaim.ts';
const id='11111111-1111-4111-8111-111111111111', target='22222222-2222-4222-8222-222222222222', actor='33333333-3333-4333-8333-333333333333';
const base={id,user_id:target,type:'webshare',status:'active',raw_data:{webshare_proxy_id:'test-id',proxy_address:'192.0.2.5',order_id:'order',username:'test',password:'secret'},updated_at:'2026-12-28T00:00:00Z',auto_renew:true, included_in_ct_client_id:null};
function run(row=base,override={},race=false) {
 let changed=null, filters=[], readFilters=[];
 const client={from(table){assert.equal(table,'subscriptions');let write=false; return {
   select(){return this}, update(payload){write=true;changed=payload;return this},eq(k,v){(write?filters:readFilters).push([k,v]);return this},is(k,v){(write?filters:readFilters).push([k,v]);return this},async maybeSingle(){
    if(write)return {data:race?null:{id},error:null};
    return {data:row && readFilters.every(([k,v])=>row[k]===v)?row:null,error:null};
   }
 }}};
 const response=adminProxyReclaim({action:'admin-cancel-proxy',params:{subscription_id:id,target_user_id:target,confirm:true},supabaseAdmin:client,verifiedUserJwt:true,callerAdmin:true,user:{id:actor},corsHeaders:{},...override});
 return {response,get change(){return changed},filters,readFilters};
}
test('only verified real admin can reclaim',async()=>{for(const overrides of [{callerAdmin:false},{verifiedUserJwt:false},{user:null}]){const r=run(base,overrides);assert.equal((await r.response).status,403);assert.equal(r.change,null)}});
test('preview and explicit confirmation never mutate',async()=>{let r=run(base,{action:'admin-cancel-proxy-preview'});assert.equal((await (await r.response).json()).eligible,true);assert.equal(r.change,null);r=run(base,{params:{subscription_id:id,target_user_id:target,confirm:false}});assert.equal((await r.response).status,400);assert.equal(r.change,null)});
test('wrong customer, bundled and multi-proxy rejected',async()=>{for(const row of [{...base,user_id:actor},{...base,included_in_ct_client_id:id},{...base,type:'proxyfbflix_rotating'},{...base,raw_data:{...base.raw_data,proxies:{data:[{},{}]}}}]){const r=run(row);assert.ok([404,409].includes((await r.response).status));assert.equal(r.change,null)}});
test('success retains original stock IDs and history, stops renewal/notifications, quarantines',async()=>{const r=run();const response=await r.response;assert.equal(response.status,200);assert.equal((await response.json()).stock_status,'awaiting_provider_revocation');assert.equal(r.change.status,'cancelled');assert.equal(r.change.auto_renew,false);assert.equal(r.change.notifications_enabled,false);assert.equal(r.change.raw_data.security_hold,true);assert.equal(r.change.raw_data.admin_reclaimed,true);assert.equal(r.change.raw_data.username,undefined);assert.equal(r.change.raw_data.password,undefined);assert.equal(r.change.raw_data.order_id,'order');assert.equal(r.change.raw_data.webshare_proxy_id,'test-id');assert.equal(r.change.raw_data.admin_reclaimed_by,actor);assert.ok(r.filters.some(([k,v])=>k==='updated_at' && v===base.updated_at));assert.ok(r.filters.some(([k,v])=>k==='user_id' && v===target));});
test('retry is idempotent; conflicts fail closed',async()=>{let r=run({...base,status:'cancelled',raw_data:{...base.raw_data,security_hold:true,admin_reclaimed:true}});assert.equal((await r.response).status,200);assert.equal(r.change,null);r=run(base,{},true);assert.equal((await r.response).status,409)});
