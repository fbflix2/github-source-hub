import { describe, expect, it } from "bun:test";
import {
  IMPERSONATION_AUTH_KEY, IMPERSONATION_TAB_KEY, IMPERSONATION_TARGET_KEY,
  IMPERSONATION_TOKEN_HASH_KEY, initializeImpersonationContext, pinImpersonationTarget,
  readImpersonationContext, matchesImpersonationTarget, consumeImpersonationToken,
} from "../src/lib/impersonation-context";

const admin = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const customer = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
function storage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    removeItem: key => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}
describe("consulta e acesso administrativo isolados por cliente", () => {
  it("mantém a sessão normal sem flag", () => {
    const s = storage();
    const context = initializeImpersonationContext(new URL("https://example.test/orders"), s);
    expect(context).toEqual({ active: false, target: null });
    expect(matchesImpersonationTarget(context, admin)).toBe(true);
  });
  it("limpa qualquer token antigo apenas na aba de cliente", () => {
    const s = storage();
    s.setItem(IMPERSONATION_AUTH_KEY, "token-antigo");
    pinImpersonationTarget(s, customer);
    expect(s.getItem(IMPERSONATION_AUTH_KEY)).toBeNull();
    const url = new URL(`https://example.test/?impersonated=1&impersonation_target=${customer}#${IMPERSONATION_TOKEN_HASH_KEY}=token-teste`);
    const context = initializeImpersonationContext(url, s);
    expect(url.search).toBe("");
    expect(context).toEqual({ active: true, target: customer });
    expect(matchesImpersonationTarget(context, admin)).toBe(false);
    expect(matchesImpersonationTarget(context, customer)).toBe(true);
    expect(consumeImpersonationToken(url, context)).toBe("token-teste");
    expect(url.hash).toBe("");
  });
  it("recusa o retorno de um alvo diferente do fixado", () => {
    const s = storage();
    pinImpersonationTarget(s, customer);
    const url = new URL(`https://example.test/?impersonated=1&impersonation_target=${admin}#${IMPERSONATION_TOKEN_HASH_KEY}=token-teste`);
    const context = initializeImpersonationContext(url, s);
    expect(context).toEqual({ active: true, target: null });
    expect(matchesImpersonationTarget(context, admin)).toBe(false);
    expect(matchesImpersonationTarget(context, customer)).toBe(false);
    expect(consumeImpersonationToken(url, context)).toBeNull();
    expect(url.hash).toBe("");
  });
  it("falha fechado em aba legada sem ID, inclusive após recarregar", () => {
    const s = storage();
    s.setItem(IMPERSONATION_TAB_KEY, "1");
    const context = initializeImpersonationContext(new URL("https://example.test/?impersonated=1"), s);
    expect(matchesImpersonationTarget(context, admin)).toBe(false);
    expect(readImpersonationContext(s).target).toBeNull();
  });
  it("mantém o cliente esperado em recarga, não libera outra conta", () => {
    const s = storage();
    s.setItem(IMPERSONATION_TAB_KEY, "1"); s.setItem(IMPERSONATION_TARGET_KEY, customer);
    const context = initializeImpersonationContext(new URL("https://example.test/subscriptions"), s);
    expect(matchesImpersonationTarget(context, admin)).toBe(false);
    expect(matchesImpersonationTarget(context, customer)).toBe(true);
    expect(matchesImpersonationTarget(context, null)).toBe(false);
  });
  it("não aceita token solto em aba comum", () => {
    const url = new URL(`https://example.test/#${IMPERSONATION_TOKEN_HASH_KEY}=token-teste`);
    expect(consumeImpersonationToken(url, readImpersonationContext(storage()))).toBeNull();
    expect(url.hash).toBe("");
  });
});
