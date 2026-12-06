'use strict'

// Respuesta larga troceada en varios mensajes (hallazgo 4, auditoría 2026-12):
// si fallaba un bloque intermedio (p. ej. 429 por ir rápido), el catch de
// finalize reenviaba text.slice(0, MAX_LEN) — el PRINCIPIO otra vez — y el
// resto se perdía. Ahora se recuerda hasta dónde se entregó, se respeta
// retry_after y se continúa desde ahí.

const { test, describe } = require('node:test')
const assert = require('node:assert')
const path = require('path')
const os = require('os')
const fs = require('fs')

const { TelegramBridge } = require(path.join(__dirname, '..', 'telegram-bridge.js'))

function makeBridge(apiImpl) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-finalize-'))
  const bridge = new TelegramBridge({ tmpDir: tmp, stateDir: tmp })
  bridge.running = true
  bridge.config = { enabled: true, botToken: 'x', allowedUsers: new Set(['1']) }
  const waits = []
  bridge._sleep = async (ms) => { waits.push(ms) }
  const calls = []
  bridge._api = async (method, payload) => {
    calls.push({ method, text: payload?.text })
    return apiImpl(method, payload, calls)
  }
  return { bridge, calls, waits }
}

function longText() {
  // Tres bloques nítidos: una línea por bloque con la marca DENTRO de la
  // línea (splitByLimit corta por '\n'; una marca en línea propia acabaría en
  // el bloque anterior). 3710 chars: dos no caben en 3800.
  const block = (tag) => `${tag} ` + 'x'.repeat(3700) + '\n'
  return block('BLOQUE-A') + block('BLOQUE-B') + block('BLOQUE-C')
}

function tooMany(retryAfter) {
  const e = new Error('Telegram sendMessage: Too Many Requests: retry after ' + retryAfter)
  e.description = 'Too Many Requests: retry after ' + retryAfter
  e.errorCode = 429
  e.parameters = { retry_after: retryAfter }
  return e
}

function sentTags(calls) {
  return calls
    .filter((c) => c.method === 'sendMessage' && c.ok !== false)
    .map((c) => (String(c.text).match(/BLOQUE-[A-Z]/) || ['?'])[0])
}

describe('TelegramStream.finalize: troceado sin duplicar (hallazgo 4)', () => {
  test('429 en un bloque intermedio: espera retry_after y continúa SIN reenviar el principio', async () => {
    let failedOnce = false
    const { bridge, calls, waits } = makeBridge((method, payload, all) => {
      if (method === 'sendMessage' && /BLOQUE-B/.test(payload.text) && !failedOnce) {
        failedOnce = true
        all[all.length - 1].ok = false
        throw tooMany(3)
      }
      return { message_id: all.length }
    })
    const { TelegramStream } = require(path.join(__dirname, '..', 'telegram-bridge.js'))
    const stream = new TelegramStream(bridge, 1, null)
    stream.buffer = longText()
    await stream.finalize()
    assert.deepStrictEqual(sentTags(calls), ['BLOQUE-A', 'BLOQUE-B', 'BLOQUE-C'])
    assert.ok(waits.some((ms) => ms >= 3000), `debe respetar retry_after (esperas: ${waits})`)
  })

  test('fallo persistente en un bloque intermedio: jamás reenvía el bloque ya entregado', async () => {
    const { bridge, calls } = makeBridge((method, payload, all) => {
      if (method === 'sendMessage' && /BLOQUE-B/.test(payload.text)) {
        all[all.length - 1].ok = false
        throw new Error('Telegram sendMessage: Bad Request: algo raro')
      }
      return { message_id: all.length }
    })
    const { TelegramStream } = require(path.join(__dirname, '..', 'telegram-bridge.js'))
    const stream = new TelegramStream(bridge, 1, null)
    stream.buffer = longText()
    await stream.finalize()
    const a = sentTags(calls).filter((t) => t === 'BLOQUE-A')
    assert.strictEqual(a.length, 1, `BLOQUE-A enviado ${a.length} veces`)
  })

  test('con mensaje ya en pantalla: el primer bloque se edita y el resto continúa tras un 429', async () => {
    let failedOnce = false
    const { bridge, calls } = makeBridge((method, payload, all) => {
      if (method === 'sendMessage' && /BLOQUE-C/.test(payload.text) && !failedOnce) {
        failedOnce = true
        all[all.length - 1].ok = false
        throw tooMany(1)
      }
      return { message_id: 77 }
    })
    const { TelegramStream } = require(path.join(__dirname, '..', 'telegram-bridge.js'))
    const stream = new TelegramStream(bridge, 1, 77)
    stream.buffer = longText()
    await stream.finalize()
    const edits = calls.filter((c) => c.method === 'editMessageText')
    assert.strictEqual(edits.length, 1)
    assert.match(edits[0].text, /BLOQUE-A/)
    assert.deepStrictEqual(sentTags(calls), ['BLOQUE-B', 'BLOQUE-C'])
  })

  test('"message is not modified" al editar el primer bloque no corta el resto', async () => {
    const { bridge, calls } = makeBridge((method) => {
      if (method === 'editMessageText') {
        const e = new Error('Telegram editMessageText: Bad Request: message is not modified')
        e.description = 'Bad Request: message is not modified'
        throw e
      }
      return { message_id: 5 }
    })
    const { TelegramStream } = require(path.join(__dirname, '..', 'telegram-bridge.js'))
    const stream = new TelegramStream(bridge, 1, 5)
    stream.buffer = longText()
    await stream.finalize()
    assert.deepStrictEqual(sentTags(calls), ['BLOQUE-B', 'BLOQUE-C'])
  })

  test('retry_after desmesurado no bloquea la cola del chat: se rinde sin esperar', async () => {
    const { bridge, waits } = makeBridge((method) => {
      if (method === 'sendMessage') throw tooMany(3600)
      return {}
    })
    await assert.rejects(bridge._sendMessage(1, 'hola'), /Too Many Requests/)
    assert.deepStrictEqual(waits, [])
  })
})
