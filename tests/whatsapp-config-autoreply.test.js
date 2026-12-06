const { test, describe, after } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

// HOME se cambia ANTES del require: CONFIG_PATH se calcula al cargar el módulo.
// node --test da un proceso por fichero, así que no contamina a otras suites.
// NUNCA se llama a start(): sin start no hay poll ni fetch al bridge.
const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-cfg-home-'))
process.env.HOME = FAKE_HOME

const REPO_ROOT = path.resolve(__dirname, '..')
const wa = require(path.join(REPO_ROOT, 'whatsapp', 'whatsapp-client.js'))
const { createAutoReplyGate } = require(path.join(REPO_ROOT, 'whatsapp', 'whatsapp-auto-reply.js'))
const { normalizeConfig, loadConfig } = wa.__private || {}
const CONFIG = wa.CONFIG_PATH

function writeConfig(text) {
  fs.mkdirSync(path.dirname(CONFIG), { recursive: true })
  fs.writeFileSync(CONFIG, text)
}
function removeConfig() { fs.rmSync(CONFIG, { force: true }) }

function captureWarn(fn) {
  const orig = console.warn
  const calls = []
  console.warn = (...a) => { calls.push(a.join(' ')) }
  try { return { value: fn(), calls } } finally { console.warn = orig }
}

after(() => { fs.rmSync(FAKE_HOME, { recursive: true, force: true }) })

describe('autoReply falla CERRADO', () => {
  test('CONFIG_PATH vive en el HOME falso (el test no toca la config real)', () => {
    assert.ok(CONFIG.startsWith(FAKE_HOME), CONFIG)
  })

  test('normalizeConfig: solo true explícito enciende el bot', () => {
    assert.strictEqual(normalizeConfig({ autoReply: true }).autoReply, true)
    assert.strictEqual(normalizeConfig({ autoReply: false }).autoReply, false)
    assert.strictEqual(normalizeConfig({}).autoReply, false)
    assert.strictEqual(normalizeConfig(null).autoReply, false)
    assert.strictEqual(normalizeConfig({ autoReply: 'true' }).autoReply, false)
    assert.strictEqual(normalizeConfig({ autoReply: 1 }).autoReply, false)
  })

  test('config.json ausente → bot APAGADO', () => {
    removeConfig()
    assert.strictEqual(loadConfig().autoReply, false)
  })

  test('config.json ilegible → bot APAGADO y aviso', () => {
    writeConfig('{ "autoReply": true, ')
    const { value, calls } = captureWarn(() => loadConfig())
    assert.strictEqual(value.autoReply, false)
    assert.ok(calls.some((c) => /config\.json/.test(c) && /apagado|OFF/i.test(c)), calls.join('\n'))
  })

  test('la config real de Luismi (autoReply:false) no cambia', () => {
    writeConfig(JSON.stringify({ autoReply: false, authorizedNumbers: [] }))
    assert.strictEqual(loadConfig().autoReply, false)
  })

  test('autoReply:true explícito sigue encendiendo', () => {
    writeConfig(JSON.stringify({ autoReply: true }))
    assert.strictEqual(loadConfig().autoReply, true)
  })
})

describe('cableado del kill switch en el cliente', () => {
  test('apagar el bot desde updateConfig aborta el claude en vuelo', () => {
    writeConfig(JSON.stringify({ autoReply: true }))
    const gate = createAutoReplyGate()
    const client = wa.createWhatsAppClient({ replyGate: gate })
    try {
      const signal = gate.signalFor(gate.epoch)
      client.updateConfig({ model: 'haiku' })
      assert.strictEqual(signal.aborted, false, 'guardar otra cosa con el bot ON no aborta nada')
      client.updateConfig({ autoReply: false })
      assert.strictEqual(signal.aborted, true, 'BOT OFF tiene que abortar el turno en vuelo')
    } finally {
      client.stop()
    }
  })

  test('volver a encenderlo no aborta la época nueva', () => {
    writeConfig(JSON.stringify({ autoReply: false }))
    const gate = createAutoReplyGate()
    const client = wa.createWhatsAppClient({ replyGate: gate })
    try {
      client.updateConfig({ autoReply: true })
      const signal = gate.signalFor(gate.epoch)
      client.updateConfig({ effort: 'low' })
      assert.strictEqual(signal.aborted, false)
    } finally {
      client.stop()
    }
  })
})
