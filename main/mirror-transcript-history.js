'use strict'

// La conversación de la sesión como HISTORIAL deslizable del espejo.
//
// Existe porque el espejo solo enseñaba el buffer del terminal, y ese buffer
// nace VACÍO en cada reinicio de la app aunque la sesión lleve 60 turnos: el
// móvil no tenía nada que deslizar y daba igual lo fino que fuera el gesto
// (día entero de pruebas, 2026-08-23). La conversación real vive en el
// transcript JSONL — la fuente de verdad del runbook — y de ahí sale este
// historial, se haya reiniciado la app las veces que sea.

const fs = require('fs')
const { extractTurnText } = require('./session-helpers')

const DEFAULT_MAX_TURNS = 60
const DEFAULT_MAX_CHARS = 120000
const DEFAULT_TAIL_BYTES = 512 * 1024

// El texto va a PINTARSE en el xterm del móvil: fuera secuencias de escape y
// controles (una conversación sobre ANSI no puede teclear en el terminal del
// espejo), dentro solo saltos de línea y tab. Clases con escapes \uXXXX —
// regla del runbook: jamás invisibles literales en una regex.
function sanitizeForDisplay(text) {
  return String(text || '')
    .replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
}

// Un turno pintable: user/assistant de la conversación PRINCIPAL. Fuera
// sidechains (subagentes), meta inyectada y mensajes sin texto (tool calls).
function turnFromLine(line) {
  let obj = null
  try { obj = JSON.parse(line) } catch { return null }
  if (!obj || (obj.type !== 'user' && obj.type !== 'assistant')) return null
  if (obj.isSidechain === true || obj.isMeta === true) return null
  const text = extractTurnText(obj).replace(/<[^>]+>/g, '').trim()
  if (!text) return null
  return { role: obj.type, text }
}

function parseTranscriptTurns(jsonlText, { maxTurns = DEFAULT_MAX_TURNS } = {}) {
  const turns = []
  for (const line of String(jsonlText || '').split('\n')) {
    const turn = turnFromLine(line.trim())
    if (turn) turns.push(turn)
  }
  return turns.slice(-Math.max(1, maxTurns))
}

// El historial listo para escribirse en el terminal del espejo, ANTES del
// snapshot de pantalla: queda ARRIBA, como scrollback deslizable.
function formatTranscriptHistory(jsonlText, { maxTurns = DEFAULT_MAX_TURNS, maxChars = DEFAULT_MAX_CHARS } = {}) {
  const turns = parseTranscriptTurns(jsonlText, { maxTurns })
  if (!turns.length) return ''
  const dim = '\u001b[2m'
  const cyan = '\u001b[36;1m'
  const magenta = '\u001b[35;1m'
  const reset = '\u001b[0m'
  const parts = [`${dim}── Conversación de la sesión (del archivo, deslizable) ──${reset}`]
  for (const turn of turns) {
    const label = turn.role === 'user' ? `${cyan}TÚ${reset}` : `${magenta}CLAUDE${reset}`
    parts.push('', `${label}  ${sanitizeForDisplay(turn.text)}`)
  }
  parts.push('', `${dim}── En directo ──${reset}`, '')
  // Terminal: cada salto necesita retorno de carro o la línea siguiente nace
  // en la columna donde murió la anterior. El tope se aplica DESPUÉS de la
  // conversión (es un tope de transporte, y el reemplazo alarga el texto).
  let out = parts.join('\n').replace(/\n/g, '\r\n')
  if (out.length > maxChars) out = `…${out.slice(out.length - maxChars)}`
  return out
}

// Cola del JSONL, jamás el fichero entero (regla del runbook: lecturas de
// transcript SIEMPRE parciales). Se descarta la primera línea partida.
function readTranscriptTail(filePath, maxBytes = DEFAULT_TAIL_BYTES) {
  try {
    const st = fs.statSync(filePath)
    if (!st.isFile() || !st.size) return ''
    const start = Math.max(0, st.size - maxBytes)
    const fd = fs.openSync(filePath, 'r')
    try {
      const buf = Buffer.alloc(st.size - start)
      fs.readSync(fd, buf, 0, buf.length, start)
      let text = buf.toString('utf8')
      if (start > 0) {
        const firstNewline = text.indexOf('\n')
        text = firstNewline === -1 ? '' : text.slice(firstNewline + 1)
      }
      return text
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}

module.exports = {
  formatTranscriptHistory,
  parseTranscriptTurns,
  readTranscriptTail,
  sanitizeForDisplay,
  DEFAULT_MAX_TURNS,
  DEFAULT_TAIL_BYTES
}
