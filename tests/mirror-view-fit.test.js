'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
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
  RETRY_STEADY_MS
} = require('../main/mirror-view-fit')

// Por qué existe: dos pruebas reales tumbaron el enfoque "encoger la letra
// hasta que quepa la rejilla del Mac". El modelo vigente es el de tmux: el
// móvil fija una letra legible, calcula SU rejilla y se la pide al host, que
// redimensiona el PTY y el TUI refluye. Aquí se blinda esa aritmética y el
// clamp que protege al PTY de una rejilla absurda llegada por el WS.

test('los ratios de celda se miden del terminal real, no se suponen', () => {
  const ratios = computeCellRatios({ width: 480, height: 600, cols: 80, rows: 40, fontSize: 10 })
  assert.equal(ratios.w, 0.6)
  assert.equal(ratios.h, 1.5)
})

test('sin medida válida no hay ratios (nadie inventa un 0.6)', () => {
  assert.equal(computeCellRatios({ width: 0, height: 600, cols: 80, rows: 40, fontSize: 10 }), null)
  assert.equal(computeCellRatios({ width: 480, height: 600, cols: 0, rows: 40, fontSize: 10 }), null)
  assert.equal(computeCellRatios(), null)
})

test('la rejilla del móvil sale de SU pantalla y SU letra, no del Mac', () => {
  // Pantalla 390×600 útiles, letra 14, celda medida 0.6×1.5.
  const grid = computePhoneGrid({ availWidth: 390, availHeight: 600, fontSize: 14, ratios: { w: 0.6, h: 1.5 } })
  assert.deepEqual(grid, { cols: 46, rows: 28 })
})

test('subir la letra da menos columnas: el TUI refluye, la letra no se sacrifica', () => {
  const ratios = { w: 0.6, h: 1.5 }
  const normal = computePhoneGrid({ availWidth: 390, availHeight: 600, fontSize: 14, ratios })
  const grande = computePhoneGrid({ availWidth: 390, availHeight: 600, fontSize: 18, ratios })
  assert.ok(grande.cols < normal.cols)
  assert.ok(grande.rows < normal.rows)
})

test('sin datos suficientes no hay rejilla y la página no pide nada', () => {
  assert.equal(computePhoneGrid({ availWidth: 0, availHeight: 600, fontSize: 14, ratios: { w: 0.6, h: 1.5 } }), null)
  assert.equal(computePhoneGrid({ availWidth: 390, availHeight: 600, fontSize: 14 }), null)
  assert.equal(computePhoneGrid(), null)
})

test('el clamp protege al PTY: ni rejillas rotas ni gigantes ni enanas', () => {
  assert.deepEqual(clampGrid({ cols: 5, rows: 2 }), { cols: 20, rows: 5 })
  assert.deepEqual(clampGrid({ cols: 9999, rows: 9999 }), { cols: 400, rows: 200 })
  assert.deepEqual(clampGrid({ cols: 46.9, rows: 28.7 }), { cols: 46, rows: 28 })
  assert.equal(clampGrid({ cols: 'x', rows: 20 }), null)
  assert.equal(clampGrid(), null)
})

test('una pantalla diminuta con letra enorme queda en el suelo 20×5, no rompe', () => {
  const grid = computePhoneGrid({ availWidth: 100, availHeight: 80, fontSize: 40, ratios: { w: 0.6, h: 1.5 } })
  assert.deepEqual(grid, { cols: 20, rows: 5 })
})

test('la letra por defecto es legible de serie', () => {
  assert.ok(FONT_DEFAULT >= 13)
})

test('clampFontSize redondea y encierra', () => {
  assert.equal(clampFontSize(11.6), 12)
  assert.equal(clampFontSize(2), FONT_MIN)
  assert.equal(clampFontSize(999), FONT_MAX)
  assert.equal(clampFontSize('no'), null)
})

