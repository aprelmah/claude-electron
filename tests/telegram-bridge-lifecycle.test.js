'use strict'

// Ciclo de vida del bucle de lectura del bridge (auditoría 2026-12):
// 1) Arrancar sin red dejaba el bridge MUERTO: start() fallaba en getMe, el
//    bucle no nacía y nadie reintentaba (main.js llama una sola vez). Y el
//    estado seguía diciendo running:true → el doctor lo daba por bueno.
// 3) Reiniciar con el bucle viejo dormido tras un error dejaba DOS bucles de
//    getUpdates peleándose (409): stop() esperaba 1 s y el viejo dormía más,
//    al despertar veía running=true otra vez y seguía.
// Todo con _api inyectado: jamás se habla con Telegram.

const { test, describe } = require('node:test')
const assert = require('node:assert')
const path = require('path')
const os = require('os')
const fs = require('fs')

const { TelegramBridge } = require(path.join(__dirname, '..', 'telegram-bridge.js'))

function tick(ms) { return new Promise((r) => setTimeout(r, ms)) }

async function waitFor(cond, ms = 2000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (cond()) return true
    await tick(5)
  }
  return cond()
}

function makeBridge() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-lifecycle-'))
  const statuses = []
  const bridge = new TelegramBridge({ tmpDir: tmp, stateDir: tmp, onStatus: (s) => statuses.push(s) })
  bridge._registerCommandMenu = async () => {}
  // Reintentos y pausas en milisegundos: nada de esperas reales largas.
  bridge.connectRetryMinMs = 10
  bridge.connectRetryMaxMs = 40
  bridge.pollErrorPauseMs = 30
  return { bridge, statuses }
}

function abortable(signal, ms, value) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(value), ms)
    if (signal) {
      signal.addEventListener('abort', () => {
        clearTimeout(t)
        const e = new Error('aborted'); e.name = 'AbortError'; reject(e)
      }, { once: true })
    }
  })
}

const CFG = { enabled: true, botToken: 'x', allowedUsers: ['1'] }

describe('telegram-bridge: arranque sin red (hallazgo 1)', () => {
  test('sin red al arrancar reintenta con backoff y el bucle nace cuando vuelve', async (t) => {
    const { bridge } = makeBridge()
    let online = false
    let connectAttempts = 0
    let getUpdatesCalls = 0
    bridge._api = async (method, payload, signal) => {
      // Cada intento de conexión empieza por deleteWebhook (luego getMe).
      if (method === 'deleteWebhook') connectAttempts++
      if (!online) throw new Error('getaddrinfo ENOTFOUND api.telegram.org')
      if (method === 'getUpdates') { getUpdatesCalls++; return abortable(signal, 20, []) }
      return { username: 'stub' }
    }
    t.after(() => bridge.stop())
    const res = await bridge.applyConfig(CFG)
    // La config se guardó y el bridge sigue intentándolo: no es un fallo de config.
    assert.strictEqual(res.ok, true)
    assert.strictEqual(res.running, false, 'sin bucle vivo no puede decir running')
    const st = bridge.getStatus()
    assert.strictEqual(st.running, false)
    assert.strictEqual(st.connecting, true)
    assert.match(st.lastError, /ENOTFOUND/)

    await tick(60)
    assert.ok(connectAttempts >= 2, `debe reintentar la conexión (intentos: ${connectAttempts})`)
    online = true
    assert.ok(await waitFor(() => getUpdatesCalls > 0), 'el bucle de lectura debe arrancar al volver la red')
    const after = bridge.getStatus()
    assert.strictEqual(after.running, true)
    assert.strictEqual(after.connecting, false)
    assert.strictEqual(after.lastError, '')
    assert.strictEqual(after.botUsername, 'stub')
    await bridge.stop()
  })

  test('el backoff crece y se topa en connectRetryMaxMs', async (t) => {
    const { bridge } = makeBridge()
    t.after(() => bridge.stop())
    const waits = []
    const realPause = bridge._pause.bind(bridge)
    bridge._pause = (ms, signal) => { waits.push(ms); return realPause(1, signal) }
    bridge._api = async () => { throw new Error('ECONNRESET') }
    await bridge.applyConfig(CFG)
    await waitFor(() => waits.length >= 5)
    await bridge.stop()
    assert.deepStrictEqual(waits.slice(0, 4), [10, 20, 40, 40])
  })

  test('token inválido (401) es error de config: NO reintenta y queda parado', async () => {
    const { bridge } = makeBridge()
    let calls = 0
    bridge._api = async () => {
      calls++
      const e = new Error('Telegram getMe: Unauthorized'); e.errorCode = 401; throw e
    }
    const res = await bridge.applyConfig(CFG)
    assert.strictEqual(res.ok, false)
    assert.match(res.error, /Unauthorized/)
    await tick(60)
    assert.strictEqual(calls, 1, 'un 401 no se arregla reintentando')
    assert.strictEqual(bridge.getStatus().running, false)
    assert.strictEqual(bridge.getStatus().connecting, false)
  })

  test('stop() durante los reintentos los corta en seco', async (t) => {
    const { bridge } = makeBridge()
    t.after(() => bridge.stop())
    let calls = 0
    bridge._api = async () => { calls++; throw new Error('ENOTFOUND') }
    await bridge.applyConfig(CFG)
    await tick(30)
    await bridge.stop()
    const frozen = calls
    await tick(80)
    assert.strictEqual(calls, frozen, 'tras stop() no debe haber más intentos')
    assert.strictEqual(bridge.getStatus().connecting, false)
  })

  test('el doctor no lo da por bueno mientras reconecta', async (t) => {
    const { createHealthCollectors } = require('../main/health-collectors')
    const { bridge } = makeBridge()
    t.after(() => bridge.stop())
    bridge._api = async () => { throw new Error('ENOTFOUND') }
    await bridge.applyConfig(CFG)
    const hc = createHealthCollectors({
      getAppConfig: () => ({ telegram: CFG }),
      getTelegramBridge: () => bridge
    })
    const h = hc.collectTelegramHealth()
    await bridge.stop()
    assert.notStrictEqual(h.state, 'linked')
    assert.strictEqual(h.running, false)
  })
})

