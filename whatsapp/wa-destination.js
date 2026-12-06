// Destino de un envío de WhatsApp. Regla madre del runbook: JAMÁS se asume un
// país. Antes se quitaban los no-dígitos y listo: un local de 9 dígitos
// («653765305») salía hacia otro país (+65, Singapur) y «0034…» producía
// «0034…@c.us», un JID que no existe. Ahora solo vale:
//   - internacional explícito: +<dígitos> o 00<dígitos> (E.164: 8-15 dígitos,
//     el código de país nunca empieza por 0). Se toleran espacios, guiones,
//     puntos y paréntesis de formato.
//   - un JID completo de los que produce el propio WhatsApp. Los chats
//     entrantes ya llegan así: responderles no puede romperse.
// Todo lo demás se rechaza con un error que se puede enseñar tal cual.
//
// OJO: el bridge (whatsapp-bridge/index.js) y wa-send.cjs corren como procesos
// aparte desde ~/.claude/whatsapp-bridge/, una copia suelta sin acceso a este
// repo: llevan una COPIA de esta función entre marcadores
// `// >>> wa-destination` y `// <<< wa-destination`. tests/wa-destination.test.js
// comprueba que las tres se comportan igual: si tocas una, toca las tres.

function normalizeWaDestination(input) {
  const raw = String(input == null ? '' : input).trim()
  const shown = raw.length > 40 ? `${raw.slice(0, 40)}…` : raw
  if (!raw) return { ok: false, error: 'Destino de WhatsApp vacío.' }
  if (raw.indexOf('@') !== -1) {
    const at = raw.indexOf('@')
    const local = raw.slice(0, at)
    const server = raw.slice(at + 1).toLowerCase()
    let rx = null
    // switch y no un objeto: «…@constructor» no puede colarse por el prototipo.
    switch (server) {
      case 's.whatsapp.net':
      case 'c.us': rx = /^[1-9]\d{7,14}(:\d+)?$/; break
      case 'g.us': rx = /^\d+(-\d+)?$/; break
      case 'lid':
      case 'hosted.lid': rx = /^\d+(:\d+)?$/; break
      default: rx = null
    }
    if (!rx || !rx.test(local)) {
      return { ok: false, error: `Destino de WhatsApp no válido: «${shown}» no es un JID reconocido (…@s.whatsapp.net, …@c.us, …@g.us o …@lid con número internacional completo).` }
    }
    return { ok: true, jid: raw }
  }
  const compact = raw.replace(/[\s.()-]/g, '')
  let digits = ''
  if (compact.charAt(0) === '+') digits = compact.slice(1)
  else if (compact.slice(0, 2) === '00') digits = compact.slice(2)
  else {
    return { ok: false, error: `Destino de WhatsApp sin prefijo internacional: «${shown}». Escríbelo como +<país><número> o 00<país><número>; no se asume ningún país.` }
  }
  if (!/^[1-9]\d*$/.test(digits)) {
    return { ok: false, error: `Destino de WhatsApp no válido: «${shown}». Tras el + o el 00 solo van dígitos y el código de país no empieza por 0.` }
  }
  if (digits.length < 8 || digits.length > 15) {
    return { ok: false, error: `Destino de WhatsApp no válido: «${shown}» tiene ${digits.length} dígitos; un número internacional (E.164) tiene entre 8 y 15.` }
  }
  return { ok: true, jid: `${digits}@s.whatsapp.net` }
}

module.exports = { normalizeWaDestination }
