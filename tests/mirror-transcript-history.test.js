'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  formatTranscriptHistory,
  parseTranscriptTurns,
  readTranscriptTail,
  sanitizeForDisplay
} = require('../main/mirror-transcript-history')

const ESC = String.fromCharCode(27)

// Por qué existe: el espejo solo enseñaba el buffer del terminal, que nace
// VACÍO en cada reinicio de la app — el móvil no tenía nada que deslizar
// aunque la sesión llevara 60 turnos. La conversación sale del transcript
// JSONL (fuente de verdad del runbook) y este módulo la vuelve historial.

function line(obj) { return JSON.stringify(obj) }

test('pinta user y assistant de la conversación principal, en orden', () => {
  const jsonl = [
    line({ type: 'user', message: { content: 'pregunta uno' } }),
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'respuesta uno' }] } })
  ].join('\n')
  const out = formatTranscriptHistory(jsonl)
  assert.ok(out.indexOf('pregunta uno') < out.indexOf('respuesta uno'))
  assert.match(out, /TÚ/)
  assert.match(out, /CLAUDE/)
  assert.match(out, /En directo/)
})

test('fuera sidechains, meta y mensajes sin texto (tool calls)', () => {
  const jsonl = [
    line({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'SUBAGENTE' }] } }),
    line({ type: 'user', isMeta: true, message: { content: 'META' } }),
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }),
    line({ type: 'summary', summary: 'RESUMEN' }),
    line({ type: 'user', message: { content: 'lo único visible' } })
  ].join('\n')
  const turns = parseTranscriptTurns(jsonl)
  assert.equal(turns.length, 1)
  assert.equal(turns[0].text, 'lo único visible')
})

test('el ANSI del CONTENIDO se desarma: una charla sobre escapes no pinta el terminal', () => {
  const evil = 'rojo ' + ESC + '[31mpeligro' + ESC + '[0m y un ' + ESC + ']0;titulo' + String.fromCharCode(7)
  assert.equal(sanitizeForDisplay(evil).includes(ESC), false)
  assert.ok(sanitizeForDisplay(evil).includes('peligro'))
})

test('solo los últimos maxTurns viajan, y el tope de caracteres corta por delante', () => {
  const rows = []
  for (let i = 1; i <= 100; i++) rows.push(line({ type: 'user', message: { content: `turno-${i}` } }))
  const turns = parseTranscriptTurns(rows.join('\n'), { maxTurns: 10 })
  assert.equal(turns.length, 10)
  assert.equal(turns[0].text, 'turno-91')
  const out = formatTranscriptHistory(rows.join('\n'), { maxTurns: 100, maxChars: 500 })
  assert.ok(out.length <= 510)
  assert.ok(out.includes('turno-100'))
})

test('líneas rotas o basura no tiran el parser', () => {
  const jsonl = ['{esto no es json', '', line({ type: 'user', message: { content: 'ok' } })].join('\n')
  assert.equal(parseTranscriptTurns(jsonl).length, 1)
})

test('sin turnos no hay cabecera fantasma: cadena vacía', () => {
  assert.equal(formatTranscriptHistory(''), '')
  assert.equal(formatTranscriptHistory('{"type":"summary"}'), '')
})

test('los saltos van con retorno de carro (es un terminal, no un fichero)', () => {
  const out = formatTranscriptHistory(line({ type: 'user', message: { content: 'a\nb' } }))
  assert.ok(out.includes('\r\n'))
  assert.equal(/[^\r]\n/.test(out), false)
})

test('readTranscriptTail lee la COLA y descarta la primera línea partida', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mth-'))
  const file = path.join(dir, 's.jsonl')
  const rows = []
  for (let i = 1; i <= 50; i++) rows.push(line({ type: 'user', message: { content: `mensaje-${i}-relleno-relleno-relleno` } }))
  fs.writeFileSync(file, rows.join('\n') + '\n')
  const tail = readTranscriptTail(file, 400)
  assert.ok(tail.length <= 400)
  // Cada línea superviviente es JSON válido: la partida se descartó.
  for (const l of tail.split('\n')) {
    if (!l.trim()) continue
    assert.doesNotThrow(() => JSON.parse(l))
  }
  assert.equal(readTranscriptTail(path.join(dir, 'no-existe.jsonl')), '')
})
