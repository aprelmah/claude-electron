'use strict'

// runInChatQueue (auditoría 2026-12): el «Continuar» del bot de avisos lanzaba
// su turno con onRunQuery DIRECTO, fuera de la cola por chat del bridge. Con
// un turno del bot principal en curso en el mismo chat salían dos --resume de
// la misma sesión a la vez y la conversación se bifurcaba. Este método mete
// cualquier trabajo en LA MISMA cola que usan los mensajes del bridge.

const { test, describe } = require('node:test')
const assert = require('node:assert')
const path = require('path')
const os = require('os')
const fs = require('fs')

const { TelegramBridge } = require(path.join(__dirname, '..', 'telegram-bridge.js'))

function tick(ms) { return new Promise((r) => setTimeout(r, ms)) }

function makeBridge(onRunQuery) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-chatq-'))
  const bridge = new TelegramBridge({
    tmpDir: tmp,
    stateDir: tmp,
    onRunQuery,
    onGetActiveCli: () => 'claude',
    onStatus: () => {}
  })
  bridge.running = true
  bridge.config = { enabled: true, botToken: 'x', allowedUsers: new Set(['1']) }
  bridge._sendMessage = async () => ({ message_id: 1 })
  bridge._editMessage = async () => ({})
  bridge._sendChatAction = async () => ({})
  bridge._extractAndSendFiles = async (chatId, text) => text
  return bridge
}

function tracker() {
  let inflight = 0
  let max = 0
  const log = []
  return {
    log,
    get max() { return max },
    job(name, ms, result) {
      return async () => {
        inflight++; max = Math.max(max, inflight); log.push(`+${name}`)
        await tick(ms)
        inflight--; log.push(`-${name}`)
        return result
      }
    }
  }
}

describe('telegram-bridge: runInChatQueue', () => {
  test('dos trabajos del mismo chat no se solapan y devuelve lo que devuelve fn', async () => {
    const bridge = makeBridge()
    const t = tracker()
    const p1 = bridge.runInChatQueue(42, t.job('a', 30, 'ra'))
    const p2 = bridge.runInChatQueue(42, t.job('b', 5, 'rb'))
    assert.deepStrictEqual(await Promise.all([p1, p2]), ['ra', 'rb'])
    assert.strictEqual(t.max, 1)
    assert.deepStrictEqual(t.log, ['+a', '-a', '+b', '-b'])
  })

  test('chats distintos corren en paralelo', async () => {
    const bridge = makeBridge()
    const t = tracker()
    await Promise.all([
      bridge.runInChatQueue(1, t.job('a', 30)),
      bridge.runInChatQueue(2, t.job('b', 30))
    ])
    assert.strictEqual(t.max, 2)
  })

  test('un fallo de fn se propaga al llamante pero no rompe la cola', async () => {
    const bridge = makeBridge()
    const p1 = bridge.runInChatQueue(7, async () => { throw new Error('boom') })
    const p2 = bridge.runInChatQueue(7, async () => 'sigue')
    await assert.rejects(p1, /boom/)
    assert.strictEqual(await p2, 'sigue')
  })

  test('comparte cola con los mensajes del bridge: chatId número o texto es el MISMO chat', async () => {
    const order = []
    const bridge = makeBridge(async () => {
      order.push('+bridge')
      await tick(30)
      order.push('-bridge')
      return { text: 'ok' }
    })
    // El bridge recibe chat.id como NÚMERO; main.js suele pasar String(chatId).
    const viaBridge = bridge._enqueueQuery(555, 'hola')
    await tick(1)
    const viaAvisos = bridge.runInChatQueue('555', async () => { order.push('+avisos'); return 'r' })
    await Promise.all([viaBridge, viaAvisos])
    assert.deepStrictEqual(order, ['+bridge', '-bridge', '+avisos'])
  })

  test('tras un trabajo encolado, un mensaje del bridge espera su turno', async () => {
    const order = []
    const bridge = makeBridge(async () => { order.push('bridge'); return { text: 'ok' } })
    const avisos = bridge.runInChatQueue(9, async () => { await tick(30); order.push('avisos') })
    await tick(1)
    const msg = bridge._enqueueQuery(9, 'hola')
    await Promise.all([avisos, msg])
    assert.deepStrictEqual(order, ['avisos', 'bridge'])
  })
})
