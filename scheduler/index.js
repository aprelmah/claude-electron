const crypto = require('crypto')
const cron = require('node-cron')
const { formatPreflightFailure } = require('../main/execution-policy')
const {
  toMs,
  classifyMissed,
  listSlotsBetween,
  startOfLocalDay,
  describeMissed
} = require('./missed-runs')
const { isNetworkError, RETRY_DELAYS_MS } = require('./network-retry')
let cronParser = null
try { cronParser = require('cron-parser') } catch {}

// node-cron 4 DESCARTA en silencio un disparo que llega más tarde que
// `missedExecutionTolerance` (1 s por defecto) y solo emite `execution:missed`.
// Con 5 min, un bloqueo breve del proceso ya no se come el run: node-cron lo
// ejecuta tarde (si es antes del siguiente slot).
const MISSED_TOLERANCE_MS = 5 * 60 * 1000
// Al despertar la red suele no estar lista: la recuperación espera un poco.
const RESUME_DELAY_MS = 60 * 1000
// Respaldo si el aviso de resume no llega nunca (DarkWake, cableado ausente…).
const RECOVERY_FALLBACK_MS = 3 * 60 * 1000
const MAX_RECORDED_SLOTS = 20
// Solo se reintenta lo que lanzó el propio scheduler: un «Ejecutar ahora» que
// falla lo ve el usuario en el acto; repetirlo a su espalda sería una sorpresa.
const RETRY_TRIGGERS = new Set(['cron', 'recovery', 'retry'])

function numOr(v, fallback) {
  return Number.isFinite(v) && v >= 0 ? v : fallback
}

class TaskScheduler {
  constructor({
    executor,
    sinks,
    persistence,
    broadcast,
    preflight,
    now,
    timers,
    resumeDelayMs,
    recoveryFallbackMs,
    retryDelaysMs,
    missedToleranceMs
  }) {
    if (typeof executor !== 'function') throw new Error('TaskScheduler: executor requerido')
    if (!persistence) throw new Error('TaskScheduler: persistence requerido')
    this.executor = executor
    this.sinks = sinks || {}
    this.persistence = persistence
    this.broadcast = typeof broadcast === 'function' ? broadcast : () => {}
    this.preflight = typeof preflight === 'function' ? preflight : null
    this.jobs = new Map()
    this.activeRuns = new Map()
    // Reloj y temporizadores inyectables: los tests no esperan de verdad.
    this._now = typeof now === 'function' ? now : () => Date.now()
    this._timers = timers && typeof timers.setTimeout === 'function' && typeof timers.clearTimeout === 'function'
      ? timers
      : { setTimeout, clearTimeout }
    this.resumeDelayMs = numOr(resumeDelayMs, RESUME_DELAY_MS)
    this.recoveryFallbackMs = numOr(recoveryFallbackMs, RECOVERY_FALLBACK_MS)
    this.retryDelaysMs = Array.isArray(retryDelaysMs) ? retryDelaysMs.slice() : RETRY_DELAYS_MS.slice()
    this.missedToleranceMs = numOr(missedToleranceMs, MISSED_TOLERANCE_MS)
    this._cursors = new Map()      // taskId → ms del último slot ya contado (disparado o perdido)
    this._missedBuffer = new Map() // taskId → { slots, timer }: la ráfaga antes de decidir
    this._recoveries = new Map()   // taskId → { slots, timer }: como mucho UNA por tarea
    this._retries = new Map()      // taskId → { attempt, failedAt, timer }
    this._lastResumeAt = null
  }

  _setTimer(fn, ms) {
    const h = this._timers.setTimeout(fn, Math.max(0, ms))
    // Un temporizador del scheduler no debe mantener vivo el proceso por sí solo.
    if (h && typeof h.unref === 'function') h.unref()
    return h
  }

  _clearTimer(h) {
    if (h == null) return
    try { this._timers.clearTimeout(h) } catch {}
  }

