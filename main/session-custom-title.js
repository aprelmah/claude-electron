'use strict'

// Título de una sesión de Claude Code SIN reescribir su transcript.
//
// Renombrar leía el .jsonl entero, sustituía el primer prompt por el título y
// lo reemplazaba (tmp + rename). Sobre la sesión VIVA (la tira de sesión
// renombra la activa) eso perdía lo que claude escribiera entre medias, movía
// el tamaño bajo el relay y los vigías de voz —que trabajan por offset— y
// borraba para siempre el primer prompt real.
//
// Claude Code ya tiene su formato: su `/rename` AÑADE una línea
//   {"type":"custom-title","customTitle":"…","sessionId":"…"}
// y gana la última (medido en el binario 2.1.337). La app hace lo mismo: solo
// añade, nunca reescribe, y su propio `--resume` lo enseña igual.

const fs = require('fs')

const MARKER = Buffer.from('"type":"custom-title"')
const CHUNK = 1024 * 1024

function buildCustomTitleLine(sessionId, title) {
  return JSON.stringify({ type: 'custom-title', customTitle: String(title), sessionId: String(sessionId) }) + '\n'
}

// Añade el título al final. Si el fichero no acaba en salto de línea (no
// debería: claude escribe líneas enteras), se antepone uno para no pegar la
// línea a la anterior.
async function appendCustomTitle(filePath, sessionId, title) {
  let prefix = ''
  let fh
  try {
    fh = await fs.promises.open(filePath, 'r')
    const { size } = await fh.stat()
    if (size > 0) {
      const b = Buffer.alloc(1)
      await fh.read(b, 0, 1, size - 1)
      if (b[0] !== 0x0a) prefix = '\n'
    }
  } finally {
    if (fh) await fh.close().catch(() => {})
  }
  await fs.promises.appendFile(filePath, prefix + buildCustomTitleLine(sessionId, title), 'utf-8')
}

function parseTitleLine(line) {
  try {
    const obj = JSON.parse(line)
    if (obj?.type !== 'custom-title') return ''
    return String(obj.customTitle || '').trim()
  } catch {
    return ''
  }
}

// Último custom-title de [fromByte, fin). Solo se parsean las líneas que
// contienen el marcador: el resto se salta con Buffer.indexOf, así que
// recorrer un transcript de decenas de MB cuesta milisegundos.
function readCustomTitle(filePath, { fromByte = 0, maxBytes = 256 * 1024 * 1024 } = {}) {
  let fd = -1
  try { fd = fs.openSync(filePath, 'r') } catch { return '' }
  try {
    let size = 0
    try { size = fs.fstatSync(fd).size } catch { return '' }
    const start = Math.max(0, Math.min(fromByte, size))
    if (size - start > maxBytes) return ''
    let last = ''
    let carry = Buffer.alloc(0)
    let pos = start
    const buf = Buffer.alloc(CHUNK)
    while (pos < size) {
      const read = fs.readSync(fd, buf, 0, Math.min(CHUNK, size - pos), pos)
      if (read <= 0) break
      pos += read
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, read)]) : buf.subarray(0, read)
      const lastNl = data.lastIndexOf(0x0a)
      const complete = lastNl >= 0 ? data.subarray(0, lastNl + 1) : Buffer.alloc(0)
      carry = Buffer.from(lastNl >= 0 ? data.subarray(lastNl + 1) : data)
      let at = complete.indexOf(MARKER)
      while (at !== -1) {
        const ls = complete.lastIndexOf(0x0a, at) + 1
        let le = complete.indexOf(0x0a, at)
        if (le === -1) le = complete.length
        const t = parseTitleLine(complete.subarray(ls, le).toString('utf-8'))
        if (t) last = t
        at = complete.indexOf(MARKER, le)
      }
    }
    if (carry.length && carry.indexOf(MARKER) !== -1) {
      const t = parseTitleLine(carry.toString('utf-8'))
      if (t) last = t
    }
    return last
  } finally {
    try { fs.closeSync(fd) } catch {}
  }
}

module.exports = { appendCustomTitle, readCustomTitle, buildCustomTitleLine }
