'use strict'

// Plazos de las peticiones a Telegram (hallazgo 2, auditoría 2026-12): tras
// reposo o cambio de red un socket medio abierto no da ni error ni datos.
// Sin plazo, getUpdates colgaba el bucle para siempre y un sendMessage
// bloqueaba la cola del chat para siempre. Servidor HTTP LOCAL que se calla
// a propósito; jamás se habla con la API real.

const { test, describe, before, after } = require('node:test')
const assert = require('node:assert')
const http = require('node:http')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')

const ports = require('./helpers/test-ports').forFile(__filename)
const { TelegramBridge } = require(path.join(__dirname, '..', 'telegram-bridge.js'))
const { defaultPostJson } = require('../main/telegram-notify-bot')

let server
let base
const sockets = new Set()

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/ok') {
      req.resume()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, result: 1 }))
      return
    }
    if (req.url === '/slowbody') {
      // Cabeceras y medio cuerpo, y luego silencio: la descarga atascada.
      res.writeHead(200, { 'content-length': '100' })
      res.write('x'.repeat(10))
      return
    }
    // /hang: ni cabeceras. El socket queda abierto y mudo.
    req.resume()
  })
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  for (let i = 0; i < 20; i++) {
    const port = ports.next()
    const ok = await new Promise((resolve) => {
      server.once('error', () => resolve(false))
      server.listen(port, '127.0.0.1', () => resolve(true))
    })
    if (ok) { base = `http://127.0.0.1:${port}`; break }
  }
  assert.ok(base, 'no hubo puerto libre en la banda')
})

after(async () => {
  for (const s of sockets) s.destroy()
  await new Promise((r) => server.close(r))
})

function makeBridge() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-timeouts-'))
  const bridge = new TelegramBridge({ tmpDir: tmp, stateDir: tmp })
  bridge.config = { enabled: true, botToken: 'x', allowedUsers: new Set(['1']) }
  return bridge
}

function isTimeout(err) {
  return err && err.name === 'TimeoutError' && err.code === 'ETIMEDOUT'
}

describe('telegram-bridge: plazo por petición', () => {
  test('_postJson contra un servidor mudo rechaza con TimeoutError reconocible', async () => {
    const bridge = makeBridge()
    const t0 = Date.now()
    await assert.rejects(bridge._postJson(`${base}/hang`, {}, null, 80), isTimeout)
    assert.ok(Date.now() - t0 < 1500)
  })

  test('_postJson sin plazo explícito usa requestTimeoutMs', async () => {
    const bridge = makeBridge()
    bridge.requestTimeoutMs = 60
    await assert.rejects(bridge._postJson(`${base}/hang`, {}), isTimeout)
  })

  test('_postJson normal resuelve y el abort sigue siendo AbortError (no timeout)', async () => {
    const bridge = makeBridge()
    assert.deepStrictEqual(await bridge._postJson(`${base}/ok`, {}, null, 500), { ok: true, result: 1 })
    const ctrl = new AbortController()
    const p = bridge._postJson(`${base}/hang`, {}, ctrl.signal, 5000)
    setTimeout(() => ctrl.abort(), 20)
    await assert.rejects(p, (e) => e.name === 'AbortError')
  })

  test('_downloadBuffer atascado a mitad de cuerpo rechaza con TimeoutError', async () => {
    const bridge = makeBridge()
    bridge.requestTimeoutMs = 80
    await assert.rejects(bridge._downloadBuffer(`${base}/slowbody`), isTimeout)
  })

  test('_downloadBuffer sin cabeceras también vence', async () => {
    const bridge = makeBridge()
    bridge.requestTimeoutMs = 80
    await assert.rejects(bridge._downloadBuffer(`${base}/hang`), isTimeout)
  })

  test('_api: getUpdates = timeout del long-poll + 45 s; el resto, 30 s', async () => {
    const bridge = makeBridge()
    const seen = []
    bridge._postJson = async (url, payload, signal, timeoutMs) => {
      seen.push({ method: url.split('/').pop(), timeoutMs })
      return { ok: true, result: [] }
    }
    await bridge._api('getUpdates', { timeout: 30 })
    await bridge._api('sendMessage', { chat_id: 1, text: 'x' })
    assert.deepStrictEqual(seen, [
      { method: 'getUpdates', timeoutMs: 75000 },
      { method: 'sendMessage', timeoutMs: 30000 }
    ])
  })
})

describe('telegram-notify-bot: plazo por petición', () => {
  test('defaultPostJson contra un servidor mudo rechaza con TimeoutError', async () => {
    await assert.rejects(defaultPostJson(`${base}/hang`, {}, null, 80), isTimeout)
  })

  test('defaultPostJson normal resuelve', async () => {
    assert.deepStrictEqual(await defaultPostJson(`${base}/ok`, {}, null, 500), { ok: true, result: 1 })
  })
})
