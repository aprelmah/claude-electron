'use strict'

// Política de ejecuciones perdidas por reposo (scheduler/missed-runs.js).
// Decisión de producto de Luismi (2026-12-06): lo perdido HOY se recupera una
// vez al despertar; lo de días anteriores no se ejecuta tarde — se registra
// como perdido y se avisa. Las fechas se construyen con el constructor LOCAL
// para que el test valga en cualquier zona horaria: "mismo día" es calendario
// local, no UTC.

const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const {
  classifyMissed,
  listSlotsBetween,
  isSameLocalDay,
  startOfLocalDay,
  describeMissed
} = require('../scheduler/missed-runs')

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m, 0, 0).getTime()

describe('classifyMissed', () => {
  test('slot de HOY posterior al último run → se recupera', () => {
    const r = classifyMissed({ slots: [at(5, 8)], now: at(5, 9, 30), lastRunAt: new Date(at(4, 8)).toISOString(), enabled: true })
    assert.deepEqual(r.recoverSlots, [at(5, 8)])
    assert.deepEqual(r.missedSlots, [])
  })

  test('slot de AYER → perdido, no se recupera', () => {
    const r = classifyMissed({ slots: [at(4, 21)], now: at(5, 7), lastRunAt: null, enabled: true })
    assert.deepEqual(r.recoverSlots, [])
    assert.deepEqual(r.missedSlots, [at(4, 21)])
  })

  test('ráfaga mixta: lo de ayer a perdidos, lo de hoy a recuperar (ordenado y sin duplicados)', () => {
    const r = classifyMissed({
      slots: [at(5, 1), at(4, 23), at(5, 0), at(4, 23)],
      now: at(5, 6),
      lastRunAt: null,
      enabled: true
    })
    assert.deepEqual(r.missedSlots, [at(4, 23)])
    assert.deepEqual(r.recoverSlots, [at(5, 0), at(5, 1)])
  })

  test('slots anteriores o iguales al último run → nada (ya se ejecutó)', () => {
    const r = classifyMissed({ slots: [at(5, 8)], now: at(5, 10), lastRunAt: new Date(at(5, 8, 1)).toISOString(), enabled: true })
    assert.deepEqual(r, { recoverSlots: [], missedSlots: [] })
    const igual = classifyMissed({ slots: [at(5, 8)], now: at(5, 10), lastRunAt: at(5, 8), enabled: true })
    assert.deepEqual(igual, { recoverSlots: [], missedSlots: [] })
  })

  test('tarea deshabilitada (o borrada) → nada', () => {
    assert.deepEqual(classifyMissed({ slots: [at(5, 8)], now: at(5, 9), enabled: false }), { recoverSlots: [], missedSlots: [] })
    assert.deepEqual(classifyMissed({ slots: [at(5, 8)], now: at(5, 9) }), { recoverSlots: [], missedSlots: [] })
  })

  test('un slot futuro no está perdido', () => {
    const r = classifyMissed({ slots: [at(5, 12)], now: at(5, 9), enabled: true })
    assert.deepEqual(r, { recoverSlots: [], missedSlots: [] })
  })

  test('acepta Date, número e ISO; ignora basura', () => {
    const r = classifyMissed({
      slots: [new Date(at(5, 7)), at(5, 7, 30), new Date(at(5, 8)).toISOString(), 'no-fecha', null, NaN],
      now: new Date(at(5, 9)),
      enabled: true
    })
    assert.deepEqual(r.recoverSlots, [at(5, 7), at(5, 7, 30), at(5, 8)])
  })

  test('el día lo decide el calendario local: 23:59 de ayer vs 00:01 de hoy', () => {
    const r = classifyMissed({ slots: [at(4, 23, 59), at(5, 0, 1)], now: at(5, 0, 5), enabled: true })
    assert.deepEqual(r.missedSlots, [at(4, 23, 59)])
    assert.deepEqual(r.recoverSlots, [at(5, 0, 1)])
  })
})

describe('listSlotsBetween', () => {
  // Cada hora en punto, como haría el TimeMatcher de node-cron (estrictamente después).
  const hourly = (d) => {
    const n = new Date(d.getTime())
    n.setMinutes(0, 0, 0)
    n.setHours(n.getHours() + 1)
    return n
  }

  test('intervalo abierto por abajo y cerrado por arriba: (desde, hasta]', () => {
    assert.deepEqual(listSlotsBetween(at(5, 8), at(5, 11), hourly), [at(5, 9), at(5, 10), at(5, 11)])
  })

  test('respeta el tope', () => {
    assert.deepEqual(listSlotsBetween(at(5, 0), at(5, 23), hourly, 2), [at(5, 1), at(5, 2)])
  })

  test('sin hueco o con matcher inválido → []', () => {
    assert.deepEqual(listSlotsBetween(at(5, 9), at(5, 9), hourly), [])
    assert.deepEqual(listSlotsBetween(at(5, 9), at(5, 12), null), [])
    assert.deepEqual(listSlotsBetween(at(5, 9), at(5, 12), () => { throw new Error('x') }), [])
  })

  test('un matcher que no avanza no cuelga el bucle', () => {
    assert.deepEqual(listSlotsBetween(at(5, 9), at(5, 12), (d) => d), [])
  })
})

describe('utilidades de día local y texto', () => {
  test('isSameLocalDay / startOfLocalDay', () => {
    assert.equal(isSameLocalDay(at(5, 0, 0), at(5, 23, 59)), true)
    assert.equal(isSameLocalDay(at(4, 23, 59), at(5, 0, 0)), false)
    assert.equal(startOfLocalDay(at(5, 17, 42)), at(5, 0))
  })

  test('describeMissed nombra la primera hora y cuántas más', () => {
    const uno = describeMissed([at(5, 8)])
    assert.match(uno, /05\/12 08:00/)
    assert.doesNotMatch(uno, /más/)
    const tres = describeMissed([at(5, 9), at(5, 8), at(5, 10)])
    assert.match(tres, /05\/12 08:00/)
    assert.match(tres, /y 2 más/)
  })
})
