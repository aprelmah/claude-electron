'use strict'

// Dictado del terminal: un doble clic o Cmd+Shift+M mantenido lanzaba dos
// grabaciones y la primera dejaba el micro de macOS encendido. renderer.js no
// corre sin DOM: se fija el contrato sobre el código.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')

const SRC = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8')
const fn = (name) => {
  const i = SRC.indexOf(`async function ${name}(`)
  assert.ok(i > 0, `no encuentro ${name}`)
  return SRC.slice(i, SRC.indexOf('\n}\n', i))
}

test('startRecording se marca como arrancando ANTES de pedir el micro', () => {
  const f = fn('startRecording')
  const guard = f.indexOf('if (recording || micStarting) return')
  const mark = f.indexOf('micStarting = true')
  const gum = f.indexOf('getUserMedia')
  assert.ok(guard > 0 && mark > guard && gum > mark)
  assert.ok(/finally \{\s*micStarting = false/.test(f), 'se libera pase lo que pase')
})

test('el atajo ignora la repetición de tecla', () => {
  const i = SRC.indexOf("e.key.toLowerCase() === 'm'")
  assert.ok(/if \(e\.repeat\) return/.test(SRC.slice(i, i + 200)))
})
