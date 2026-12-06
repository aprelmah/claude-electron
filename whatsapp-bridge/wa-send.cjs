#!/usr/bin/env node
// Uso: node wa-send.cjs <+paisnumero | 00paisnumero | jid> '<mensaje>'   (mensaje tambien por stdin)
// Envia WhatsApp via bridge Baileys de POWER-AGENT (127.0.0.1:3031). No imprime el token.
// El destino tiene que ser internacional explicito: un numero local NO se envia (no se asume pais).
const fs=require("fs"),http=require("http"),os=require("os"),p=require("path");

// >>> wa-destination (COPIA de whatsapp/wa-destination.js: este script corre suelto desde
// ~/.claude/whatsapp-bridge/ sin acceso al repo. tests/wa-destination.test.js vigila que se comporte igual.)
function normalizeWaDestination(input) {
  const raw = String(input == null ? '' : input).trim();
  const shown = raw.length > 40 ? `${raw.slice(0, 40)}…` : raw;
  if (!raw) return { ok: false, error: 'Destino de WhatsApp vacío.' };
  if (raw.indexOf('@') !== -1) {
    const at = raw.indexOf('@');
    const local = raw.slice(0, at);
    const server = raw.slice(at + 1).toLowerCase();
    let rx = null;
    switch (server) {
      case 's.whatsapp.net':
      case 'c.us': rx = /^[1-9]\d{7,14}(:\d+)?$/; break;
      case 'g.us': rx = /^\d+(-\d+)?$/; break;
      case 'lid':
      case 'hosted.lid': rx = /^\d+(:\d+)?$/; break;
      default: rx = null;
    }
    if (!rx || !rx.test(local)) {
      return { ok: false, error: `Destino de WhatsApp no válido: «${shown}» no es un JID reconocido (…@s.whatsapp.net, …@c.us, …@g.us o …@lid con número internacional completo).` };
    }
    return { ok: true, jid: raw };
  }
  const compact = raw.replace(/[\s.()-]/g, '');
  let digits = '';
  if (compact.charAt(0) === '+') digits = compact.slice(1);
  else if (compact.slice(0, 2) === '00') digits = compact.slice(2);
  else {
    return { ok: false, error: `Destino de WhatsApp sin prefijo internacional: «${shown}». Escríbelo como +<país><número> o 00<país><número>; no se asume ningún país.` };
  }
  if (!/^[1-9]\d*$/.test(digits)) {
    return { ok: false, error: `Destino de WhatsApp no válido: «${shown}». Tras el + o el 00 solo van dígitos y el código de país no empieza por 0.` };
  }
  if (digits.length < 8 || digits.length > 15) {
    return { ok: false, error: `Destino de WhatsApp no válido: «${shown}» tiene ${digits.length} dígitos; un número internacional (E.164) tiene entre 8 y 15.` };
  }
  return { ok: true, jid: `${digits}@s.whatsapp.net` };
}
// <<< wa-destination

if(!process.argv[2]){console.log("ERR faltan args: node wa-send.cjs <+paisnumero> '<mensaje>'");process.exit(1);}
// El destino se valida ANTES de leer el token o el mensaje: un local ambiguo no llega ni a preparar el envio.
const dest=normalizeWaDestination(process.argv[2]);
if(!dest.ok){console.log("ERR "+dest.error);process.exit(1);}
const TOKEN=fs.readFileSync(p.join(os.homedir(),".claude","whatsapp-bridge",".auth-token"),"utf8").trim();
let msg=process.argv.slice(3).join(" ");
if(!msg){try{msg=fs.readFileSync(0,"utf8");}catch{}}
msg=msg.replace(/\s+$/,"");
if(!msg){console.log("ERR faltan args: node wa-send.cjs <+paisnumero> '<mensaje>'");process.exit(1);}
const body=Buffer.from(JSON.stringify({to:dest.jid,message:msg}));
const r=http.request({host:"127.0.0.1",port:3031,method:"POST",path:"/send/text",
  headers:{"Content-Type":"application/json","Content-Length":body.length,"X-Auth-Token":TOKEN},timeout:15000},
  x=>{let d="";x.on("data",c=>d+=c);x.on("end",()=>console.log(x.statusCode,d));});
r.on("error",e=>console.log("ERR",e.message));
r.on("timeout",()=>{r.destroy();console.log("ERR timeout (bridge caido / POWER-AGENT cerrado?)");});
r.write(body);r.end();
