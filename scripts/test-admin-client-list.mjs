// Runs without a Supabase session: node scripts/test-admin-client-list.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const source = readFileSync(new URL('../src/pages/admin/AdminClientes.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  const fetchClients = async () => {');
const end = source.indexOf('  const formatCurrency = ', start);
assert.ok(start >= 0 && end > start, 'fetchClients not found');
const transpiled = ts.transpileModule(source.slice(start, end) + '\nreturn fetchClients;', {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
  reportDiagnostics: true,
});
assert.equal((transpiled.diagnostics || []).filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);
const complete = {
  id: 'p1', user_id: 'u1', full_name: 'Cliente Completo', cpf: 'synthetic',
  birth_date: '2000-01-01', rua: 'Rua Teste', numero: '1', bairro: 'Teste',
  cidade: 'Teste', estado: 'SP', cep: 'synthetic', phone: 'synthetic',
  balance: 25, status: 'active', created_at: '2026-01-01', first_login_at: '2026-02-01',
};
const incomplete = { ...complete, id: 'p2', user_id: 'u2', full_name: 'Cliente Parcial', phone: null, balance: 0, first_login_at: null };
const setters = ['Loading','LoadError','Clients','TotalClients','TotalInBase','ClientsWithBalance','ActiveSubscriptions','RecentOrders','ActiveClients','OrderCodeMap'];
async function run({ fail, canViewFinance = true } = {}) {
  const state = {}, selections = [];
  const bad = { data: null, error: { code: '42P17', message: 'fixture policy error' } };
  const dataFor = (table, selection, from = 0) => {
    if (table === 'profiles') {
      selections.push(selection);
      if (fail === 'profiles-first') return bad;
      if (fail === 'profiles-second') {
        if (from === 0) return { data: Array.from({ length: 1000 }, (_, i) => ({ ...complete, id: 'p'+i, user_id: 'u'+i })), error: null };
        return bad;
      }
      return { data: [complete, incomplete], error: null };
    }
    if (fail === table) return bad;
    if (table === 'subscriptions') return { data: [{ user_id: 'u1', status: 'active' }], error: null };
    if (table === 'orders') return { data: selection === 'code, user_id' ? [{ code: 'PED-1', user_id: 'u1' }] : [{ user_id: 'u1', total: 25, status: 'completed' }], error: null };
    return { data: [], error: null };
  };
  const supabase = {
    from(table) {
      let sel = '', from = 0;
      const q = {
        select(x) { sel = x; return q; }, order() { return q; },
        eq() { return q; }, in() { return q; }, gte() { return q; },
        range(a) { from = a; return q; },
        then(resolve, reject) { return Promise.resolve(dataFor(table, sel, from)).then(resolve, reject); },
      };
      return q;
    },
    functions: { invoke: async () => fail === 'auth' ? bad : ({ data: { emails: { u1: 'u1@example.invalid', u2: 'u2@example.invalid', u3: 'u3@example.invalid' } }, error: null }) },
  };
  const setup = new Function(...['supabase','canViewFinance','toast','console',...setters.map(k=>'set'+k)], transpiled.outputText);
  const fetchClients = setup(supabase, canViewFinance, { error() {} }, { error() {} }, ...setters.map(k=>v=>{state[k]=v}));
  await fetchClients();
  return { state, selections };
}
const success = await run();
assert.equal(success.state.LoadError, false);
assert.equal(success.state.Loading, false);
assert.equal(success.state.Clients.length, 3);
assert.deepEqual(success.state.Clients.map(c=>[c.full_name,c.profile_complete,c.balance]), [
  ['Cliente Completo', true, 25], ['Cliente Parcial', false, 0], [null, false, 0],
]);
assert.equal(success.state.TotalClients, 1);
assert.equal(success.state.TotalInBase, 3);
assert.equal(success.state.ClientsWithBalance, 1);
assert.equal(success.state.ActiveSubscriptions, 1);
assert.equal(success.state.ActiveClients, 1);
const moderator = await run({ canViewFinance: false });
assert.equal(moderator.state.LoadError, false);
assert.ok(moderator.selections.every(s=>!s.split(',').includes('balance') && !s.split(',').includes('email')));
assert.ok(moderator.state.Clients.every(c=>c.balance===0));
for (const fail of ['profiles-first','profiles-second','auth','subscriptions','orders']) {
  const {state} = await run({fail});
  assert.equal(state.LoadError, true, fail);
  assert.equal(state.Loading, false, fail);
  assert.equal(state.Clients, undefined, fail+' must not publish auth-only/partial list');
  assert.equal(state.TotalInBase, undefined, fail+' must not publish false metrics');
}
console.log('PASS: customer list, moderator scope and explicit errors (7 scenarios)');
