'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMirrorSizeGovernor } = require('../main/mirror-size-governor')

// Por qué existe: la primera versión del "el móvil manda el tamaño" vivía
// inline en main.js y salió FATAL en la prueba real — restore instantáneo en
// cada reconexión (tormenta de redibujados) y la vista del Mac sin enterarse.
// Reloj inyectado: los timers se disparan A MANO, la suite no espera.

function makeHarness({ graceMs = 8000 } = {}) {
  const calls = { resizes: [], views: [], notices: [] }
  const timers = []
  const gov = createMirrorSizeGovernor({
    graceMs,
    resize: (cols, rows) => calls.resizes.push({ cols, rows }),
    notifyView: (info) => calls.views.push(info),
    notifyHost: (msg) => calls.notices.push(msg),
    getHostSize: () => ({ cols: 190, rows: 45 }),
    setTimeoutFn: (fn, ms) => { const id = timers.length; timers.push({ fn, ms, cleared: false }); return id },
    clearTimeoutFn: (id) => { if (timers[id]) timers[id].cleared = true }
  })
  const fire = (id) => { if (timers[id] && !timers[id].cleared) timers[id].fn() }
  return { gov, calls, timers, fire }
}

test('el móvil pide su rejilla: PTY y vista del Mac se enteran, aviso humano UNA vez', () => {
  const { gov, calls } = makeHarness()
  assert.equal(gov.request(46, 28), true)
  assert.deepEqual(calls.resizes, [{ cols: 46, rows: 28 }])
  assert.deepEqual(calls.views, [{ active: true, cols: 46, rows: 28 }])
  assert.equal(calls.notices.length, 1)
  assert.match(calls.notices[0], /46×28/)
  // Girar el móvil: cambia la rejilla, se aplica, pero NO se repite el aviso.
  gov.request(80, 20)
  assert.equal(calls.resizes.length, 2)
  assert.equal(calls.views.length, 2)
  assert.equal(calls.notices.length, 1)
})

test('pedir la MISMA rejilla no redibuja nada (los reconnects no cuestan)', () => {
  const { gov, calls } = makeHarness()
  gov.request(46, 28)
  gov.request(46, 28)
  gov.request(46, 28)
  assert.equal(calls.resizes.length, 1)
  assert.equal(calls.views.length, 1)
})

test('una rejilla enana o rota se rechaza sin tocar el PTY', () => {
  const { gov, calls } = makeHarness()
  assert.equal(gov.request(10, 3), false)
  assert.equal(gov.request('x', null), false)
  assert.deepEqual(calls.resizes, [])
  assert.equal(gov.isActive(), false)
})

test('el restore espera la GRACIA: la reconexión del móvil lo anula y no pasa nada', () => {
  const { gov, calls, timers, fire } = makeHarness()
  gov.request(46, 28)
  gov.detach(0)
  assert.equal(timers.length, 1)
  // El móvil vuelve (bloqueó la pantalla): attach anula la cuenta atrás.
  gov.attach()
  fire(0)
  assert.equal(calls.resizes.length, 1)     // solo el resize inicial
  assert.equal(gov.isActive(), true)
})

test('sin reconexión, la gracia vence y el Mac recupera SU tamaño', () => {
  const { gov, calls, fire } = makeHarness()
  gov.request(46, 28)
  gov.detach(0)
  fire(0)
  assert.deepEqual(calls.resizes.at(-1), { cols: 190, rows: 45 })
  assert.deepEqual(calls.views.at(-1), { active: false, cols: 190, rows: 45 })
  assert.match(calls.notices.at(-1), /vuelve a tu tamaño/)
  assert.equal(gov.isActive(), false)
})

test('con otro espejo aún enganchado no hay cuenta atrás', () => {
  const { gov, timers } = makeHarness()
  gov.request(46, 28)
  gov.detach(1)
  assert.equal(timers.length, 0)
})

test('detach sin override activo no hace nada', () => {
  const { gov, timers, calls } = makeHarness()
  gov.detach(0)
  assert.equal(timers.length, 0)
  assert.deepEqual(calls.resizes, [])
})

test('el PTY muere: dispose apaga todo y ningún timer resucita nada', () => {
  const { gov, calls, fire } = makeHarness()
  gov.request(46, 28)
  gov.detach(0)
  gov.dispose()
  fire(0)
  assert.equal(calls.resizes.length, 1)    // nada después del dispose
  assert.equal(gov.isActive(), false)
})

test('reconectar durante la gracia y pedir otra rejilla: se aplica la nueva, sin restore', () => {
  const { gov, calls, fire } = makeHarness()
  gov.request(46, 28)
  gov.detach(0)
  gov.attach()
  gov.request(48, 30)
  fire(0)
  assert.deepEqual(calls.resizes, [{ cols: 46, rows: 28 }, { cols: 48, rows: 30 }])
  assert.equal(gov.isActive(), true)
})
