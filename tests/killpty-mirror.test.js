'use strict'

// killPty ponía s.pty = null antes de que llegara el onExit, cuya guarda
// (s.pty === proc) se saltaba entonces la limpieza del espejo: tras reiniciar
// o cambiar de CLI el móvil seguía enganchado al PTY NUEVO. main.js no corre sin
// Electron: se fija el contrato sobre el código.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')

const SRC = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
const body = (name) => {
  const i = SRC.indexOf(`function ${name}(`)
  assert.ok(i > 0, `no encuentro ${name}`)
  return SRC.slice(i, SRC.indexOf('\n}\n', i))
}

test('killPty suelta los espejos ANTES de anular el PTY', () => {
  const k = body('killPty')
  const rel = k.indexOf('releaseMirrorWatchers(session)')
  assert.ok(rel > 0, 'killPty debe llamar a releaseMirrorWatchers')
  assert.ok(rel < k.indexOf('session.pty = null'), 'antes de session.pty = null')
})

test('releaseMirrorWatchers avisa, vacía y suelta gobernador y ring', () => {
  const r = body('releaseMirrorWatchers')
  for (const frag of ['watcher.onExit({})', 's.mirrorWatchers.clear()', 's.mirrorGovernor?.dispose()', 's.mirrorChunks = null']) {
    assert.ok(r.includes(frag), `falta ${frag}`)
  }
})
