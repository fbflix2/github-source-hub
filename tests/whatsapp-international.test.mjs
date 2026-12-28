import assert from "node:assert/strict";
import { whatsappE164, storedWhatsappPhone } from "../src/lib/whatsapp-phone.ts";
import { normalizePhone } from "../supabase/functions/signup-whatsapp-verification/otp.ts";
import { normalizeWooviPhone } from "../supabase/functions/_shared/woovi-customer.ts";
const examples=[
 ["+351 960 410 680","+351960410680","351960410680"],
 ["351 960 410 680","+351960410680","351960410680"],
 ["+1 (202) 555-0123","+12025550123","12025550123"],
 ["+44 7700 900123","+447700900123","447700900123"],
 ["+354 555 1234","+3545551234","3545551234"],
 ["(19) 99508-1355","19995081355","5519995081355"],
 ["+55 (19) 99508-1355","19995081355","5519995081355"],
 ["(19) 3555-1234","1935551234","551935551234"]
];
for(const [input,stored,canonical] of examples){
 assert.equal(storedWhatsappPhone(input),stored);
 assert.equal(whatsappE164(input),canonical);
 assert.equal(normalizePhone(stored),canonical);
 assert.equal(normalizeWooviPhone(stored),"+"+canonical);
}
for(const bad of ["","1234","++351960410680","+0351960410680","+1234567890123456","abc","+55 (19) 19508-1355","351-ABC-680"]){
 assert.equal(storedWhatsappPhone(bad),null);
}
console.log("PASS: 8 international/Brazil formats and 8 invalid formats; compatible with OTP and Woovi.");