  async init() {
    const tasks = await this.persistence.loadTasks()
    for (const task of tasks) {
      if (task.enabled) this._schedule(task)
    }
  }

  // node-cron 4 declara stop() como `void | Promise<void>`: un rechazo
  // asíncrono se escaparía de un try/catch síncrono. Punto único para pararlos.
  _stopJob(job) {
    if (!job) return
    try {
      const r = job.stop()
      if (r && typeof r.then === 'function') r.catch(() => {})
    } catch {}
  }

  _schedule(task) {
    if (!task || !task.cron) return
    if (!cron.validate(task.cron)) return
    if (this.jobs.has(task.id)) {
      this._stopJob(this.jobs.get(task.id))
      this.jobs.delete(task.id)
    }
    // Sin `{ scheduled: true }`: esa opción desapareció en node-cron 4 y las
    // tareas creadas con schedule() arrancan solas (createTask() no arranca).
    const job = cron.schedule(task.cron, (ctx) => {
      this._markSlot(task.id, ctx && ctx.date)
      this.runNow(task.id, { trigger: 'cron' }).catch(() => {})
    }, { missedExecutionTolerance: this.missedToleranceMs })
    if (typeof job.on === 'function') {
      job.on('execution:missed', (ctx) => this._onMissedSlot(task.id, ctx && ctx.date))
    }
    this.jobs.set(task.id, job)
    // Lo anterior a programarla no es asunto nuestro (app cerrada: fuera de alcance).
    this._cursors.set(task.id, this._now())
    this._updateNextRun(task).catch(() => {})
  }

  // ── Ejecuciones perdidas ──────────────────────────────────────────────

  _markSlot(taskId, date) {
    const ms = toMs(date)
    if (!Number.isFinite(ms)) return
    const cur = this._cursors.get(taskId)
    if (!Number.isFinite(cur) || ms > cur) this._cursors.set(taskId, ms)
  }

  _onMissedSlot(taskId, date) {
    const ms = toMs(date)
    if (!Number.isFinite(ms) || !this.jobs.has(taskId)) return
    const cur = this._cursors.get(taskId)
    if (Number.isFinite(cur) && ms <= cur) return // ya contado
    this._cursors.set(taskId, ms)
    let buf = this._missedBuffer.get(taskId)
    if (!buf) {
      buf = { slots: [], timer: null }
      this._missedBuffer.set(taskId, buf)
      // node-cron emite la ráfaga entera de forma síncrona en un mismo latido:
      // se recoge completa y se decide UNA vez, no slot a slot.
      buf.timer = this._setTimer(() => { this._flushMissed(taskId).catch(() => {}) }, 0)
    }
    buf.slots.push(ms)
  }

  async _getTaskSafe(taskId) {
    try { return await this.persistence.getTask(taskId) } catch { return null }
  }

  _decide(task, slots) {
    return classifyMissed({
      slots,
      now: this._now(),
      lastRunAt: task && task.lastRunAt,
      // Deshabilitada o borrada → nada. `jobs` es la verdad de "sigue programada".
      enabled: !!(task && task.enabled && this.jobs.has(task.id))
    })
  }

  async _flushMissed(taskId) {
    const buf = this._missedBuffer.get(taskId)
    if (!buf) return
    this._missedBuffer.delete(taskId)
    const task = await this._getTaskSafe(taskId)
    const { recoverSlots, missedSlots } = this._decide(task, buf.slots)
    if (missedSlots.length) await this._recordMissed(task, missedSlots)
    if (recoverSlots.length) this._queueRecovery(taskId, recoverSlots)
  }

  _queueRecovery(taskId, slots) {
    const pending = this._recoveries.get(taskId)
    if (pending) {
      pending.slots = [...new Set([...pending.slots, ...slots])].sort((a, b) => a - b)
      return
    }
    this._recoveries.set(taskId, { slots: slots.slice(), timer: null })
    this._armRecovery(taskId, this._recoveryDelay())
  }

