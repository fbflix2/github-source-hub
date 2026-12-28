// Pure helpers shared by the Edge Function and tests; do not log codes.
export function normalizePhone(raw: unknown): string|null {
 if(typeof raw!=="string"||raw.length>32||! /^[+0-9 ()-]+$/.test(raw)) return null;
 const s=raw.trim(); let d=s.replace(/\D/g,"");
 if (s.startsWith("+")) { if(!/^[1-9]\d{7,14}$/.test(d))return null; }
 else if(d.length===10||d.length===11)d="55"+d;
 else if(!/^55\d{10,11}$/.test(d))return null;
 if(d.startsWith("55")&&!/^55[1-9]\d(?:[2-5]\d{7}|9\d{8})$/.test(d))return null;
 return d;
}
export function code6(): string {
 const bytes=new Uint32Array(1); const limit=Math.floor(2**32/1000000)*1000000;
 do {crypto.getRandomValues(bytes)}while(bytes[0]>=limit);
 return String(bytes[0]%1000000).padStart(6,"0");
}
export async function digest(secret:string,parts:string[]):Promise<string>{
 const enc=new TextEncoder();
 const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const out=await crypto.subtle.sign("HMAC",key,enc.encode(JSON.stringify(parts)));
 return Array.from(new Uint8Array(out),x=>x.toString(16).padStart(2,"0")).join("");
}
export function messageFor(code:string):string{
 return "FBFLIX | Confirmação de cadastro\n\nSeu código é: "+code+"\nVálido por 10 minutos. Não compartilhe este código. Se você não solicitou, ignore a mensagem.";
}
export function acceptedDelivery(ok:boolean,payload:any):boolean {
 if(!ok||!payload||typeof payload!=="object"||payload.error===true||payload.success===false)return false;
 return payload.error===false||payload.success===true||typeof(payload.key?.id||payload.message?.key?.id||payload.messageId||payload.id)==="string";
}