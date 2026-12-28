import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
const source = (path: string) => readFileSync(new URL("../"+path, import.meta.url), "utf8");

test("selected customer identity is checked before the OTP gate mounts", () => {
 const app=source("src/App.tsx");
 expect(app).toContain("impersonation.active && (!user || !matchesImpersonationTarget(impersonation, user.id))");
 expect(app.indexOf("impersonation.active && (!user")).toBeLessThan(app.indexOf("<SignupWhatsAppGate"));
 expect(app).toContain("impersonated={impersonation.active}");
 expect(app).toContain('supabase.auth.signOut(impersonation.active ? { scope: "local" } : undefined)');
});
test("impersonated pending customers cannot initiate code or confirmation in the UI",()=>{
 const gate=source("src/components/SignupWhatsAppGate.tsx");
 expect(gate).toContain("if(impersonated||busy||seconds||!phone.trim())return;");
 expect(gate).toContain("if(impersonated||busy||!challenge");
 expect(gate).toContain("Esta conta ainda aguarda a confirmação do WhatsApp pelo próprio cliente.");
 expect(gate).toContain("Confirme seu WhatsApp");
});
test("financial endpoints retain OTP checks before payment actions",()=>{
 for(const n of ["create-pix-payment","create-card-payment","stripe-card-payment","appmax-card-payment"]){
   const s=source("supabase/functions/"+n+"/index.ts");
   expect(s).toContain("signupWhatsAppGuard(userId, corsHeaders)");
   expect(s.indexOf("const signupDenied =")).toBeLessThan(s.indexOf("await req.json()",s.indexOf("const userId =")));
   expect(s).toContain("if (signupDenied) return signupDenied;");
 }
});