  // Si acabamos de despertar, se espera lo que falte del margen post-resume;
  // si no ha habido resume, el respaldo.
  _recoveryDelay() {
    if (this._lastResumeAt != null) {
      const since = this._now() - this._lastResumeAt
      if (since >= 0 && since < this.resumeDelayMs) return this.resumeDelayMs - since
    }
    return this.recoveryFallbackMs
  }

  _armRecovery(taskId, delay) {
    const entry = this._recoveries.get(taskId)
    if (!entry) return
    this._clearTimer(entry.timer)
    entry.timer = this._setTimer(() => { this._fireRecovery(taskId).catch(() => {}) }, delay)
  }

  async _fireRecovery(taskId) {
    const entry = this._recoveries.get(taskId)
    if (!entry) return
    this._recoveries.delete(taskId)
    this._clearTimer(entry.timer)
    const task = await this._getTaskSafe(taskId)
    // Se decide OTRA VEZ al disparar: si entre medias pasó la medianoche, ya no
    // es "del mismo día"; si alguien la ejecutó, ya no hace falta.
    const { recoverSlots, missedSlots } = this._decide(task, entry.slots)
    if (missedSlots.length) await this._recordMissed(task, missedSlots)
    if (!recoverSlots.length) return
    if (this.activeRuns.has(taskId)) return // el run en curso ya la cubre
    try {
      await this.runNow(taskId, { trigger: 'recovery', recoveredSlots: recoverSlots })
    } catch {}
  }

  async _recordMissed(task, slots) {
    if (!task) return
    const sorted = slots.slice().sort((a, b) => a - b)
    const finishedAt = new Date(this._now()).toISOString()
    const error = describeMissed(sorted)
    const run = {
      runId: crypto.randomUUID(),
      taskId: task.id,
      taskName: task.name,
      cli: task.cli,
      cwd: task.cwd || '',
      sessionId: null,
      // startedAt = la hora en que debió correr: en el historial sale en su sitio.
      startedAt: new Date(sorted[0]).toISOString(),
      finishedAt,
      durationMs: 0,
      status: 'missed',
      output: '',
      error,
      missedSlots: sorted.slice(-MAX_RECORDED_SLOTS).map((ms) => new Date(ms).toISOString()),
      missedCount: sorted.length,
      securityMode: task.securityMode || 'safe',
      skills: Array.isArray(task.skills) ? task.skills : []
    }
    try { await this.persistence.appendRun(run) } catch {}
    // lastRunAt NO se toca: no hubo ejecución, y la regla de recuperar lo de
    // hoy compara contra él (una ráfaga mixta perdería la recuperación).
    try { await this.persistence.updateTask(task.id, { lastStatus: 'missed' }) } catch {}
    this.broadcast('tasks:run-finished', {
      taskId: task.id,
      runId: run.runId,
      status: 'missed',
      durationMs: 0,
      output: '',
      error
    })
    await this._notifySinks(task, run)
  }

  // Llamar desde powerMonitor 'resume' / 'unlock-screen'.
  // Los temporizadores de Node en macOS no cuentan el tiempo dormido: el latido
  // que node-cron armó antes del reposo llega tarde por TODO lo dormido, aunque
  // el Mac esté despierto a la hora (deducido de los datos reales: la tarea de
  // las 08:00 del 05-12-2026 no corrió con el Mac despierto desde la víspera,
  // tras ~8 h de reposo acumulado desde que se armó). Por eso aquí se barre con
  // el reloj de pared lo que pasó dormido y se re-arman los jobs.
  onSystemResume() {
    this._lastResumeAt = this._now()
    this._sweepMissedAndRearm()
    for (const taskId of this._recoveries.keys()) this._armRecovery(taskId, this.resumeDelayMs)
    return { ok: true, pendingRecoveries: this._recoveries.size }
  }

