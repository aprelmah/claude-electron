'use strict'

// El vigía de startPty aprendía el sessionId de una ventana nueva con
// findUpdatedOrNewClaudeSessionId: aceptaba cualquier .jsonl que hubiera
// CRECIDO, no solo los nuevos. En una carpeta sin aislar (o con otra ventana,
// un PTY oculto de Telegram o un headless escribiendo en el mismo proyecto) la
// ventana nueva se quedaba con la conversación de OTRA — la clase del bug
// 6956fd5. task-sessions ya se arregló así (task-session-fork-watch); faltaba
// el spawn principal.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { pickForkedSessionId } = require('../main/voice-send-target')

const row = (id, mtimeMs) => ({ file: `${id}.jsonl`, sessionId: id, mtimeMs })

test('un transcript ajeno que solo CRECE no se adopta', () => {
  const before = new Map([['ajena.jsonl', 100]])
  assert.strictEqual(pickForkedSessionId({ groups: [{ rows: [row('ajena', 999)], before }] }), null)
})

test('el fichero nuevo y único sí se adopta', () => {
  const before = new Map([['ajena.jsonl', 100]])
  assert.strictEqual(pickForkedSessionId({ groups: [{ rows: [row('ajena', 999), row('mia', 500)], before }] }), 'mia')
})

test('dos nuevos a la vez: ambiguo, no se adopta ninguno', () => {
  const before = new Map()
  assert.strictEqual(pickForkedSessionId({ groups: [{ rows: [row('a', 1), row('b', 2)], before }] }), null)
})

test('uno nuevo que ya tiene dueño (otra ventana) no se adopta', () => {
  const before = new Map()
  assert.strictEqual(pickForkedSessionId({ groups: [{ rows: [row('de-otra', 1)], before }], excludeIds: ['de-otra'] }), null)
})

test('main.js: el vigía usa pickForkedSessionId con los ids conocidos excluidos', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
  assert.ok(!src.includes('findUpdatedOrNewClaudeSessionId'), 'el detector que adopta ficheros crecidos no puede volver')
  const i = src.indexOf('const detectTick = () => {')
  assert.ok(i > 0, 'no encuentro el vigía de startPty')
  const body = src.slice(i, i + 2500)
  assert.ok(body.includes('pickForkedSessionId({'), 'el vigía decide con pickForkedSessionId')
  assert.ok(body.includes('knownClaudeSessionIds()'), 'excluye ids que ya tienen dueño')
  assert.ok(body.includes('subchatManager.hasAny()'), 'con sub-chat vivo no adopta (su fork es el único fichero nuevo)')
})

test('relay-transcript-helpers ya no exporta el detector viejo', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main', 'relay-transcript-helpers.js'), 'utf8')
  assert.ok(!src.includes('findUpdatedOrNewClaudeSessionId'))
})
