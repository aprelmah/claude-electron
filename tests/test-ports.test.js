'use strict'

// La regla del runbook "puertos de tests JAMÁS en el rango efímero; banda
// propia por fichero" estuvo escrita meses mientras cinco ficheros se pisaban
// y uno vivía en 54000–64000. Este test la convierte en mecanismo.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { BANDS, RANGE_MIN, RANGE_MAX, forFile } = require('./helpers/test-ports')

const TESTS_DIR = __dirname

test('las bandas están dentro de 12000–19900 y no se solapan (contando port+1)', () => {
  const entries = Object.entries(BANDS).sort((a, b) => a[1][0] - b[1][0])
  for (const [key, [lo, hi]] of entries) {
    assert.ok(lo >= RANGE_MIN && hi <= RANGE_MAX, `${key} fuera de rango: ${lo}-${hi}`)
    assert.ok(hi > lo, `${key} banda vacía`)
  }
  for (let i = 1; i < entries.length; i++) {
    const [prevKey, [, prevHi]] = entries[i - 1]
    const [key, [lo]] = entries[i]
    assert.ok(lo > prevHi, `${prevKey} (…${prevHi}) solapa con ${key} (${lo}…)`)
  }
})

test('next() reparte pares dentro de la banda y port+1 tampoco se sale', () => {
  for (const key of Object.keys(BANDS)) {
    const ports = forFile(`${key}.test.js`)
    const [lo, hi] = ports.band
    const seen = new Set()
    for (let i = 0; i < 400; i++) {
      const p = ports.next()
      assert.ok(p >= lo && p + 1 <= hi, `${key}: ${p} fuera de ${lo}-${hi}`)
      assert.strictEqual((p - lo) % 2, 0, `${key}: ${p} no está alineado a pares`)
      seen.add(p)
    }
    assert.ok(seen.size > 1, `${key}: next() devuelve siempre el mismo puerto`)
  }
})

test('un fichero sin banda registrada falla en voz alta', () => {
  assert.throws(() => forFile('no-registrado.test.js'), /no tiene banda/)
})

test('ningún test escribe un puerto a mano: todos piden banda al helper', () => {
  const offenders = []
  const handMade = [
    /\b\d{4,5}\s*\+\s*\(?\s*Math\.(floor|random)/,
    /\bPORT_BASE\s*=\s*\d/,
    /__portCursor\s*=\s*\d/
  ]
  for (const name of fs.readdirSync(TESTS_DIR)) {
    if (!name.endsWith('.test.js') || name === path.basename(__filename)) continue
    const src = fs.readFileSync(path.join(TESTS_DIR, name), 'utf8')
    if (handMade.some((re) => re.test(src))) offenders.push(name)
    const opensServer = /\.start\(\{\s*port\b|\.listen\(\s*\w/.test(src)
    if (opensServer && !src.includes("require('./helpers/test-ports')")) offenders.push(`${name} (abre servidor sin el helper)`)
  }
  assert.deepStrictEqual(offenders, [], `puertos a mano en: ${offenders.join(', ')}`)
})

// Un puerto de la banda que ya escucha OTRA aplicación (caso real: Adobe en
// 127.0.0.1:15292) colgaba el test sin error. next() tiene que saltárselo.
test('next() se salta los puertos que ya ocupa otro proceso', async () => {
  const net = require('net')
  const { busyPortsInBand } = require('./helpers/test-ports')
  const blocker = net.createServer()
  // Puerto efímero del SO: no pisa ninguna banda de otro fichero en paralelo.
  await new Promise((resolve) => blocker.listen({ port: 0, host: '127.0.0.1' }, resolve))
  const taken = blocker.address().port
  try {
    const busy = busyPortsInBand(taken - 1, taken + 1)
    assert.ok(busy.has(taken), 'el sondeo detecta el puerto ocupado')
    assert.ok(!busy.has(taken - 1) || !busy.has(taken + 1), 'y no marca todo como ocupado')
  } finally {
    blocker.close()
  }
})