  _sweepMissedAndRearm() {
    const now = this._now()
    const startToday = startOfLocalDay(now)
    for (const [taskId, job] of this.jobs) {
      const matcher = job && job.timeMatcher
      const nextMatch = matcher && typeof matcher.getNextMatch === 'function'
        ? (d) => matcher.getNextMatch(d)
        : null
      const cursor = this._cursors.get(taskId)
      if (nextMatch && Number.isFinite(cursor) && cursor < now) {
        // Dos ventanas: un cron muy frecuente tras días dormido no debe agotar
        // el tope con slots viejos y quedarse sin ver los de hoy (los que se recuperan).
        const slots = cursor < startToday - 1
          ? [...listSlotsBetween(cursor, startToday - 1, nextMatch), ...listSlotsBetween(startToday - 1, now, nextMatch)]
          : listSlotsBetween(cursor, now, nextMatch)
        for (const ms of slots) this._onMissedSlot(taskId, ms)
        // Lo que el tope no enumeró queda contado igualmente.
        this._markSlot(taskId, now)
      }
      this._rearmJob(job)
    }
  }

  // stop()+start() hace que node-cron recalcule el próximo latido desde ahora.
  // Lo perdido entre medias ya lo ha contado el barrido.
  _rearmJob(job) {
    if (!job || typeof job.start !== 'function') return
    const start = () => { try { job.start() } catch {} }
    try {
      const r = job.stop()
      if (r && typeof r.then === 'function') r.then(start, start)
      else start()
    } catch {}
  }

  // ── Reintentos de red ────────────────────────────────────────────────

  _scheduleRetry(taskId, { attempt, failedAt, delay }) {
    const prev = this._retries.get(taskId)
    if (prev) this._clearTimer(prev.timer)
    const entry = { attempt, failedAt, timer: null }
    entry.timer = this._setTimer(() => { this._fireRetry(taskId, entry).catch(() => {}) }, delay)
    this._retries.set(taskId, entry)
    return new Date(this._now() + delay).toISOString()
  }

  async _fireRetry(taskId, entry) {
    if (this._retries.get(taskId) !== entry) return
    this._retries.delete(taskId)
    const task = await this._getTaskSafe(taskId)
    if (!task || !task.enabled || !this.jobs.has(taskId)) return
    if (this.activeRuns.has(taskId)) return
    // Si otro run (cron, manual, recuperación) ocurrió después del fallo, sobra.
    const last = Date.parse(task.lastRunAt)
    if (Number.isFinite(last) && last > entry.failedAt) return
    try {
      await this.runNow(taskId, { trigger: 'retry', attempt: entry.attempt })
    } catch {}
  }

  _cancelPending(taskId) {
    const rec = this._recoveries.get(taskId)
    if (rec) { this._clearTimer(rec.timer); this._recoveries.delete(taskId) }
    const ret = this._retries.get(taskId)
    if (ret) { this._clearTimer(ret.timer); this._retries.delete(taskId) }
    const buf = this._missedBuffer.get(taskId)
    if (buf) { this._clearTimer(buf.timer); this._missedBuffer.delete(taskId) }
    this._cursors.delete(taskId)
  }

  async _updateNextRun(task) {
    if (!cronParser) return
    try {
      const it = cronParser.parseExpression(task.cron)
      const nextRunAt = it.next().toDate().toISOString()
      await this.persistence.updateTask(task.id, { nextRunAt })
    } catch {}
  }

  validateCron(expr) {
    if (typeof expr !== 'string' || !expr.trim()) {
      return { ok: false, error: 'Expresión vacía' }
    }
    if (!cron.validate(expr)) {
      return { ok: false, error: 'Expresión cron inválida' }
    }
    const nextRunsPreview = []
    if (cronParser) {
      try {
        const it = cronParser.parseExpression(expr)
        for (let i = 0; i < 3; i++) nextRunsPreview.push(it.next().toDate().toISOString())
      } catch (err) {
        return { ok: false, error: err.message || 'Error al parsear' }
      }
    }
    return { ok: true, nextRunsPreview }
  }

