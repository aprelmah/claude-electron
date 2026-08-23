'use strict'

// Ajuste, zoom y reintento del espejo en el móvil.
//
// Existe fuera de lan-mirror.html por la misma razón que
// mirror-connection-status.js: la suite corre sin navegador, así que lo que
// DECIDE se testea aquí y la página solo mide el DOM y aplica el resultado.
// El servidor lo inyecta al servir la página (sin endpoint nuevo, sin require).
//
// Historia del enfoque (2026-08-23): primero se encogía la letra para encajar
// la rejilla del MAC en el móvil — dos pruebas reales lo tumbaron (letra
// ilegible y gestos peleándose con xterm). Lo que funciona es lo que hace tmux
// con `window-size latest`: el PTY se adapta al cliente pequeño y el TUI
// REFLUYE a su ancho. El móvil elige una letra legible, calcula SU rejilla y
// se la pide al host; el Mac ve esa misma rejilla mientras dure el espejo.

const FONT_MIN = 8
const FONT_MAX = 40
const FONT_DEFAULT = 14
// Techos de la rejilla que el móvil puede pedir. El suelo no es estético: por
// debajo de 20×5 los TUI se rompen o directamente abortan; el techo evita que
// un cliente malicioso o roto pida una rejilla gigante al PTY del host.
const GRID_MIN_COLS = 20
const GRID_MAX_COLS = 400
const GRID_MIN_ROWS = 5
const GRID_MAX_ROWS = 200
// La escalera de siempre; al agotarla NO se abandona: se sigue llamando cada
// RETRY_STEADY_MS. El acceso del espejo dura horas y rendirse a los 45 s
// obligaba a volver al Mac con el permiso todavía vivo.
const RETRY_LADDER_MS = [1000, 2000, 4000, 8000, 15000]
const RETRY_STEADY_MS = 25000

// null y '' NO son ceros: son "no me lo han dicho". Number() los convierte en 0
// y eso hacía pasar por caducado un acceso del que no sabíamos nada.
function finite(value) {
  if (value === null || value === undefined || value === '') return NaN
  const n = Number(value)
  return Number.isFinite(n) ? n : NaN
}

// Cuánto ocupa una celda por píxel de fuente, medido del terminal REAL ya
// pintado. Se mide en vez de suponerse porque depende de la fuente que el
// móvil acabe usando: un 0.6 supuesto descuadra la rejilla en Android.
function computeCellRatios({ width, height, cols, rows, fontSize } = {}) {
  const w = finite(width)
  const h = finite(height)
  const c = finite(cols)
  const r = finite(rows)
  const fs = finite(fontSize)
  if (!(w > 0) || !(h > 0) || !(c > 0) || !(r > 0) || !(fs > 0)) return null
  return { w: w / (c * fs), h: h / (r * fs) }
}

function clampFontSize(size, min = FONT_MIN, max = FONT_MAX) {
  const value = finite(size)
  const lo = finite(min)
  const hi = finite(max)
  if (Number.isNaN(value)) return null
  const bottom = Number.isNaN(lo) ? FONT_MIN : lo
  const top = Number.isNaN(hi) ? FONT_MAX : hi
  return Math.max(bottom, Math.min(top, Math.round(value)))
}

// La rejilla que cabe en la pantalla del MÓVIL con la letra elegida. Es la
// inversa del enfoque viejo: la letra ya no se sacrifica — se fija legible y
// de ella sale la rejilla que se le pide al host.
function computePhoneGrid({ availWidth, availHeight, fontSize, ratios } = {}) {
  const aw = finite(availWidth)
  const ah = finite(availHeight)
  const fs = finite(fontSize)
  const rw = finite(ratios?.w)
  const rh = finite(ratios?.h)
  if (!(aw > 0) || !(ah > 0) || !(fs > 0) || !(rw > 0) || !(rh > 0)) return null
  return clampGrid({
    cols: Math.floor(aw / (fs * rw)),
    rows: Math.floor(ah / (fs * rh))
  })
}

// La comparten el móvil (antes de pedir) y el SERVIDOR (antes de obedecer):
// lo que llega por un WebSocket no se aplica a un PTY sin pasar por aquí.
function clampGrid({ cols, rows } = {}) {
  const c = finite(cols)
  const r = finite(rows)
  if (Number.isNaN(c) || Number.isNaN(r)) return null
  return {
    cols: Math.max(GRID_MIN_COLS, Math.min(GRID_MAX_COLS, Math.floor(c))),
    rows: Math.max(GRID_MIN_ROWS, Math.min(GRID_MAX_ROWS, Math.floor(r)))
  }
}

// Zoom por botones: un píxel por toque. Nunca por debajo del ajuste — bajar de
// ahí no enseña más, solo encoge la letra dejando hueco muerto.
function stepFontSize(current, delta, { fit, min = FONT_MIN, max = FONT_MAX } = {}) {
  const value = finite(current)
  if (Number.isNaN(value)) return null
  const floorSize = finite(fit)
  const bottom = Number.isNaN(floorSize) ? min : Math.max(min, Math.min(floorSize, max))
  return clampFontSize(value + (finite(delta) || 0), bottom, max)
}

