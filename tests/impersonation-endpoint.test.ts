import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

const admin = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const moderator = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const reseller = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const customer = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const blocked = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const unrelated = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const resellerAccount = "r1";
const origin = "https://fbflix.com.br";
const source = readFileSync(new URL("../supabase/functions/impersonate-user/index.ts", import.meta.url), "utf8");
const transpiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture(callerId: string, aal = "aal2") {
  const users = [admin, moderator, reseller, customer, blocked, unrelated].map(id => ({
    id, email: id + "@example.test", created_at: "2026-12-24T00:00:00Z",
    banned_until: id === blocked ? "2100-01-01T00:00:00Z" : null,
  }));
  const rows: Record<string, Record<string, any>[]> = {
    profiles: users.map(u => ({
      user_id: u.id, full_name: u.id === customer ? "Cliente certo" : u.id,
      created_at: u.created_at, status: u.id === blocked ? "blocked" : "active",
      balance: u.id === customer ? 0 : 7.65,
      reseller_id: u.id === customer ? resellerAccount : null,
    })),
    user_roles: [{user_id: admin,role: "admin"},{user_id: moderator,role:"moderator"}],
    resellers: [{user_id: reseller,id: resellerAccount,status:"active"}],
    orders: [{user_id:customer,reseller_id:resellerAccount,id:"order"}],
    subscriptions: [
      { id:"wrong",user_id:admin,name:"Admin",status:"cancelled",type:"proxy",reseller_id:null },
      { id:"own",user_id:customer,name:"Cliente",status:"active",type:"proxy",reseller_id:resellerAccount },
      { id:"other-reseller",user_id:customer,name:"Outra carteira",status:"cancelled",type:"proxy",reseller_id:"r2" },
      { id:"blocked",user_id:blocked,name:"Bloqueado",status:"active",type:"proxy",reseller_id:null },
    ],
  };
  let generatedLinks = 0;
  function from(table: string) {
    let filtered = [...(rows[table] ?? [])];
    let selection = "";
    let offset = 0;
    let take = Infinity;
    const read = () => {
      const result = filtered.slice(offset, offset + take).map(row =>
        Object.fromEntries(selection.split(",").map(k => k.trim()).filter(Boolean).map(k => [k, row[k]])));
      return { data: result, count: filtered.length, error: null };
    };
    const query = {
      select: (fields: string) => { selection = fields; if (table === "subscriptions") expect(fields.includes("raw_data")).toBe(false); return query; },
      eq: (field: string, value: unknown) => { filtered = filtered.filter(r => r[field] === value); return query; },
      in: (field: string, values: unknown[]) => { filtered = filtered.filter(r => values.includes(r[field])); return query; },
      limit: (n: number) => { take = n; return query; },
      range: (first: number,last: number) => { offset = first; take = last-first+1; return query; },
      order: () => query,
      maybeSingle: async () => ({ data: read().data[0] ?? null, error: null }),
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(read()).then(resolve),
    };
    return query;
  }
  const callerClient = { auth: { getUser: async () => ({ data: { user: users.find(u => u.id === callerId) }, error: null }) } };
  const serviceClient = {
    from,
    auth: { admin: {
      getUserById: async (id: string) => ({ data: { user: users.find(u => u.id === id) }, error: null }),
      generateLink: async () => { generatedLinks++; return { data: { properties: { hashed_token: "fixture-single-use-token" } }, error: null }; },
    } },
  };
  let handler: (req: Request) => Promise<Response>;
  const fakeDeno = {
    env: { get: (name: string) => name === "SUPABASE_URL" ? "https://example.test" : "fixture" },
    serve: (callback: typeof handler) => { handler = callback; },
  };
  const fakeRequire = () => ({ createClient: (_url: string, key: string, options: any) =>
    options?.global?.headers?.Authorization ? callerClient : serviceClient });
  new Function("require","exports","Deno",transpiled)(fakeRequire,{},fakeDeno);
  const jwt = ["e30", Buffer.from(JSON.stringify({ aal })).toString("base64url"), "test-signature"].join(".");
  const invoke = async (target: string, action: string = "preview") => {
    const response = await handler(new Request("https://example.test",{
      method:"POST",headers:{Authorization:"Bearer "+jwt,"Content-Type":"application/json"},
      body:JSON.stringify({ target_user_id:target,action,admin_origin:origin }),
    }));
    return { status:response.status, data:await response.json() };
  };
  return { invoke, generatedLinks: () => generatedLinks };
}

describe("impersonate-user autoriza a identidade e a consulta", () => {
  it("retorna apenas o cliente selecionado e não a conta do administrador", async () => {
    const f = fixture(admin);
    const r = await f.invoke(customer);
    expect(r.status).toBe(200);
    expect(r.data.profile.balance).toBe(0);
    expect(r.data.target_user_id).toBe(customer);
    expect(r.data.subscriptions.map((s: any) => s.id)).toEqual(["own","other-reseller"]);
    expect(r.data.total).toBe(2);
    expect(r.data.active).toBe(1);
    expect(f.generatedLinks()).toBe(0);
  });
  it("consulta bloqueado sem gerar link ou desbloquear", async () => {
    const f = fixture(admin);
    expect((await f.invoke(blocked)).data.profile.status).toBe("blocked");
    expect((await f.invoke(blocked,"access")).status).toBe(403);
    expect(f.generatedLinks()).toBe(0);
  });
  it("impede acesso administrativo sem MFA", async () => {
    const f = fixture(admin,"aal1");
    expect((await f.invoke(customer)).status).toBe(403);
    expect(f.generatedLinks()).toBe(0);
  });
  it("impede moderador assumir identidade ou ver saldo", async () => {
    const f = fixture(moderator);
    expect((await f.invoke(customer)).data.profile.balance).toBeNull();
    expect((await f.invoke(customer,"access")).status).toBe(403);
    expect(f.generatedLinks()).toBe(0);
  });
  it("isola a carteira do revendedor e nega alvo externo", async () => {
    const f = fixture(reseller);
    const r = await f.invoke(customer);
    expect(r.status).toBe(200);
    expect(r.data.subscriptions.map((s: any) => s.id)).toEqual(["own"]);
    expect(r.data.profile.balance).toBeNull();
    expect((await f.invoke(unrelated)).status).toBe(403);
    expect((await f.invoke(customer,"access")).status).toBe(403);
  });
  it("proíbe assumir a identidade de uma conta da equipe", async () => {
    const f = fixture(admin);
    expect((await f.invoke(moderator,"access")).status).toBe(403);
    expect(f.generatedLinks()).toBe(0);
  });
  it("vincula o link válido criado pelo administrador ao ID exato", async () => {
    const f = fixture(admin);
    const r = await f.invoke(customer,"access");
    expect(r.status).toBe(200);
    expect(r.data.target_user_id).toBe(customer);
    const destination = new URL(new URL(r.data.url).searchParams.get("redirect_to"));
    expect(destination.origin).toBe(origin);
    expect(destination.searchParams.get("impersonation_target")).toBe(customer);
    expect(f.generatedLinks()).toBe(1);
  });
});
