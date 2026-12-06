'use strict'

// TaskScheduler: ejecuciones perdidas por reposo y reintentos de red.
// Reloj y temporizadores FALSOS inyectados: nada espera de verdad. Los jobs de
// node-cron sí son reales (su TimeMatcher es el que enumera los slots), y cada
// test hace destroy() para no dejar latidos vivos.

const { test, describe, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const TaskScheduler = require('../scheduler')

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m, 0, 0).getTime()
const MIN = 60_000

function fakeClock(start) {
  const clock = { now: start }
  const timers = new Map()
  let seq = 0
  return {
    clock,
    now: () => clock.now,
    timers: {
      setTimeout: (fn, ms) => {
        const id = ++seq
        timers.set(id, { fn, due: clock.now + Math.max(0, ms || 0) })
        return { id, unref() {} }
      },
      clearTimeout: (h) => { if (h) timers.delete(h.id) }
    },
    pending: () => [...timers.values()].map((t) => t.due - clock.now).sort((a, b) => a - b),
    // Avanza el reloj disparando en orden lo que venza por el camino.
    async advance(ms) {
      const target = clock.now + ms
      for (;;) {
        await settle()
        const due = [...timers.entries()].filter(([, t]) => t.due <= target).sort((a, b) => a[1].due - b[1].due)
        if (!due.length) break
        const [id, t] = due[0]
        timers.delete(id)
        clock.now = Math.max(clock.now, t.due)
        t.fn()
      }
      clock.now = target
      await settle()
    }
  }
}

async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
}

function makePersistence(tasks) {
  const map = new Map(tasks.map((t) => [t.id, { ...t }]))
  const runs = []
  return {
    runs,
    map,
    loadTasks: async () => [...map.values()],
    getTask: async (id) => (map.has(id) ? { ...map.get(id) } : null),
    updateTask: async (id, patch) => {
      const next = { ...(map.get(id) || {}), ...patch, id }
      map.set(id, next)
      return { ...next }
    },
    upsertTask: async (t) => { map.set(t.id, { ...t }); return { ...t } },
    deleteTask: async (id) => { map.delete(id) },
    appendRun: async (r) => { runs.push(r) }
  }
}

function baseTask(over = {}) {
  return {
    id: 't1', name: 'Resumen', cli: 'claude', prompt: 'hola', cron: '0 8 * * *',
    enabled: true, cwd: '/tmp', lastRunAt: null, sinks: { telegram: true, notifyMacOS: false }, ...over
  }
}

// Un assert que falla se salta el destroy() del test y el latido real de
// node-cron mantendría vivo el proceso de test: se limpian todos aquí.
const alive = []
function destroyAll() { while (alive.length) { try { alive.pop().destroy() } catch {} } }

function makeScheduler({ task = baseTask(), start = at(5, 7), executor, sinks, extra = {} } = {}) {
  const fc = fakeClock(start)
  const persistence = makePersistence(Array.isArray(task) ? task : [task])
  const calls = { executor: [], telegram: [], macos: [], broadcast: [] }
  const s = new TaskScheduler({
    executor: executor || (async (t) => { calls.executor.push({ id: t.id, at: fc.clock.now }); return { output: 'ok' } }),
    persistence,
    sinks: sinks || {
      telegram: async ({ run }) => { calls.telegram.push(run) },
      notifyMacOS: ({ run }) => { calls.macos.push(run) }
    },
    broadcast: (ch, p) => calls.broadcast.push({ ch, p }),
    now: fc.now,
    timers: fc.timers,
    resumeDelayMs: 60_000,
    recoveryFallbackMs: 3 * MIN,
    ...extra
  })
  alive.push(s)
  return { s, fc, persistence, calls }
}

