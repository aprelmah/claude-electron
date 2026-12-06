'use strict'

// relayThroughPty (main.js) no se puede ejecutar sin Electron: se fija el
// contrato sobre el código. Con el sessionId vacío el relay cogía el .jsonl más
// reciente del proyecto y lo GUARDABA en la sesión (incumple la regla dura del
// runbook, bug 6956fd5): si la otra conversación estaba activa, su respuesta
// salía por Telegram y el id quedaba envenenado. Ahora el fichero del turno se
// descubre por el TEXTO del prompt (detectForkedRelayTranscript) y solo
// entonces se aprende el id, verificado.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')

const SRC = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
const start = SRC.indexOf('async function relayThroughPty(')
const end = SRC.indexOf('\nasync function ', start + 10)
const FN = SRC.slice(start, end > start ? end : start + 30000)

test('relayThroughPty: toda búsqueda del transcript es exacta', () => {
  assert.ok(start > 0)
  const calls = FN.match(/findRelayTranscript\(\{[\s\S]*?\}\)/g) || []
  assert.ok(calls.length >= 3, `esperaba ≥3 búsquedas, hay ${calls.length}`)
  for (const c of calls) assert.ok(c.includes('exact: true'), `búsqueda sin exact: ${c.slice(0, 120)}`)
})

test('relayThroughPty: el id preferido no sale de un transcript adivinado', () => {
  assert.ok(!FN.includes('transcript?.sessionId || null'), 'preferredSessionId no puede salir del fichero más reciente')
  assert.ok(!/if \(targetCli === 'claude' && !session\.claudeSessionId && preferredSessionId\) session\.claudeSessionId = preferredSessionId/.test(FN))
})

test('relayThroughPty: sin fichero conocido se descubre por el texto del prompt', () => {
  const i = FN.indexOf('transcriptPoll = setInterval(')
  assert.ok(i > 0)
  const poll = FN.slice(i, i + 4000)
  assert.ok(/if \(!transcript\) \{[\s\S]*?detectForkedRelayTranscript\(\{[\s\S]*?promptMarker: message/.test(poll), 'sin transcript, el poll busca el fichero que contiene el prompt')
})
