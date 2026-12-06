'use strict'

// Política de ejecuciones perdidas (Mac en reposo o proceso bloqueado a la hora
// de un cron). PURA: sin reloj ni temporizadores; el scheduler le pasa los slots
// que node-cron no pudo disparar y ella decide.
// Decisión de producto de Luismi (2026-12-06): lo perdido HOY (calendario
// local) se recupera UNA vez al despertar; lo de días anteriores no se ejecuta
// tarde — se registra como perdido y se avisa.

// Tope de slots que se enumeran por ventana: un cron cada minuto tras dos días
// dormido son ~2.900 slots, y para decidir basta con saber cuáles hay hoy.
const MAX_SWEEP_SLOTS = 500

function toMs(v) {
  if (v instanceof Date) return v.getTime()
  if (typeof v === 'number') return v
  if (typeof v === 'string' && v) return Date.parse(v)
  return NaN
}

function isSameLocalDay(a, b) {
  const da = new Date(toMs(a))
  const db = new Date(toMs(b))
  return da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
}

function startOfLocalDay(v) {
  const d = new Date(toMs(v))
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

// → { recoverSlots, missedSlots } en ms, ordenados y sin duplicados.
// Un slot anterior o igual al último run ya está cubierto (alguien la ejecutó
// después, a mano o por otra vía); uno futuro no está perdido.
function classifyMissed({ slots, now, lastRunAt, enabled } = {}) {
  const out = { recoverSlots: [], missedSlots: [] }
  if (!enabled) return out
  const nowMs = toMs(now)
  if (!Number.isFinite(nowMs)) return out
  const lastMs = toMs(lastRunAt)
  const floor = Number.isFinite(lastMs) ? lastMs : -Infinity
  const uniq = [...new Set((Array.isArray(slots) ? slots : []).map(toMs))]
    .filter((ms) => Number.isFinite(ms) && ms <= nowMs && ms > floor)
    .sort((a, b) => a - b)
  for (const ms of uniq) {
    if (isSameLocalDay(ms, nowMs)) out.recoverSlots.push(ms)
    else out.missedSlots.push(ms)
  }
  return out
}

// Slots del cron en (fromMs, untilMs]. `nextMatch(date)` devuelve el siguiente
// disparo ESTRICTAMENTE posterior (contrato del TimeMatcher de node-cron 4).
function listSlotsBetween(fromMs, untilMs, nextMatch, max = MAX_SWEEP_SLOTS) {
  const out = []
  if (typeof nextMatch !== 'function') return out
  if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs) || untilMs <= fromMs) return out
  let cur = fromMs
  while (out.length < max) {
    let next
    try { next = toMs(nextMatch(new Date(cur))) } catch { break }
    // Un matcher que no avanza colgaría el bucle: se corta.
    if (!Number.isFinite(next) || next <= cur || next > untilMs) break
    out.push(next)
    cur = next
  }
  return out
}

function formatSlot(ms) {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// Texto del aviso. Va en run.error porque es lo que pintan los sinks y la UI.
function describeMissed(slots) {
  const list = (Array.isArray(slots) ? slots : []).map(toMs).filter(Number.isFinite).sort((a, b) => a - b)
  if (!list.length) return 'No se ejecutó a su hora.'
  const extra = list.length > 1 ? ` y ${list.length - 1} más` : ''
  return `No se ejecutó a su hora (${formatSlot(list[0])}${extra}): el Mac estaba en reposo o la app bloqueada. ` +
    'Solo se recupera al despertar lo del mismo día.'
}

module.exports = {
  MAX_SWEEP_SLOTS,
  toMs,
  isSameLocalDay,
  startOfLocalDay,
  classifyMissed,
  listSlotsBetween,
  describeMissed
}