describe('tolerancia de node-cron', () => {
  afterEach(destroyAll)

  test('los jobs se crean con 5 min de tolerancia, no con el 1 s por defecto', () => {
    const { s } = makeScheduler()
    s._schedule(baseTask())
    const job = s.jobs.get('t1')
    assert.equal(TaskScheduler.MISSED_TOLERANCE_MS, 5 * MIN)
    assert.equal(job.runner.missedExecutionTolerance, 5 * MIN)
    s.destroy()
  })

  test('el job expone el TimeMatcher que usa el barrido al despertar', () => {
    // Si una subida de node-cron lo quita, el barrido se queda ciego: que falle aquí.
    const { s } = makeScheduler()
    s._schedule(baseTask())
    assert.equal(typeof s.jobs.get('t1').timeMatcher.getNextMatch, 'function')
    s.destroy()
  })
})

describe('execution:missed de node-cron', () => {
  afterEach(destroyAll)

  test('ráfaga del MISMO día → UNA recuperación, al minuto del resume', async () => {
    const { s, fc, calls, persistence } = makeScheduler({ task: baseTask({ cron: '0 * * * *' }), start: at(5, 0, 30) })
    s._schedule(persistence.map.get('t1'))
    const job = s.jobs.get('t1')
    fc.clock.now = at(5, 9, 10)
    for (const h of [1, 2, 3, 4, 5, 6, 7, 8, 9]) job.emit('execution:missed', { date: new Date(at(5, h)) })
    await fc.advance(0)
    assert.equal(calls.executor.length, 0, 'no se ejecuta en el instante del despertar')
    s.onSystemResume()
    await fc.advance(59_000)
    assert.equal(calls.executor.length, 0)
    await fc.advance(2_000)
    assert.equal(calls.executor.length, 1, 'una sola recuperación para toda la ráfaga')
    const run = persistence.runs.at(-1)
    assert.equal(run.status, 'ok')
    assert.equal(run.trigger, 'recovery')
    assert.equal(run.recoveredSlots.length, 9)
    await fc.advance(30 * MIN)
    assert.equal(calls.executor.length, 1, 'no hay segunda recuperación')
    s.destroy()
  })

  test('sin resume, el temporizador de respaldo la lanza igual', async () => {
    const { s, fc, calls, persistence } = makeScheduler()
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 8, 20)
    s.jobs.get('t1').emit('execution:missed', { date: new Date(at(5, 8)) })
    await fc.advance(3 * MIN - 1000)
    assert.equal(calls.executor.length, 0)
    await fc.advance(2000)
    assert.equal(calls.executor.length, 1)
    s.destroy()
  })

  test('slot de AYER → un run "missed" con los slots, aviso por los sinks y sin ejecutar', async () => {
    const { s, fc, calls, persistence } = makeScheduler({ task: baseTask({ cron: '0 21 * * *', lastRunAt: new Date(at(3, 21)).toISOString() }), start: at(4, 20) })
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 7)
    s.jobs.get('t1').emit('execution:missed', { date: new Date(at(4, 21)) })
    await fc.advance(0)
    s.onSystemResume()
    await fc.advance(10 * MIN)
    assert.equal(calls.executor.length, 0, 'lo de días anteriores no se ejecuta tarde')
    const missed = persistence.runs.filter((r) => r.status === 'missed')
    assert.equal(missed.length, 1)
    assert.deepEqual(missed[0].missedSlots, [new Date(at(4, 21)).toISOString()])
    assert.equal(missed[0].missedCount, 1)
    assert.match(missed[0].error, /04\/12 21:00/)
    assert.equal(calls.telegram.length, 1, 'se avisa por el sink de Telegram de la tarea')
    assert.equal(calls.telegram[0].status, 'missed')
    assert.equal(calls.macos.length, 0, 'notifyMacOS apagado en la tarea → no')
    const t = persistence.map.get('t1')
    assert.equal(t.lastStatus, 'missed')
    assert.equal(t.lastRunAt, new Date(at(3, 21)).toISOString(), 'lastRunAt NO se toca: no hubo ejecución')
    assert.ok(calls.broadcast.some((b) => b.ch === 'tasks:run-finished' && b.p.status === 'missed'))
    s.destroy()
  })

  test('ráfaga mixta: un "missed" para lo de ayer y una recuperación para lo de hoy', async () => {
    const { s, fc, calls, persistence } = makeScheduler({ task: baseTask({ cron: '0 * * * *' }), start: at(4, 22, 30) })
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 2, 10)
    for (const [d, h] of [[4, 23], [5, 0], [5, 1], [5, 2]]) s.jobs.get('t1').emit('execution:missed', { date: new Date(at(d, h)) })
    await fc.advance(0)
    s.onSystemResume()
    await fc.advance(2 * MIN)
    const missed = persistence.runs.filter((r) => r.status === 'missed')
    assert.equal(missed.length, 1)
    assert.equal(missed[0].missedCount, 1)
    assert.equal(calls.executor.length, 1)
    assert.equal(persistence.runs.at(-1).recoveredSlots.length, 3)
    s.destroy()
  })

  test('tarea deshabilitada o borrada antes de decidir → nada', async () => {
    const { s, fc, calls, persistence } = makeScheduler()
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 8, 30)
    s.jobs.get('t1').emit('execution:missed', { date: new Date(at(5, 8)) })
    await s.deleteTask('t1')
    await fc.advance(10 * MIN)
    assert.equal(calls.executor.length, 0)
    assert.equal(persistence.runs.length, 0)
    s.destroy()
  })

  test('deshabilitar con la recuperación ya pendiente la cancela', async () => {
    const { s, fc, calls, persistence } = makeScheduler()
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 8, 30)
    s.jobs.get('t1').emit('execution:missed', { date: new Date(at(5, 8)) })
    await fc.advance(0)
    await s.toggle('t1', false)
    s.onSystemResume()
    await fc.advance(10 * MIN)
    assert.equal(calls.executor.length, 0)
    s.destroy()
  })

  test('si ya hay un run activo de esa tarea, no se recupera', async () => {
    const { s, fc, calls, persistence } = makeScheduler()
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 8, 30)
    s.jobs.get('t1').emit('execution:missed', { date: new Date(at(5, 8)) })
    await fc.advance(0)
    s.activeRuns.set('t1', new AbortController())
    s.onSystemResume()
    await fc.advance(2 * MIN)
    assert.equal(calls.executor.length, 0)
    s.activeRuns.delete('t1')
    s.destroy()
  })

  test('si alguien la ejecutó después del slot (p. ej. a mano), no se recupera', async () => {
    const { s, fc, calls, persistence } = makeScheduler()
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 8, 30)
    s.jobs.get('t1').emit('execution:missed', { date: new Date(at(5, 8)) })
    await fc.advance(0)
    persistence.map.get('t1').lastRunAt = new Date(at(5, 8, 31)).toISOString()
    s.onSystemResume()
    await fc.advance(2 * MIN)
    assert.equal(calls.executor.length, 0)
    s.destroy()
  })

  test('si la recuperación cae pasada la medianoche, pasa a "missed"', async () => {
    const { s, fc, calls, persistence } = makeScheduler({ task: baseTask({ cron: '0 23 * * *' }), start: at(5, 22) })
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 23, 58)
    s.jobs.get('t1').emit('execution:missed', { date: new Date(at(5, 23)) })
    await fc.advance(5 * MIN)
    assert.equal(calls.executor.length, 0)
    assert.equal(persistence.runs.filter((r) => r.status === 'missed').length, 1)
    s.destroy()
  })

  test('un slot ya contado no se cuenta dos veces', async () => {
    const { s, fc, calls, persistence } = makeScheduler()
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 8, 30)
    const job = s.jobs.get('t1')
    job.emit('execution:missed', { date: new Date(at(5, 8)) })
    await fc.advance(4 * MIN)
    assert.equal(calls.executor.length, 1)
    job.emit('execution:missed', { date: new Date(at(5, 8)) })
    await fc.advance(10 * MIN)
    assert.equal(calls.executor.length, 1)
    s.destroy()
  })
})

