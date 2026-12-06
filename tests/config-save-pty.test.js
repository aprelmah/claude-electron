'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { decidePtyRestartOnSave } = require('../main/config-save-pty')

const base = { claudeBin: 'claude', claudeModel: 'opus', codexBin: 'codex', voiceRate: 1 }

test('cambiar voz, Telegram o LAN no toca el terminal', () => {
  const d = decidePtyRestartOnSave({ prevCli: base, nextCli: { ...base, voiceRate: 1.4 }, prevActiveCli: 'claude', nextActiveCli: 'claude', hadPty: true })
  assert.deepStrictEqual([d.restart, d.resume], [false, false])
})

test('cambiar el modelo del CLI activo reinicia RETOMANDO la conversación', () => {
  const d = decidePtyRestartOnSave({ prevCli: base, nextCli: { ...base, claudeModel: 'sonnet' }, prevActiveCli: 'claude', nextActiveCli: 'claude', hadPty: true })
  assert.deepStrictEqual([d.restart, d.resume], [true, true])
})

test('el binario de codex no afecta a una ventana con claude', () => {
  const d = decidePtyRestartOnSave({ prevCli: base, nextCli: { ...base, codexBin: '/otro/codex' }, prevActiveCli: 'claude', nextActiveCli: 'claude', hadPty: true })
  assert.strictEqual(d.restart, false)
})

test('cambio de CLI de la ventana: arranca el nuevo sin resume', () => {
  const d = decidePtyRestartOnSave({ prevCli: base, nextCli: base, prevActiveCli: 'claude', nextActiveCli: 'codex', hadPty: true })
  assert.deepStrictEqual([d.restart, d.resume], [true, false])
})

test('sin terminal previo (picker abierto) no se arranca ninguno', () => {
  const d = decidePtyRestartOnSave({ prevCli: base, nextCli: { ...base, claudeModel: 'haiku' }, prevActiveCli: 'claude', nextActiveCli: 'codex', hadPty: false })
  assert.strictEqual(d.restart, false)
})

// Cableado: main decide y el renderer obedece; pty-restart retoma el id de
// ESA ventana (nunca adivinado). main.js no corre sin Electron.
test('cableado: save-app-config devuelve la decisión y el renderer solo reinicia si toca', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
  const i = main.indexOf("ipcMain.handle('save-app-config'")
  const handler = main.slice(i, main.indexOf('\nipcMain.handle(', i + 10))
  assert.ok(/decidePtyRestartOnSave\(/.test(handler))
  assert.ok(/ptyRestart/.test(handler))
  const r = main.indexOf("ipcMain.handle('pty-restart'")
  const restart = main.slice(r, main.indexOf('\nipcMain.handle(', r + 10))
  assert.ok(/resume \? semanticSessionId\(s, s\.activeCli\)/.test(restart), 'retoma el id de la propia ventana')
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8')
  assert.ok(/result\.ptyRestart\?\.restart/.test(renderer), 'el renderer consulta la decisión antes de reiniciar')
})
