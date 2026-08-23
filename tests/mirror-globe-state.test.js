'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { computeGlobeState, countMirrorSessions } = require('../main/mirror-globe-state')

// Por qué existe: el 🌐 se pintaba azul con que el TÚNEL estuviera levantado, o
// sea "hay acceso", no "hay alguien". Seguía azul con el móvil desconectado.
// La decisión vive fuera del renderer porque la suite corre sin Electron.

test('cuenta solo las sesiones en modo espejo', () => {
  assert.equal(countMirrorSessions([
    { context: { mode: 'mirror' } },
    { context: { mode: 'session' } },
    { context: {} },
    {}
  ]), 1)
  assert.equal(countMirrorSessions(null), 0)
})

test('sin acceso abierto el botón está apagado', () => {
  const s = computeGlobeState({ tunnelState: 'stopped', lanRunning: false, mirrorCount: 0, hadMirror: false })
  assert.equal(s.kind, 'off')
})

test('acceso recién abierto y nadie dentro NO es una avería', () => {
  const s = computeGlobeState({ tunnelState: 'running', lanRunning: true, mirrorCount: 0, hadMirror: false })
  assert.equal(s.kind, 'open')
})

test('con alguien conectado el botón está vivo y lo recuerda', () => {
  const s = computeGlobeState({ tunnelState: 'running', lanRunning: true, mirrorCount: 1, hadMirror: false })
  assert.equal(s.kind, 'live')
  assert.equal(s.hadMirror, true)
  assert.match(s.title, /Espejo conectado/)
})

test('el rojo es para lo que se PIERDE: había espejo y ya no', () => {
  const s = computeGlobeState({ tunnelState: 'running', lanRunning: true, mirrorCount: 0, hadMirror: true })
  assert.equal(s.kind, 'lost')
  assert.equal(s.hadMirror, true)
  assert.match(s.title, /desconectado/)
})

test('cerrar el acceso limpia la memoria: no queda rojo eterno', () => {
  const s = computeGlobeState({ tunnelState: 'stopped', lanRunning: false, mirrorCount: 0, hadMirror: true })
  assert.equal(s.kind, 'off')
  assert.equal(s.hadMirror, false)
})

test('el túnel caído es rojo aunque nunca se conectara nadie', () => {
  const s = computeGlobeState({ tunnelState: 'error', lanRunning: true, mirrorCount: 0, hadMirror: false, tunnelError: 'cloudflared murió' })
  assert.equal(s.kind, 'lost')
  assert.match(s.title, /cloudflared murió/)
})

test('varios espejos se cuentan en el título', () => {
  const s = computeGlobeState({ tunnelState: 'running', lanRunning: true, mirrorCount: 2, hadMirror: true })
  assert.equal(s.kind, 'live')
  assert.match(s.title, /2 espejos/)
})

test('solo LAN, sin túnel: también hay acceso que perder', () => {
  const abierto = computeGlobeState({ tunnelState: 'stopped', lanRunning: true, mirrorCount: 0, hadMirror: false })
  assert.equal(abierto.kind, 'open')
  const perdido = computeGlobeState({ tunnelState: 'stopped', lanRunning: true, mirrorCount: 0, hadMirror: true })
  assert.equal(perdido.kind, 'lost')
})

// El módulo se carga como <script src> en index.html y comparte ámbito global
// con renderer.js: si no está en la lista, el botón se queda como estaba.
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.join(__dirname, '..')

test('index.html carga el módulo antes que renderer.js', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  const globe = html.indexOf('main/mirror-globe-state.js')
  const renderer = html.indexOf('src="renderer.js"')
  assert.ok(globe > 0, 'falta el <script> del módulo')
  assert.ok(globe < renderer, 'debe cargarse antes que renderer.js')
})

test('el renderer lo usa cualificado, nunca por destructuring', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer.js'), 'utf8')
  assert.match(src, /window\.MirrorGlobeState\.computeGlobeState/)
  assert.doesNotMatch(src, /const\s*\{[^}]*computeGlobeState/)
})

test('el CSS tiene el rojo del botón', () => {
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8')
  assert.match(css, /#btn-share-internet\.lost/)
})