  // opts.trigger: 'manual' (por defecto: IPC, Telegram) | 'cron' | 'recovery' | 'retry'.
  async runNow(taskId, opts = {}) {
    const trigger = (opts && opts.trigger) || 'manual'
    const attempt = (opts && Number.isFinite(opts.attempt) && opts.attempt > 0) ? opts.attempt : 0
    const task = await this.persistence.getTask(taskId)
    if (!task) throw new Error(`Tarea no encontrada: ${taskId}`)
    if (this.activeRuns.has(taskId)) {
      throw new Error('Ya hay una ejecución en curso para esta tarea')
    }

    const runId = crypto.randomUUID()
    const startedAt = new Date(this._now()).toISOString()
    const preflight = this.preflight ? this.preflight(task) : null
    if (preflight && !preflight.ok) {
      const finishedAt = new Date(this._now()).toISOString()
      const error = formatPreflightFailure(preflight)
      const run = {
        runId,
        taskId,
        taskName: task.name,
        cli: task.cli,
        cwd: task.cwd || '',
        sessionId: null,
        startedAt,
        finishedAt,
        durationMs: 0,
        status: 'blocked_config',
        output: '',
        error,
        securityMode: preflight.securityMode || 'safe',
        skills: preflight.skills || []
      }
      try { await this.persistence.appendRun(run) } catch {}
      try {
        await this.persistence.updateTask(taskId, {
          lastRunAt: finishedAt,
          lastStatus: 'blocked_config',
          lastDurationMs: 0
        })
      } catch {}
      this.broadcast('tasks:run-finished', {
        taskId,
        runId,
        status: 'blocked_config',
        durationMs: 0,
        output: '',
        error,
        warnings: preflight.warnings || []
      })
      return { ok: false, runId, status: 'blocked_config', error }
    }

    const abort = new AbortController()
    this.activeRuns.set(taskId, abort)
    this.broadcast('tasks:run-started', { taskId, runId, startedAt })

    let output = ''
    let error = null
    let status = 'ok'
    let runSessionId = null
    const t0 = this._now()

    try {
      const result = await this.executor(task, {
        signal: abort.signal,
        onProgress: (partial) => {
          output = partial
          this.broadcast('tasks:run-progress', {
            taskId,
            runId,
            partialText: typeof partial === 'string' ? partial.slice(-2000) : ''
          })
        }
      })
      if (result && typeof result.output === 'string') output = result.output
      if (result && typeof result.sessionId === 'string' && result.sessionId) {
        runSessionId = result.sessionId
      }
      if (task.resume && runSessionId && runSessionId !== task.sessionId) {
        try { await this.persistence.updateTask(taskId, { sessionId: runSessionId }) } catch {}
      }
    } catch (e) {
      if (e && (e.name === 'AbortError' || /cancel/i.test(e.message || ''))) {
        status = 'cancelled'
      } else {
        status = 'error'
        error = (e && e.message) ? e.message : String(e)
      }
    } finally {
      this.activeRuns.delete(taskId)
    }

    const finishedAtMs = this._now()
    const finishedAt = new Date(finishedAtMs).toISOString()
    const durationMs = finishedAtMs - t0
    const truncatedOutput = typeof output === 'string' ? output.slice(0, 8192) : ''

    // Error de red en un run del propio scheduler → reintento a los 2, 5 y 10 min.
    let retryAt = null
    if (status === 'error' && RETRY_TRIGGERS.has(trigger) && this.jobs.has(taskId) && isNetworkError(error)) {
      const delay = this.retryDelaysMs[attempt]
      if (Number.isFinite(delay) && delay >= 0) {
        retryAt = this._scheduleRetry(taskId, { attempt: attempt + 1, failedAt: finishedAtMs, delay })
      }
    }

    const run = {
      runId,
      taskId,
      taskName: task.name,
      cli: task.cli,
      cwd: task.cwd || '',
      sessionId: runSessionId,
      startedAt,
      finishedAt,
      durationMs,
      status,
      output: truncatedOutput,
      error,
      securityMode: task.securityMode || 'safe',
      skills: Array.isArray(task.skills) ? task.skills : []
    }
    if (trigger !== 'manual') run.trigger = trigger
    if (attempt > 0) run.attempt = attempt
    if (opts && Array.isArray(opts.recoveredSlots) && opts.recoveredSlots.length) {
      run.recoveredSlots = opts.recoveredSlots.slice(-MAX_RECORDED_SLOTS).map((ms) => new Date(ms).toISOString())
    }
    if (retryAt) run.retryAt = retryAt

    try { await this.persistence.appendRun(run) } catch {}
    try {
      await this.persistence.updateTask(taskId, {
        lastRunAt: finishedAt,
        lastStatus: status,
        lastDurationMs: durationMs
      })
    } catch {}

    this.broadcast('tasks:run-finished', {
      taskId,
      runId,
      status,
      durationMs,
      output: truncatedOutput,
      error,
      ...(retryAt ? { retryAt } : {})
    })

    // Un fallo de red con reintento en marcha no se avisa: avisa el resultado
    // final (OK del reintento o el error definitivo), no cada intento.
    if (!retryAt) await this._notifySinks(task, run)

    // Recalcular nextRunAt tras el run (cron sigue activo)
    if (task.enabled) this._updateNextRun(task).catch(() => {})

    return { ok: true, runId, status }
  }