describe('onSystemResume: barrido y re-armado', () => {
  afterEach(destroyAll)

  test('encuentra los slots que pasaron dormido aunque node-cron no avisara', async () => {
    // Los temporizadores de Node no cuentan el reposo: el latido de node-cron
    // llegaría tarde. El barrido usa el reloj de pared.
    const { s, fc, calls, persistence } = makeScheduler({ start: at(5, 6) })
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 10)
    s.onSystemResume()
    await fc.advance(61_000)
    assert.equal(calls.executor.length, 1)
    assert.deepEqual(persistence.runs.at(-1).recoveredSlots, [new Date(at(5, 8)).toISOString()])
    s.destroy()
  })

  test('el barrido de un reposo de varios días: perdido lo anterior, recuperado lo de hoy', async () => {
    const { s, fc, calls, persistence } = makeScheduler({ start: at(3, 9) })
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 9)
    s.onSystemResume()
    await fc.advance(61_000)
    const missed = persistence.runs.filter((r) => r.status === 'missed')
    assert.equal(missed.length, 1)
    assert.deepEqual(missed[0].missedSlots, [new Date(at(4, 8)).toISOString()])
    assert.equal(calls.executor.length, 1)
    s.destroy()
  })

  test('un cron muy frecuente tras un reposo largo no se queda sin ver los slots de hoy', async () => {
    const { s, fc, calls, persistence } = makeScheduler({ task: baseTask({ cron: '* * * * *' }), start: at(3, 0) })
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 9)
    s.onSystemResume()
    await fc.advance(61_000)
    assert.equal(calls.executor.length, 1, 'se recupera una vez')
    s.destroy()
  })

  test('re-arma los jobs: siguen arrancados tras el resume', () => {
    const { s, persistence } = makeScheduler()
    s._schedule(persistence.map.get('t1'))
    const job = s.jobs.get('t1')
    s.onSystemResume()
    assert.notEqual(job.getStatus(), 'stopped')
    assert.equal(s.jobs.get('t1'), job)
    s.destroy()
  })

  test('sin nada perdido, resume no ejecuta nada', async () => {
    const { s, fc, calls, persistence } = makeScheduler({ start: at(5, 9) })
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 9, 30)
    s.onSystemResume()
    await fc.advance(10 * MIN)
    assert.equal(calls.executor.length, 0)
    assert.equal(persistence.runs.length, 0)
    s.destroy()
  })

  test('un resume tardío reprograma la recuperación al minuto del resume', async () => {
    const { s, fc, calls, persistence } = makeScheduler()
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 8, 30)
    s.jobs.get('t1').emit('execution:missed', { date: new Date(at(5, 8)) })
    await fc.advance(2 * MIN)
    s.onSystemResume()
    await fc.advance(59_000)
    assert.equal(calls.executor.length, 0, 'no antes del minuto tras el resume')
    await fc.advance(2_000)
    assert.equal(calls.executor.length, 1)
    s.destroy()
  })
})

