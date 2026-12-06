'use strict'

// Bot de avisos (hallazgo 5, auditoría 2026-12): el turno tras «Continuar» se
// esperaba DENTRO del bucle de getUpdates — durante los minutos que tarda
// claude el bot no leía nada, ni siquiera el botón «Continuar» de otro aviso.
// Ahora el turno corre aparte, serializado por chat, con un AbortController
// por turno que stop() aborta y cuyo signal recibe onUserReply.

const { describe, test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { createTelegramNotifyBot } = require('../main/telegram-notify-bot')

function tick(ms) { return new Promise((r) => setTimeout(r, ms)) }

async function waitFor(cond, ms = 2000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (cond()) return true
    await tick(5)
  }
  return cond()
}

function deferred() {
  let resolve
  const promise = new Promise((r) => { resolve = r })
  return { promise, resolve }
}

// Telegram falso: getUpdates sirve los lotes que el test empuja; sin lotes,
// long-poll corto abortable. El resto de métodos responde ok y se registra.
function fakeTelegram() {
  const calls = []
  const batches = []
  let updateId = 100
  const postJson = (url, payload, signal, timeoutMs) => {
    const method = url.split('/').pop()
    calls.push({ method, payload, timeoutMs })
    if (method !== 'getUpdates') return Promise.resolve({ ok: true, result: { message_id: 1 } })
    if (batches.length) return Promise.resolve({ ok: true, result: batches.shift() })
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve({ ok: true, result: [] }), 10)
      signal?.addEventListener('abort', () => {
        clearTimeout(t)
        const e = new Error('Aborted'); e.name = 'AbortError'; reject(e)
      }, { once: true })
    })
  }
  return {
    calls,
    postJson,
    push(...updates) { batches.push(updates.map((u) => ({ update_id: ++updateId, ...u }))) },
    sent(method) { return calls.filter((c) => c.method === method) }
  }
}

const msg = (text) => ({ message: { chat: { id: 111 }, from: { id: 111 }, text } })
const cb = (data, id = 'cb1') => ({ callback_query: { id, data, from: { id: 111 }, message: { chat: { id: 111 }, message_id: 9 } } })

async function hotBot(tg, onUserReply) {
  const bot = createTelegramNotifyBot({
    token: 'T',
    stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'tg-notify-turns-')),
    getAllowedUsers: () => ['111'],
    onContinueSession: async () => ({ ok: true }),
    onUserReply,
    postJson: tg.postJson
  })
  await bot.sendTaskNotification({ chatId: 111, text: 'aviso', session: { sessionId: 'sid', cli: 'claude', taskName: 'riego' } })
  const data = tg.sent('sendMessage')[0].payload.reply_markup.inline_keyboard[0][0].callback_data
  return { bot, data }
}

describe('telegram-notify-bot: el turno no bloquea la lectura (hallazgo 5)', () => {
  test('con un turno en curso, el bucle sigue atendiendo botones', async (t) => {
    const tg = fakeTelegram()
    const gate = deferred()
    const { bot, data } = await hotBot(tg, async () => { await gate.promise; return { text: 'hecho' } })
    t.after(() => bot.stop())
    bot.start()
    tg.push(cb(data), msg('riega el huerto'))
    await waitFor(() => tg.sent('sendChatAction').length > 0)
    // Mientras el turno sigue colgado, llega otro botón: debe contestarse YA.
    tg.push(cb('cont:no-existe', 'cb2'))
    const answered = await waitFor(() => tg.sent('answerCallbackQuery').some((c) => c.payload.callback_query_id === 'cb2'))
    assert.ok(answered, 'el botón de otro aviso no debe esperar al turno')
    gate.resolve()
    await waitFor(() => tg.sent('sendMessage').some((c) => c.payload.text === 'hecho'))
    await bot.stop()
  })

  test('dos mensajes del mismo chat se serializan: el segundo turno espera al primero', async (t) => {
    const tg = fakeTelegram()
    const gate = deferred()
    const seen = []
    const { bot, data } = await hotBot(tg, async ({ text }) => {
      seen.push(text)
      if (text === 'uno') await gate.promise
      return { text: `r-${text}` }
    })
    t.after(() => bot.stop())
    bot.start()
    tg.push(cb(data), msg('uno'), msg('dos'))
    await waitFor(() => seen.length >= 1)
    await tick(40)
    assert.deepStrictEqual(seen, ['uno'], 'el segundo turno no puede arrancar con el primero vivo')
    gate.resolve()
    await waitFor(() => seen.length === 2)
    assert.deepStrictEqual(seen, ['uno', 'dos'])
    await bot.stop()
  })

  test('onUserReply recibe un signal que stop() aborta, y no se manda «⚠️ aborted»', async (t) => {
    const tg = fakeTelegram()
    let signal = null
    const { bot, data } = await hotBot(tg, (info) => new Promise((resolve, reject) => {
      signal = info.signal
      info.signal.addEventListener('abort', () => {
        const e = new Error('Aborted'); e.name = 'AbortError'; reject(e)
      }, { once: true })
    }))
    t.after(() => bot.stop())
    bot.start()
    tg.push(cb(data), msg('larga'))
    assert.ok(await waitFor(() => signal !== null), 'onUserReply debe recibir signal')
    assert.strictEqual(signal.aborted, false)
    const before = tg.sent('sendMessage').length
    await bot.stop()
    assert.strictEqual(signal.aborted, true, 'stop() debe abortar el turno en curso')
    await tick(20)
    assert.strictEqual(tg.sent('sendMessage').length, before, 'un turno abortado no manda mensaje de error')
  })

  test('handleUpdate directo sigue esperando al turno (contrato para llamadas sueltas)', async (t) => {
    const tg = fakeTelegram()
    const { bot, data } = await hotBot(tg, async () => { await tick(20); return { text: 'listo' } })
    await bot.handleUpdate({ update_id: 1, ...cb(data) })
    await bot.handleUpdate({ update_id: 2, ...msg('hola') })
    assert.ok(tg.sent('sendMessage').some((c) => c.payload.text === 'listo'))
  })
})

describe('telegram-notify-bot: plazos por petición (hallazgo 2)', () => {
  test('getUpdates lleva plazo = timeout del long-poll + margen; el resto, 30 s', async (t) => {
    const tg = fakeTelegram()
    const { bot } = await hotBot(tg, async () => ({ text: 'x' }))
    t.after(() => bot.stop())
    bot.start()
    await waitFor(() => tg.sent('getUpdates').length > 0)
    await bot.stop()
    const gu = tg.sent('getUpdates')[0]
    assert.strictEqual(gu.timeoutMs, gu.payload.timeout * 1000 + 45000)
    assert.strictEqual(tg.sent('sendMessage')[0].timeoutMs, 30000)
  })
})