describe('telegram-bridge: un solo bucle de lectura (hallazgo 3)', () => {
  test('reiniciar con el bucle viejo dormido tras un error no deja dos getUpdates', async (t) => {
    const { bridge } = makeBridge()
    t.after(() => bridge.stop())
    bridge.pollErrorPauseMs = 120 // el viejo duerme MÁS de lo que tarda el reinicio
    let inflight = 0
    let maxInflight = 0
    let first = true
    bridge._api = async (method, payload, signal) => {
      if (method !== 'getUpdates') return { username: 'stub' }
      inflight++; maxInflight = Math.max(maxInflight, inflight)
      try {
        if (first) { first = false; throw new Error('ENOTFOUND') }
        return await abortable(signal, 30, [])
      } finally { inflight-- }
    }
    await bridge.applyConfig(CFG)
    await tick(10) // el primer getUpdates falla y el bucle se pone a dormir
    await bridge.applyConfig(CFG)
    await tick(300)
    await bridge.stop()
    assert.strictEqual(maxInflight, 1, 'nunca dos getUpdates a la vez')
  })

  test('stop() despierta al bucle dormido: no espera la pausa entera', async (t) => {
    const { bridge } = makeBridge()
    t.after(() => bridge.stop())
    bridge.pollErrorPauseMs = 5000
    bridge._api = async (method) => {
      if (method === 'getUpdates') throw new Error('ECONNRESET')
      return { username: 'stub' }
    }
    await bridge.applyConfig(CFG)
    await tick(10)
    const loop = bridge.loopPromise
    assert.ok(loop, 'debe haber bucle')
    const t0 = Date.now()
    await bridge.stop()
    await loop
    assert.ok(Date.now() - t0 < 500, `stop tardó ${Date.now() - t0} ms`)
  })

  test('un timeout de getUpdates es transitorio: el bucle sigue y el error se limpia al recuperarse', async (t) => {
    const { bridge } = makeBridge()
    t.after(() => bridge.stop())
    let n = 0
    bridge._api = async (method, payload, signal) => {
      if (method !== 'getUpdates') return { username: 'stub' }
      n++
      if (n === 1) {
        const e = new Error('Telegram getUpdates: sin respuesta en 75 s'); e.name = 'TimeoutError'; e.code = 'ETIMEDOUT'
        throw e
      }
      return abortable(signal, 10, [])
    }
    await bridge.applyConfig(CFG)
    assert.ok(await waitFor(() => n >= 3), 'el bucle debe seguir vivo tras el timeout')
    assert.strictEqual(bridge.getStatus().running, true)
    assert.strictEqual(bridge.getStatus().lastError, '', 'recuperado: no debe quedar "con error" para siempre')
    await bridge.stop()
  })
})
