'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { appendCustomTitle, readCustomTitle, buildCustomTitleLine } = require('../main/session-custom-title')

const SID = 'f3b0eccc-1b03-498d-ad6d-8836d47a96d1'
const line = (o) => JSON.stringify(o) + '\n'
const user = (t) => line({ type: 'user', message: { content: [{ type: 'text', text: t }] } })

function tmpFile(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctitle-'))
  const p = path.join(dir, `${SID}.jsonl`)
  fs.writeFileSync(p, content)
  return p
}

test('mismo formato que el /rename de Claude Code', () => {
  assert.deepStrictEqual(JSON.parse(buildCustomTitleLine(SID, 'Mi título')), { type: 'custom-title', customTitle: 'Mi título', sessionId: SID })
})

test('renombrar AÑADE: el contenido previo queda byte a byte igual', async () => {
  const before = user('primer prompt real') + line({ type: 'assistant', message: { content: [] } })
  const p = tmpFile(before)
  await appendCustomTitle(p, SID, 'Nuevo nombre')
  const after = fs.readFileSync(p, 'utf8')
  assert.ok(after.startsWith(before), 'no se reescribe nada de lo anterior')
  assert.strictEqual(readCustomTitle(p), 'Nuevo nombre')
})

test('gana el último título', async () => {
  const p = tmpFile(user('hola'))
  await appendCustomTitle(p, SID, 'Uno')
  fs.appendFileSync(p, user('más conversación'))
  await appendCustomTitle(p, SID, 'Dos')
  assert.strictEqual(readCustomTitle(p), 'Dos')
})

test('fichero sin salto final: la línea nueva no se pega a la anterior', async () => {
  const p = tmpFile(user('hola').trimEnd())
  await appendCustomTitle(p, SID, 'T')
  const lines = fs.readFileSync(p, 'utf8').trim().split('\n')
  assert.strictEqual(lines.length, 2)
  assert.strictEqual(JSON.parse(lines[1]).customTitle, 'T')
})

test('título que cruza el límite de bloque de lectura y fromByte', async () => {
  const big = user('x'.repeat(1024 * 1024 - 30))
  const p = tmpFile(big)
  await appendCustomTitle(p, SID, 'Cruzado')
  assert.strictEqual(readCustomTitle(p), 'Cruzado')
  assert.strictEqual(readCustomTitle(p, { fromByte: Buffer.byteLength(big) }), 'Cruzado')
  assert.strictEqual(readCustomTitle(tmpFile(user('sin título'))), '')
})

test('un prompt de usuario que CONTIENE el texto del marcador no cuenta como título', () => {
  const p = tmpFile(user('pega esto: "type":"custom-title"'))
  assert.strictEqual(readCustomTitle(p), '')
})
