/** Accept explicit international +DDI (E.164), or the familiar Brazilian DDD + number. A bare 12–15 digit number already includes a country code.
 * Keep Brazilian local values compatible with legacy integrations; other countries
 * retain the explicit + prefix so later send functions cannot infer +55.
 */
export function whatsappE164(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 32) return null;
  const s=raw.trim();
  if (!/^\+?[0-9 ()-]+$/.test(s)) return null;
  let digits=s.replace(/\D/g,"");
  if (s.startsWith("+")) {
    if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  } else if(digits.length===10||digits.length===11) digits="55"+digits;
  else if(!/^[1-9]\d{11,14}$/.test(digits)) return null;
  if(digits.startsWith("55")&&!/^55[1-9]\d(?:[2-5]\d{7}|9\d{8})$/.test(digits))return null;
  return digits;
}
export function storedWhatsappPhone(raw:unknown):string|null {
  const canonical=whatsappE164(raw);
  return canonical?canonical.startsWith("55")?canonical.slice(2):"+"+canonical:null;
}
export const WHATSAPP_EXAMPLE="(11) 99999-9999 ou +351 9XX XXX XXX";