describe('reintentos por error de red', () => {
  afterEach(destroyAll)

  const netErr = () => { throw new Error("API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)") }

  test('cron con error de red: reintenta a los 2, 5 y 10 min y cada intento deja su run', async () => {
    const { s, fc, calls, persistence } = makeScheduler({ executor: async () => netErr() })
    s._schedule(persistence.map.get('t1'))
    await s.runNow('t1', { trigger: 'cron' })
    assert.equal(persistence.runs.length, 1)
    assert.ok(persistence.runs[0].retryAt, 'el run anota cuándo se reintenta')
    await fc.advance(2 * MIN)
    assert.equal(persistence.runs.length, 2)
    assert.equal(persistence.runs[1].trigger, 'retry')
    assert.equal(persistence.runs[1].attempt, 1)
    await fc.advance(5 * MIN)
    assert.equal(persistence.runs.length, 3)
    await fc.advance(10 * MIN)
    assert.equal(persistence.runs.length, 4)
    assert.equal(persistence.runs[3].attempt, 3)
    assert.equal(persistence.runs[3].retryAt, undefined)
    await fc.advance(60 * MIN)
    assert.equal(persistence.runs.length, 4, 'tras el tercer reintento, se para')
    assert.equal(calls.telegram.length, 1, 'solo avisa el fallo definitivo, no cada intento')
    s.destroy()
  })

  test('si el reintento sale bien, se acaba la cadena y avisa del OK', async () => {
    let n = 0
    const { s, fc, calls, persistence } = makeScheduler({ executor: async () => { if (n++ === 0) netErr(); return { output: 'bien' } } })
    s._schedule(persistence.map.get('t1'))
    await s.runNow('t1', { trigger: 'cron' })
    await fc.advance(2 * MIN)
    assert.deepEqual(persistence.runs.map((r) => r.status), ['error', 'ok'])
    assert.equal(calls.telegram.length, 1)
    assert.equal(calls.telegram[0].status, 'ok')
    await fc.advance(30 * MIN)
    assert.equal(persistence.runs.length, 2)
    s.destroy()
  })

  test('errores que no son de red no se reintentan', async () => {
    const { s, fc, persistence } = makeScheduler({ executor: async () => { throw new Error("You've hit your session limit · resets 10pm") } })
    s._schedule(persistence.map.get('t1'))
    await s.runNow('t1', { trigger: 'cron' })
    await fc.advance(30 * MIN)
    assert.equal(persistence.runs.length, 1)
    assert.deepEqual(fc.pending(), [])
    s.destroy()
  })

  test('un «Ejecutar ahora» manual no se reintenta a espaldas del usuario', async () => {
    const { s, fc, persistence } = makeScheduler({ executor: async () => netErr() })
    s._schedule(persistence.map.get('t1'))
    await s.runNow('t1')
    await fc.advance(30 * MIN)
    assert.equal(persistence.runs.length, 1)
    s.destroy()
  })

  test('deshabilitar, borrar o parar el scheduler cancela el reintento pendiente', async () => {
    for (const parar of [
      (s) => s.toggle('t1', false),
      (s) => s.deleteTask('t1'),
      (s) => s.destroy()
    ]) {
      const { s, fc, persistence } = makeScheduler({ executor: async () => netErr() })
      s._schedule(persistence.map.get('t1'))
      await s.runNow('t1', { trigger: 'cron' })
      await parar(s)
      await fc.advance(30 * MIN)
      assert.equal(persistence.runs.length, 1)
      s.destroy()
    }
  })

  test('si otro run ocurre entre medias, el reintento sobra', async () => {
    const { s, fc, persistence } = makeScheduler({ executor: async () => netErr() })
    s._schedule(persistence.map.get('t1'))
    await s.runNow('t1', { trigger: 'cron' })
    fc.clock.now += 1000
    persistence.map.get('t1').lastRunAt = new Date(fc.clock.now).toISOString()
    await fc.advance(30 * MIN)
    assert.equal(persistence.runs.length, 1)
    s.destroy()
  })

  test('la recuperación tras el reposo también se reintenta si falla la red', async () => {
    let n = 0
    const { s, fc, persistence } = makeScheduler({ executor: async () => { if (n++ === 0) netErr(); return { output: 'ok' } } })
    s._schedule(persistence.map.get('t1'))
    fc.clock.now = at(5, 8, 30)
    s.jobs.get('t1').emit('execution:missed', { date: new Date(at(5, 8)) })
    await fc.advance(0)
    s.onSystemResume()
    await fc.advance(61_000)
    await fc.advance(2 * MIN)
    assert.deepEqual(persistence.runs.map((r) => [r.trigger, r.status]), [['recovery', 'error'], ['retry', 'ok']])
    s.destroy()
  })
})
