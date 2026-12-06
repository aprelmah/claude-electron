const path = require('path')
const os = require('os')

const HOME = os.homedir()
const DENY_ROOTS = [
  path.join(HOME, '.ssh'),
  path.join(HOME, 'Library', 'Keychains'),
  path.join(HOME, 'Library', 'Application Support', 'com.apple.idleassetsd'),
  path.join(HOME, 'Library', 'Cookies')
]

function resolveSafe(p) {
  if (typeof p !== 'string' || !p) return null
  try {
    return path.resolve(p)
  } catch {
    return null
  }
}

function isUnder(child, parent) {
  if (!child || !parent) return false
  const c = path.resolve(child)
  const r = path.resolve(parent)
  return c === r || c.startsWith(r + path.sep)
}

function isPathSafe(p, allowedRoots) {
  const resolved = resolveSafe(p)
  if (!resolved) return false
  for (const denied of DENY_ROOTS) {
    if (isUnder(resolved, denied)) return false
  }
  if (!Array.isArray(allowedRoots) || allowedRoots.length === 0) return false
  return allowedRoots.some((root) => {
    const r = resolveSafe(root)
    return r ? isUnder(resolved, r) : false
  })
}

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

function isValidSessionId(id) {
  return typeof id === 'string' && UUID_RE.test(id)
}

// Ficheros cuya escritura equivale a ejecutar código cuando arranque un agente:
// settings de claude (hooks, permisos) y sus hooks —en el home o en cualquier
// proyecto— y la config de codex (comando notify). Se comparan en minúsculas:
// APFS no distingue mayúsculas y ".Claude/Settings.json" es el mismo fichero.
function isAgentExecConfigPath(p) {
  const resolved = resolveSafe(p)
  if (!resolved) return false
  const parts = resolved.toLowerCase().split(path.sep)
  for (let i = 0; i < parts.length - 1; i++) {
    if (parts[i] === '.claude') {
      const next = parts[i + 1]
      if (next === 'hooks') return true
      if (i + 2 === parts.length && /^settings(\..*)?\.json$/.test(next)) return true
    }
    if (parts[i] === '.codex' && i + 2 === parts.length && parts[i + 1] === 'config.toml') return true
  }
  return false
}

module.exports = { isPathSafe, isValidSessionId, isAgentExecConfigPath, DENY_ROOTS }