// Pinza: la distancia entre los dedos multiplica el tamaño con el que empezó
// el gesto (no el actual, o el zoom se acelera solo).
function pinchFontSize({ base, startDistance, distance, fit, min = FONT_MIN, max = FONT_MAX } = {}) {
  const b = finite(base)
  const start = finite(startDistance)
  const now = finite(distance)
  if (!(b > 0) || !(start > 0) || !(now > 0)) return null
  const floorSize = finite(fit)
  const bottom = Number.isNaN(floorSize) ? min : Math.max(min, Math.min(floorSize, max))
  return clampFontSize(b * (now / start), bottom, max)
}

function computeRetryDelay(attempt, { ladder = RETRY_LADDER_MS, steady = RETRY_STEADY_MS } = {}) {
  const n = finite(attempt)
  const steps = Array.isArray(ladder) && ladder.length ? ladder : RETRY_LADDER_MS
  const tail = finite(steady) || RETRY_STEADY_MS
  if (Number.isNaN(n) || n < 0) return steps[0]
  if (n < steps.length) return steps[n]
  return tail
}

// El tamaño de letra guardado, validado. Existe por un bug real: la página
// hacía Number(localStorage.getItem(...)) y en el PRIMER arranque eso es
// Number(null) = 0, que clampFontSize sube al MÍNIMO (8px) en vez de caer al
// por defecto (14). Resultado: la letra legible del diseño no se vio nunca.
function parseSavedFontSize(raw) {
  if (raw === null || raw === undefined || raw === '') return null
  const value = Number(raw)
  if (!Number.isFinite(value)) return null
  const size = Math.round(value)
  if (size < FONT_MIN || size > FONT_MAX) return null
  return size
}

// Deslizar con el dedo = mover el historial. xterm.js NO trae scroll táctil
// del scrollback (issues #594 y #5377, abiertos desde hace años): en Android el
// toque muere en el canvas. Se implementa con term.scrollLines(); aquí vive la
// aritmética (píxeles → líneas con resto acumulado, e inercia del vuelo).
function stepSwipe(carry, deltaPx, cellHeightPx) {
  const dy = finite(deltaPx)
  const ch = finite(cellHeightPx)
  const base = finite(carry) || 0
  if (Number.isNaN(dy) || !(ch > 0)) return { lines: 0, carry: base }
  // Dedo hacia arriba (dy<0) → contenido sube → se leen líneas POSTERIORES
  // (scrollLines positivo). El resto fraccional se acumula: sin él, un
  // deslizamiento lento de menos de una celda por evento no movería nada.
  const total = base + (-dy / ch)
  const lines = Math.trunc(total)
  return { lines, carry: total - lines }
}

// El TUI de claude vive en PANTALLA ALTERNATIVA (?1049h, medido 2026-08-23):
// ahí el scrollback NO existe y scrollLines es un no-op estructural — todo un
// día de gestos perfectos moviendo nada. Lo que sí escucha es la RUEDA como
// eventos de ratón SGR (?1006h): el deslizamiento se traduce a informes de
// rueda y es el TUI quien desliza su transcripción, igual que el trackpad en
// el Mac. 64 = rueda arriba (leer atrás), 65 = rueda abajo.
function buildWheelReports(lines, col, row) {
  const n = Math.trunc(Number(lines) || 0)
  if (!n) return ''
  const c = Math.max(1, Math.trunc(Number(col) || 1))
  const r = Math.max(1, Math.trunc(Number(row) || 1))
  const button = n > 0 ? 65 : 64
  const one = `\u001b[<${button};${c};${r}M`
  return one.repeat(Math.min(80, Math.abs(n)))
}

// La inercia decae geométricamente y muere bajo el umbral: sin mínimo, el
// vuelo se arrastraría en fracciones invisibles durante segundos.
function decayVelocity(v, { factor = 0.92, min = 0.4 } = {}) {
  const value = finite(v)
  if (Number.isNaN(value)) return 0
  const next = value * (finite(factor) || 0.92)
  return Math.abs(next) < (finite(min) || 0.4) ? 0 : next
}

// Cuánto le queda al acceso. Relativo a propósito: la hora absoluta dependería
// del huso y no se podría testear sin ponerle uno al runner.
function describeAccessLeft(expiresAt, now) {
  const expires = finite(expiresAt)
  const current = finite(now)
  if (Number.isNaN(expires) || Number.isNaN(current)) return { ms: null, text: '', urgent: false }
  const ms = expires - current
  if (ms <= 0) return { ms: 0, text: 'acceso caducado — genera un QR nuevo en el Mac', urgent: true }
  const minutes = Math.floor(ms / 60000)
  if (minutes < 60) {
    const label = minutes <= 1 ? 'menos de 1 min' : `${minutes} min`
    return { ms, text: `acceso ${label}`, urgent: minutes < 15 }
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return { ms, text: `acceso ${hours} h${rest ? ` ${rest} min` : ''}`, urgent: false }
}

// Igual que mirror-connection-status.js: el mismo fichero se carga por
// require() en la suite y se INYECTA tal cual dentro de lan-mirror.html.
const VIEW_API = {
  computeCellRatios,
  computePhoneGrid,
  clampGrid,
  clampFontSize,
  stepFontSize,
  pinchFontSize,
  parseSavedFontSize,
  stepSwipe,
  decayVelocity,
  buildWheelReports,
  computeRetryDelay,
  describeAccessLeft,
  FONT_MIN,
  FONT_MAX,
  FONT_DEFAULT,
  RETRY_LADDER_MS,
  RETRY_STEADY_MS
}

if (typeof module !== 'undefined' && module.exports) module.exports = VIEW_API
if (typeof window !== 'undefined') window.MirrorViewFit = VIEW_API