test('los botones de letra se mueven de uno en uno dentro de los límites', () => {
  assert.equal(stepFontSize(14, 1, {}), 15)
  assert.equal(stepFontSize(FONT_MIN, -1, {}), FONT_MIN)
  assert.equal(stepFontSize(FONT_MAX, 1, {}), FONT_MAX)
})

test('la pinza multiplica el tamaño con el que EMPEZÓ el gesto', () => {
  assert.equal(pinchFontSize({ base: 10, startDistance: 100, distance: 200 }), 20)
  // 14 × (100/200) = 7 → por debajo del mínimo legible, se queda en él.
  assert.equal(pinchFontSize({ base: 14, startDistance: 200, distance: 100 }), FONT_MIN)
  assert.equal(pinchFontSize({ base: 10, startDistance: 0, distance: 100 }), null)
})

test('el reintento sigue la escalera y luego NO se rinde nunca', () => {
  assert.equal(computeRetryDelay(0), 1000)
  assert.equal(computeRetryDelay(4), 15000)
  assert.equal(computeRetryDelay(5), RETRY_STEADY_MS)
  assert.equal(computeRetryDelay(500), RETRY_STEADY_MS)
  assert.equal(computeRetryDelay(-3), 1000)
})

test('el aviso de caducidad es relativo (sin huso horario que testear)', () => {
  const now = 1000000
  assert.equal(describeAccessLeft(now + 3 * 3600000 + 52 * 60000, now).text, 'acceso 3 h 52 min')
  assert.equal(describeAccessLeft(now + 2 * 3600000, now).text, 'acceso 2 h')
  assert.equal(describeAccessLeft(now + 8 * 60000, now).text, 'acceso 8 min')
  assert.equal(describeAccessLeft(now + 8 * 60000, now).urgent, true)
  assert.equal(describeAccessLeft(now + 30 * 60000, now).urgent, false)
  assert.equal(describeAccessLeft(now + 30000, now).text, 'acceso menos de 1 min')
  assert.equal(describeAccessLeft(now - 1, now).text, 'acceso caducado — genera un QR nuevo en el Mac')
  assert.equal(describeAccessLeft(null, now).text, '')
})

// El módulo llega a la página por INYECCIÓN del marcador al servirla, igual que
// el de diagnóstico. Si alguien lo renombra o suelta el <script>, el espejo
// vuelve a no encajar y ningún otro test se entera.
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.join(__dirname, '..')

