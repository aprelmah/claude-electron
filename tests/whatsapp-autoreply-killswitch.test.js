const { test, describe } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const REPO_ROOT = path.resolve(__dirname, '..')
const {
  createAutoReplyGate,
  runPersonaTurn,
  resolveReplyModel,
  buildClaudeArgs,
  runClaudePersona,
  MODEL_FLOOR
} = require(path.join(REPO_ROOT, 'whatsapp', 'whatsapp-auto-reply.js'))

const FALLBACK = 'Recibido. Te responde Luismi en breve.'
const quietLog = { log() {}, warn() {}, error() {} }

// Dobles: send/emit apuntan todo lo que "saldría" hacia el cliente.
function harness({ generate, canReply, sanitize = (t) => String(t || '').trim() }) {
  const sent = []
  const emitted = []
  let toxic = 0
  const run = () => runPersonaTurn({
    generate,
    canReply,
    sanitize,
    onToxic: () => { toxic += 1 },
    send: async (text) => { sent.push(text); return { ok: true, id: 'x' } },
    emit: (p) => { emitted.push(p) },
    fallbackText: FALLBACK,
    log: quietLog
  })
  return { run, sent, emitted, toxicCount: () => toxic }
}

describe('runPersonaTurn: nada sale si el bot ya no puede responder', () => {
  test('claude falla con el bot APAGADO (o el chat en manual) → NO se manda el fallback', async () => {
    const h = harness({ generate: async () => { throw new Error('claude exit 1') }, canReply: () => false })
    const r = await h.run()
    assert.strictEqual(r.mode, 'cancelado')
    assert.deepStrictEqual(h.sent, [], 'no puede salir ningún mensaje')
  })

  test('claude falla con el bot ENCENDIDO → fallback de cortesía, una vez', async () => {
    const h = harness({ generate: async () => { throw new Error('claude exit 1') }, canReply: () => true })
    const r = await h.run()
    assert.strictEqual(r.mode, 'fallback')
    assert.deepStrictEqual(h.sent, [FALLBACK])
    assert.strictEqual(h.emitted[0].mode, 'fallback')
    assert.strictEqual(h.emitted[0].reason, 'error')
  })

  test('el bot se apaga MIENTRAS claude piensa → la respuesta se descarta', async () => {
    let on = true
    const h = harness({ generate: async () => { on = false; return 'hola' }, canReply: () => on })
    const r = await h.run()
    assert.strictEqual(r.mode, 'cancelado')
    assert.deepStrictEqual(h.sent, [])
  })

  test('respuesta normal → se envía tal cual', async () => {
    const h = harness({ generate: async () => 'Buenas, dime', canReply: () => true })
    const r = await h.run()
    assert.strictEqual(r.mode, 'reply')
    assert.deepStrictEqual(h.sent, ['Buenas, dime'])
  })

  test('respuesta tóxica → chat a manual y fallback (sin re-preguntar: lo acabamos de pasar a manual nosotros)', async () => {
    // onToxic real pasa el chat a manual: canReply pasa a false justo antes del fallback.
    let manual = false
    const sent = []
    const r = await runPersonaTurn({
      generate: async () => 'eres idiota',
      canReply: () => !manual,
      sanitize: () => '',
      onToxic: () => { manual = true },
      send: async (t) => { sent.push(t); return { ok: true } },
      emit: () => {},
      fallbackText: FALLBACK,
      log: quietLog
    })
    assert.strictEqual(r.mode, 'fallback')
    assert.strictEqual(manual, true)
    assert.deepStrictEqual(sent, [FALLBACK])
  })
})

describe('createAutoReplyGate: apagar el bot aborta lo que está en vuelo', () => {
  test('bump() aborta la señal de la época anterior y la nueva nace viva', () => {
    const gate = createAutoReplyGate()
    const e0 = gate.epoch
    const s0 = gate.signalFor(e0)
    assert.strictEqual(s0.aborted, false)
    gate.bump()
    assert.strictEqual(s0.aborted, true, 'la señal vieja tiene que abortarse')
    assert.notStrictEqual(gate.epoch, e0)
    assert.strictEqual(gate.signalFor(gate.epoch).aborted, false)
  })

  test('una época caducada recibe una señal YA abortada (no arranca un claude para nada)', () => {
    const gate = createAutoReplyGate()
    const old = gate.epoch
    gate.bump()
    assert.strictEqual(gate.signalFor(old).aborted, true)
  })

  test('isCurrent distingue época viva de caducada', () => {
    const gate = createAutoReplyGate()
    const old = gate.epoch
    assert.strictEqual(gate.isCurrent(old), true)
    gate.bump()
    assert.strictEqual(gate.isCurrent(old), false)
  })
})

