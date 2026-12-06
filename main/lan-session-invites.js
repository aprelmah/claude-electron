'use strict'

const crypto = require('crypto')
const path = require('path')

const DEFAULT_TTL_MS = 10 * 60 * 1000
const MAX_TTL_MS = 30 * 60 * 1000
const DEFAULT_MAX_USES = 3

// QR espejo: 1 uso / 90 s — quien fotografíe el QR a tu espalda tiene una
// ventana mínima y, si tú ya lo usaste, está quemado. La continuidad la da un
// RENEWAL que solo emite el servidor tras conectar (viaja por el propio WS,
// jamás por un canal externo) y que NO se encadena: su TTL es el techo
// absoluto de acceso de esa sesión espejo.
const MIRROR_QR_TTL_MS = 90 * 1000
const MIRROR_QR_MAX_USES = 1
const MIRROR_RENEWAL_TTL_MS = 4 * 60 * 60 * 1000
const MIRROR_RENEWAL_MAX_USES = 60

function trim(value, max = 300) {
  const text = String(value == null ? '' : value).trim()
  return text.length > max ? text.slice(0, max) : text
}

function normalizeCli(value) {
  const cli = trim(value, 20).toLowerCase()
  return cli === 'codex' ? 'codex' : (cli === 'claude' ? 'claude' : '')
}

function normalizeSessionId(value) {
  const sessionId = trim(value, 220)
  return /^[a-zA-Z0-9._:-]+$/.test(sessionId) ? sessionId : ''
}

function normalizeCwd(value) {
  const cwd = trim(value, 4000)
  if (!cwd || cwd.includes('\u0000') || !path.isAbsolute(cwd)) return ''
  return path.resolve(cwd)
}

function isSafeInviteToken(value) {
  return /^[A-Za-z0-9_-]{40,120}$/.test(String(value || ''))
}

// Espejo: la invitación no resume nada — engancha al PTY VIVO del terminal via
// un id efímero que main.js registra al crearla. Sin cwd ni sessionId.
function normalizeMode(value) {
  return trim(value, 20).toLowerCase() === 'mirror' ? 'mirror' : 'session'
}

function isSafeMirrorId(value) {
  return /^[A-Za-z0-9_-]{10,80}$/.test(String(value || ''))
}

function normalizeTtl(value, fallback = DEFAULT_TTL_MS, maxMs = MAX_TTL_MS) {
  const ttl = Number(value)
  if (!Number.isFinite(ttl)) return fallback
  return Math.max(30 * 1000, Math.min(Math.floor(ttl), maxMs))
}

function normalizeMaxUses(value, maxCap = 10) {
  const uses = Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(uses)) return DEFAULT_MAX_USES
  return Math.max(1, Math.min(uses, maxCap))
}

function createLanSessionInvites(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const randomBytes = typeof options.randomBytes === 'function'
    ? options.randomBytes
    : (size) => crypto.randomBytes(size)
  const entries = new Map()

  // Una caducada solo se borraba si alguien la volvía a consultar: el QR del
  // espejo emite una cada 75 s y las que nadie escaneó se quedaban para siempre.
  function purgeExpired(currentTime) {
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= currentTime || entry.uses >= entry.maxUses) entries.delete(key)
    }
  }

  function create({ cwd, sessionId, cli, label, ttlMs, maxUses, mode, mirrorId, renewal } = {}) {
    const normalizedMode = normalizeMode(mode)
    const normalizedCwd = normalizeCwd(cwd)
    const normalizedSessionId = normalizeSessionId(sessionId)
    const normalizedCli = normalizeCli(cli)
    const normalizedMirrorId = trim(mirrorId, 80)
    if (normalizedMode === 'mirror') {
      if (!isSafeMirrorId(normalizedMirrorId)) throw new Error('El identificador del espejo no es válido.')
    } else {
      if (!normalizedCwd) throw new Error('La carpeta de la sesión no es válida.')
      if (!normalizedSessionId) throw new Error('El ID de sesión no es válido.')
      if (!normalizedCli) throw new Error('El CLI de la sesión no es válido.')
    }
    // Solo el servidor crea renewals (nunca la superficie pública), y solo en
    // espejo: es lo único que puede rebasar el techo de 30 min.
    const isRenewal = normalizedMode === 'mirror' && renewal === true

    purgeExpired(Number(now()) || Date.now())

    let token = ''
    do {
      token = Buffer.from(randomBytes(32)).toString('base64url')
    } while (!token || entries.has(token))

    const createdAt = Number(now()) || Date.now()
    const expiresAt = createdAt + normalizeTtl(ttlMs, DEFAULT_TTL_MS, isRenewal ? MIRROR_RENEWAL_TTL_MS : MAX_TTL_MS)
    const entry = {
      mode: normalizedMode,
      mirrorId: normalizedMode === 'mirror' ? normalizedMirrorId : '',
      cwd: normalizedCwd,
      sessionId: normalizedSessionId,
      cli: normalizedCli,
      label: trim(label, 180) || 'Sesión compartida',
      createdAt,
      expiresAt,
      uses: 0,
      maxUses: normalizeMaxUses(maxUses, isRenewal ? MIRROR_RENEWAL_MAX_USES : 10),
      renewal: isRenewal
    }
    entries.set(token, entry)
    return { token, expiresAt, maxUses: entry.maxUses }
  }

  function claim(token) {
    const key = trim(token, 200)
    if (!isSafeInviteToken(key)) return null
    const entry = entries.get(key)
    const currentTime = Number(now()) || Date.now()
    if (!entry) return null
    if (entry.expiresAt <= currentTime || entry.uses >= entry.maxUses) {
      entries.delete(key)
      return null
    }
    entry.uses += 1
    if (entry.uses >= entry.maxUses) entries.delete(key)
    return {
      mode: entry.mode || 'session',
      mirrorId: entry.mirrorId || '',
      cwd: entry.cwd,
      sessionId: entry.sessionId,
      cli: entry.cli,
      label: entry.label,
      expiresAt: entry.expiresAt,
      renewal: entry.renewal === true,
      usesRemaining: Math.max(0, entry.maxUses - entry.uses)
    }
  }

  function has(token) {
    const key = trim(token, 200)
    if (!isSafeInviteToken(key)) return false
    const entry = entries.get(key)
    const currentTime = Number(now()) || Date.now()
    if (!entry) return false
    if (entry.expiresAt <= currentTime || entry.uses >= entry.maxUses) {
      entries.delete(key)
      return false
    }
    return true
  }

  function revoke(token) {
    return entries.delete(trim(token, 200))
  }

  function clear() {
    entries.clear()
  }

  return {
    create,
    claim,
    has,
    revoke,
    clear,
    size: () => entries.size
  }
}

module.exports = {
  createLanSessionInvites,
  DEFAULT_TTL_MS,
  MAX_TTL_MS,
  DEFAULT_MAX_USES,
  MIRROR_QR_TTL_MS,
  MIRROR_QR_MAX_USES,
  MIRROR_RENEWAL_TTL_MS,
  MIRROR_RENEWAL_MAX_USES,
  __test__: {
    normalizeCwd,
    normalizeSessionId,
    normalizeCli
  }
}