test('la página espejo conserva el marcador de inyección de la vista', () => {
  const html = fs.readFileSync(path.join(ROOT, 'lan-mirror.html'), 'utf8')
  assert.match(html, /\/\*__MIRROR_VIEW_MODULE__\*\//)
  assert.match(html, /MirrorViewFit/)
})

test('el ws-server sustituye también el marcador de la vista', () => {
  const server = fs.readFileSync(path.join(ROOT, 'main', 'ws-server.js'), 'utf8')
  assert.match(server, /__MIRROR_VIEW_MODULE__/)
  assert.match(server, /mirror-view-fit\.js/)
})

test('el módulo se expone en el navegador sin require ni module', () => {
  const vm = require('node:vm')
  const src = fs.readFileSync(path.join(ROOT, 'main', 'mirror-view-fit.js'), 'utf8')
  const win = {}
  vm.runInContext(src, vm.createContext({ window: win }))
  assert.equal(typeof win.MirrorViewFit?.computePhoneGrid, 'function')
  assert.equal(typeof win.MirrorViewFit?.computeRetryDelay, 'function')
})

test('la página ya no puede rendirse tras la escalera de reintentos', () => {
  const html = fs.readFileSync(path.join(ROOT, 'lan-mirror.html'), 'utf8')
  assert.doesNotMatch(html, /RETRY_DELAYS/)
  assert.match(html, /scheduleRetry\(delay\)/)
  assert.match(html, /btn-retry/)
})

// Scroll táctil propio: xterm.js no trae scroll táctil del scrollback
// (issues #594/#5377) — la tercera prueba real lo confirmó. La aritmética del
// gesto vive en el módulo y se blinda aquí.
test('dedo hacia arriba = leer líneas posteriores; hacia abajo = historial', () => {
  // Dedo sube 40 px con celda de 20 px → 2 líneas hacia delante.
  assert.deepEqual(stepSwipe(0, -40, 20), { lines: 2, carry: 0 })
  // Dedo baja 40 px → 2 líneas hacia atrás (historial).
  assert.deepEqual(stepSwipe(0, 40, 20), { lines: -2, carry: 0 })
})

test('el resto fraccional se acumula: los deslizamientos lentos también mueven', () => {
  let r = stepSwipe(0, -8, 20)      // 0.4 líneas → aún nada
  assert.equal(r.lines, 0)
  r = stepSwipe(r.carry, -8, 20)    // 0.8 → aún nada
  assert.equal(r.lines, 0)
  r = stepSwipe(r.carry, -8, 20)    // 1.2 → una línea, resto 0.2
  assert.equal(r.lines, 1)
  assert.ok(Math.abs(r.carry - 0.2) < 1e-9)
})

test('datos rotos no mueven nada ni pierden el resto', () => {
  assert.deepEqual(stepSwipe(0.5, 'x', 20), { lines: 0, carry: 0.5 })
  assert.deepEqual(stepSwipe(0.5, -10, 0), { lines: 0, carry: 0.5 })
})

test('la inercia decae y MUERE: nada de arrastrarse en fracciones invisibles', () => {
  let v = 10
  let steps = 0
  while (v !== 0 && steps < 200) { v = decayVelocity(v); steps += 1 }
  assert.equal(v, 0)
  assert.ok(steps < 60, `debería morir en menos de un segundo de frames (${steps})`)
  assert.equal(decayVelocity('x'), 0)
  assert.equal(decayVelocity(0.1), 0)
})

// El bug del primer arranque: Number(null) = 0 y el clamp lo subía a 8px — la
// letra legible del diseño no se vio nunca en el móvil.
test('parseSavedFontSize: null/basura/fuera de rango → null (cae al DEFAULT), válido → entero', () => {
  assert.equal(parseSavedFontSize(null), null)
  assert.equal(parseSavedFontSize(''), null)
  assert.equal(parseSavedFontSize('abc'), null)
  assert.equal(parseSavedFontSize('0'), null)
  assert.equal(parseSavedFontSize('999'), null)
  assert.equal(parseSavedFontSize('14'), 14)
  assert.equal(parseSavedFontSize('16.6'), 17)
  assert.equal(parseSavedFontSize(String(FONT_MIN)), FONT_MIN)
})


// El descubrimiento que cerró el día: claude vive en pantalla alternativa
// (sin scrollback — scrollLines era un no-op) y escucha la RUEDA como ratón
// SGR. El deslizamiento se traduce a informes de rueda para el TUI del host.
test('la rueda SGR: positivo = abajo (65), negativo = arriba (64), coords 1-based', () => {
  const ESC = String.fromCharCode(27)
  assert.equal(buildWheelReports(2, 5, 7), `${ESC}[<65;5;7M${ESC}[<65;5;7M`)
  assert.equal(buildWheelReports(-1, 5, 7), `${ESC}[<64;5;7M`)
  assert.equal(buildWheelReports(0, 5, 7), '')
  assert.equal(buildWheelReports('x', 5, 7), '')
})

test('la rueda se acota: un vuelo largo no puede inundar el PTY', () => {
  const out = buildWheelReports(500, 1, 1)
  assert.equal((out.match(/M/g) || []).length, 80)
})

test('coordenadas rotas caen a 1;1, jamás a 0 o negativas', () => {
  const ESC = String.fromCharCode(27)
  assert.equal(buildWheelReports(1, 0, -3), `${ESC}[<65;1;1M`)
  assert.equal(buildWheelReports(1, null, 'x'), `${ESC}[<65;1;1M`)
})