describe('integración con un proceso real: BOT OFF mata al hijo y no sale el fallback', () => {
  test('el hijo muere, runClaudePersona rechaza con AbortError y no se envía nada', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-killswitch-'))
    const pidFile = path.join(dir, 'pid')
    const fakeClaude = path.join(dir, 'claude')
    // Un "claude" que apunta su PID y se queda pensando 30 s.
    fs.writeFileSync(fakeClaude, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`, { mode: 0o755 })

    const gate = createAutoReplyGate()
    const epoch = gate.epoch
    let botOn = true
    const h = harness({
      generate: () => runClaudePersona({
        claudeBin: fakeClaude,
        systemPrompt: 'p',
        prompt: 'q',
        env: process.env,
        cwd: dir,
        timeoutMs: 20_000,
        signal: gate.signalFor(epoch),
        model: 'sonnet'
      }),
      canReply: () => botOn && gate.isCurrent(epoch)
    })

    const turn = h.run()
    // Esperar a que el hijo arranque de verdad.
    const t0 = Date.now()
    while (!fs.existsSync(pidFile) || !fs.readFileSync(pidFile, 'utf-8').trim()) {
      if (Date.now() - t0 > 5000) throw new Error('el claude falso no arrancó')
      await new Promise((r) => setTimeout(r, 20))
    }
    const pid = Number(fs.readFileSync(pidFile, 'utf-8').trim())

    // Luismi pulsa BOT OFF.
    botOn = false
    gate.bump()

    const r = await turn
    assert.strictEqual(r.mode, 'cancelado')
    assert.deepStrictEqual(h.sent, [], 'ni respuesta ni fallback')
    // El proceso ya no existe (SIGTERM del abort).
    let alive = true
    for (let i = 0; i < 50 && alive; i++) {
      try { process.kill(pid, 0); await new Promise((res) => setTimeout(res, 40)) } catch { alive = false }
    }
    assert.strictEqual(alive, false, 'el claude en curso tiene que morir al apagar el bot')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('suelo de --model (regla: todo spawn claude pasa --model o vuelve el gate 1M)', () => {
  test('el suelo es sonnet', () => {
    assert.strictEqual(MODEL_FLOOR, 'sonnet')
  })

  test('modelo propio del bot manda', () => {
    assert.strictEqual(resolveReplyModel('haiku', () => 'opus'), 'haiku')
  })

  test('"Default" (vacío) → el modelo por defecto del CLI inyectado', () => {
    assert.strictEqual(resolveReplyModel('', () => 'opus'), 'opus')
    assert.strictEqual(resolveReplyModel('  ', () => ' opus '), 'opus')
  })

  test('sin modelo ni inyección (o inyección rota/vacía) → sonnet', () => {
    assert.strictEqual(resolveReplyModel('', undefined), 'sonnet')
    assert.strictEqual(resolveReplyModel(undefined, null), 'sonnet')
    assert.strictEqual(resolveReplyModel('', () => ''), 'sonnet')
    assert.strictEqual(resolveReplyModel('', () => null), 'sonnet')
    assert.strictEqual(resolveReplyModel('', () => { throw new Error('boom') }), 'sonnet')
  })

  test('buildClaudeArgs garantiza --model aunque el llamador no lo pase (por estructura)', () => {
    const args = buildClaudeArgs({ prompt: 'x', systemPrompt: 'y' })
    const i = args.indexOf('--model')
    assert.ok(i >= 0, args.join(' '))
    assert.strictEqual(args[i + 1], 'sonnet')
  })
})

describe('reintento diferido: BOT OFF durante la espera cancela el reenvío', () => {
  // fetchFn inyectado y ruta ficticia: este test NUNCA toca el bridge.
  const { bridgeFetchWithRetry } = require(path.join(REPO_ROOT, 'whatsapp', 'whatsapp-client.js')).__private
  const notReady = () => { const e = new Error('503 No listo'); e.status = 503; return e }

  test('si al despertar el bot ya no puede responder, no se reenvía', async () => {
    let calls = 0
    const fetchFn = async () => { calls += 1; throw notReady() }
    await assert.rejects(
      bridgeFetchWithRetry('POST', '/ruta-ficticia', { to: 'x' }, { delaysMs: [1, 1], fetchFn, shouldRetry: () => false })
    )
    assert.strictEqual(calls, 1, 'solo el primer intento; el reenvío diferido se cancela')
  })

  test('con el bot vivo reintenta como siempre', async () => {
    let calls = 0
    const fetchFn = async () => { calls += 1; if (calls < 3) throw notReady(); return { ok: true, id: 'z' } }
    const r = await bridgeFetchWithRetry('POST', '/ruta-ficticia', { to: 'x' }, { delaysMs: [1, 1], fetchFn, shouldRetry: () => true })
    assert.deepStrictEqual(r, { ok: true, id: 'z' })
    assert.strictEqual(calls, 3)
  })
})
