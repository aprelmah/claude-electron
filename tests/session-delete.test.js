'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { resolveSessionFileToDelete } = require('../main/session-delete')

const ROOT = '/Users/x/.claude/projects'
const SID = 'f3b0eccc-1b03-498d-ad6d-8836d47a96d1'

test('sesión de worktree: se borra la ruta del listado', () => {
  const filePath = `${ROOT}/-Users-x-Library-worktrees-repo-ab12/${SID}.jsonl`
  const r = resolveSessionFileToDelete({ sessionId: SID, filePath, cwdDir: `${ROOT}/-Users-x-repo`, claudeRoot: ROOT })
  assert.deepStrictEqual(r, { ok: true, file: filePath })
})

test('sin ruta del listado: la carpeta del proyecto, como antes', () => {
  const r = resolveSessionFileToDelete({ sessionId: SID, cwdDir: `${ROOT}/-Users-x-repo`, claudeRoot: ROOT })
  assert.strictEqual(r.file, `${ROOT}/-Users-x-repo/${SID}.jsonl`)
})

test('jamás otra cosa: otro nombre, fuera de la raíz o con ..', () => {
  assert.strictEqual(resolveSessionFileToDelete({ sessionId: SID, filePath: `${ROOT}/p/otra.jsonl`, claudeRoot: ROOT }).ok, false)
  assert.strictEqual(resolveSessionFileToDelete({ sessionId: SID, filePath: `/Users/x/Documents/${SID}.jsonl`, claudeRoot: ROOT }).ok, false)
  assert.strictEqual(resolveSessionFileToDelete({ sessionId: SID, filePath: `${ROOT}/../../.ssh/${SID}.jsonl`, claudeRoot: ROOT }).ok, false)
  assert.strictEqual(resolveSessionFileToDelete({ sessionId: SID, filePath: `${ROOT}/${SID}.jsonl/../../x/${SID}.jsonl`, claudeRoot: '/otra' }).ok, false)
})

test('cableado: main comprueba el resultado y no borra una sesión abierta; el renderer avisa', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
  const i = main.indexOf("ipcMain.handle('delete-session'")
  const h = main.slice(i, main.indexOf('\nipcMain.handle(', i + 10))
  assert.ok(/resolveSessionFileToDelete\(/.test(h))
  assert.ok(/está abierta/.test(h), 'rechaza borrar la conversación de una ventana viva')
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8')
  const j = renderer.indexOf('window.api.deleteSession(')
  const block = renderer.slice(j - 50, j + 500)
  assert.ok(/s\.path/.test(block), 'pasa la ruta del listado')
  assert.ok(/!res\?\.ok/.test(block), 'mira lo que devuelve antes de quitar la fila')
})