  async _notifySinks(task, run) {
    if (task.sinks && task.sinks.notifyMacOS && this.sinks.notifyMacOS) {
      try { this.sinks.notifyMacOS({ task, run }) } catch {}
    }
    if (task.sinks && task.sinks.telegram && this.sinks.telegram) {
      try { await this.sinks.telegram({ task, run }) } catch {}
    }
    if (this.sinks.inbox) {
      try { this.sinks.inbox({ task, run }) } catch {}
    }
  }

  cancel(taskId) {
    const ac = this.activeRuns.get(taskId)
    if (ac) {
      try { ac.abort() } catch {}
      return { ok: true }
    }
    return { ok: false, reason: 'no-active-run' }
  }

  async upsertTask(taskData) {
    const task = await this.persistence.upsertTask(taskData)
    if (this.jobs.has(task.id)) {
      this._stopJob(this.jobs.get(task.id))
      this.jobs.delete(task.id)
    }
    if (task.enabled) this._schedule(task)
    else this._cancelPending(task.id)
    this.broadcast('tasks:list-changed')
    return task
  }

  async deleteTask(id) {
    if (this.jobs.has(id)) {
      this._stopJob(this.jobs.get(id))
      this.jobs.delete(id)
    }
    this._cancelPending(id)
    this.cancel(id)
    await this.persistence.deleteTask(id)
    this.broadcast('tasks:list-changed')
    return { ok: true }
  }

  async toggle(id, enabled) {
    const task = await this.persistence.updateTask(id, { enabled: !!enabled })
    if (this.jobs.has(id)) {
      this._stopJob(this.jobs.get(id))
      this.jobs.delete(id)
    }
    if (task.enabled) this._schedule(task)
    else this._cancelPending(id)
    this.broadcast('tasks:list-changed')
    return task
  }

  destroy() {
    for (const [, job] of this.jobs) {
      this._stopJob(job)
    }
    this.jobs.clear()
    for (const id of new Set([...this._recoveries.keys(), ...this._retries.keys(), ...this._missedBuffer.keys()])) {
      this._cancelPending(id)
    }
    this._cursors.clear()
    for (const [, ac] of this.activeRuns) {
      try { ac.abort() } catch {}
    }
    this.activeRuns.clear()
  }
}

module.exports = TaskScheduler
module.exports.TaskScheduler = TaskScheduler
module.exports.MISSED_TOLERANCE_MS = MISSED_TOLERANCE_MS
