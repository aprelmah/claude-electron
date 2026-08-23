'use strict'

// Gobierna el tamaño del PTY compartido entre el Mac y los espejos (política
// tmux `window-size latest`: mientras haya un espejo, SU rejilla manda).
//
// Existe porque la primera implementación (2026-08-23) hizo esto inline en
// main.js y salió FATAL en la prueba real por dos agujeros que un módulo puro
// habría cazado en tests:
//   1. El restore era INSTANTÁNEO al desconectar: cada reconexión del móvil
//      (bloquear pantalla, cambiar de app) provocaba restore+resize — tormenta
//      de redibujados del TUI en los dos lados.
//   2. Nadie avisaba a la VISTA del Mac: su xterm seguía enorme con el TUI
//      pintando en una esquina y el resto lleno de restos.
//
// De aquí salen TODAS las decisiones; main.js solo pone los callbacks reales.
// Timers inyectables para que la suite no espere relojes de verdad.

const DEFAULT_GRACE_MS = 8000

function createMirrorSizeGovernor({
  graceMs = DEFAULT_GRACE_MS,
  resize,        // (cols, rows) → redimensiona el PTY real
  notifyView,    // ({active, cols, rows}) → el xterm del Mac sigue la rejilla
  notifyHost,    // (mensaje) → aviso humano en el Mac (pty-notice)
  getHostSize,   // () → {cols, rows} deseados por el Mac (se leen al restaurar)
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout
} = {}) {
  let active = false
  let current = null
  let restoreTimer = null

  const safe = (fn, ...args) => { try { fn?.(...args) } catch {} }

  function cancelRestore() {
    if (restoreTimer == null) return
    safe(clearTimeoutFn, restoreTimer)
    restoreTimer = null
  }

  function restoreNow() {
    cancelRestore()
    if (!active) return
    active = false
    current = null
    const host = getHostSize?.() || {}
    const cols = Math.floor(Number(host.cols)) || 80
    const rows = Math.floor(Number(host.rows)) || 30
    safe(resize, cols, rows)
    safe(notifyView, { active: false, cols, rows })
    safe(notifyHost, '🪞 Espejo desconectado — el terminal vuelve a tu tamaño.')
  }

  return {
    // El espejo pide SU rejilla (ya clampada por el ws-server).
    request(cols, rows) {
      const c = Math.floor(Number(cols)) || 0
      const r = Math.floor(Number(rows)) || 0
      if (c < 20 || r < 5) return false
      cancelRestore()
      const first = !active
      const changed = !current || current.cols !== c || current.rows !== r
      active = true
      current = { cols: c, rows: r }
      if (!changed) return true
      safe(resize, c, r)
      safe(notifyView, { active: true, cols: c, rows: r })
      // El aviso humano solo la primera vez: girar el móvil no es noticia.
      if (first) safe(notifyHost, `🪞 El móvil manda el tamaño del terminal (${c}×${r}). Se restaura al desconectar.`)
      return true
    },
    // Un espejo se engancha: si había un restore en cuenta atrás, se anula —
    // ES el caso reconexión, y sin esta gracia cada bloqueo de pantalla del
    // móvil redibujaba el TUI dos veces.
    attach() {
      cancelRestore()
    },
    // Un espejo se suelta. Solo cuando no queda NINGUNO arranca la cuenta
    // atrás; si vuelve antes, attach() la anula y no pasa nada de nada.
    detach(watchersLeft) {
      if (!active) return
      if (Number(watchersLeft) > 0) return
      cancelRestore()
      restoreTimer = setTimeoutFn(() => { restoreTimer = null; restoreNow() }, graceMs)
    },
    // El PTY murió: no hay nada que restaurar y ningún timer debe sobrevivir.
    dispose() {
      cancelRestore()
      active = false
      current = null
    },
    isActive() { return active },
    currentSize() { return current ? { ...current } : null }
  }
}

module.exports = { createMirrorSizeGovernor, DEFAULT_GRACE_MS }
