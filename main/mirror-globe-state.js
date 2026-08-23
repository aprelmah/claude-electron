'use strict'

// Color del botón 🌐 de la topbar.
//
// Antes se pintaba azul con que el TÚNEL estuviera levantado, así que seguía
// azul después de que el móvil se desconectara: decía "hay acceso", no "hay
// alguien". La app ya sabe lo segundo (refresca las sesiones LAN cada 5 s y
// las de espejo llegan con context.mode === 'mirror'); aquí solo se decide qué
// significa, fuera del renderer, porque la suite corre sin Electron.
//
// Regla elegida (Luismi, 2026-08-23): rojo SOLO cuando se pierde algo que
// existía. Recién generado el QR, con nadie dentro todavía, no es una avería.

const KIND_OFF = 'off'
const KIND_OPEN = 'open'
const KIND_LIVE = 'live'
const KIND_LOST = 'lost'

function countMirrorSessions(sessions) {
  if (!Array.isArray(sessions)) return 0
  let n = 0
  for (const row of sessions) {
    if (String(row?.context?.mode || '') === 'mirror') n += 1
  }
  return n
}

// hadMirror es memoria: sin ella "nadie conectado" y "se ha desconectado" son
// el mismo estado y el botón no podría distinguirlos. La devuelve para que
// quien llame la guarde; se limpia sola al cerrarse el acceso.
function computeGlobeState({ tunnelState, lanRunning, mirrorCount, hadMirror, tunnelError } = {}) {
  const state = String(tunnelState || 'stopped')
  const count = Number(mirrorCount) > 0 ? Math.floor(Number(mirrorCount)) : 0
  const tunnelUp = state === 'running' || state === 'starting'
  const accessOpen = tunnelUp || lanRunning === true
  const seen = hadMirror === true

  if (state === 'error') {
    return {
      kind: KIND_LOST,
      hadMirror: seen,
      title: `Acceso por internet caído${tunnelError ? `: ${tunnelError}` : ''} — nadie puede conectar`
    }
  }
  if (count > 0) {
    return {
      kind: KIND_LIVE,
      hadMirror: true,
      title: count === 1
        ? 'Espejo conectado — alguien está viendo este terminal'
        : `${count} espejos conectados a este terminal`
    }
  }
  if (!accessOpen) {
    return { kind: KIND_OFF, hadMirror: false, title: 'Compartir esta sesión por internet' }
  }
  if (seen) {
    return { kind: KIND_LOST, hadMirror: true, title: 'El espejo se ha desconectado — el acceso sigue abierto' }
  }
  return { kind: KIND_OPEN, hadMirror: false, title: 'Acceso abierto — esperando a que alguien conecte' }
}

const GLOBE_API = {
  computeGlobeState,
  countMirrorSessions,
  KIND_OFF,
  KIND_OPEN,
  KIND_LIVE,
  KIND_LOST
}

if (typeof module !== 'undefined' && module.exports) module.exports = GLOBE_API
if (typeof window !== 'undefined') window.MirrorGlobeState = GLOBE_API
