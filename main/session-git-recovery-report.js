// main/session-git-recovery-report.js
// Aviso de la recuperación al arrancar. recoverOrphanedWorkspaces integra los
// worktrees huérfanos (commit → merge → push); si alguno no se puede mergear,
// su rama queda viva con el trabajo — y sin aviso nadie se entera, porque el
// finalize normal sí avisa (notifySessionGitIssue) pero el del arranque no.
// UN aviso agregado en vez de uno por sesión: tras un crash pueden caer varias
// a la vez y una ráfaga de diálogos al abrir la app es peor que ninguno.
// Pura (home inyectable) para que la suite, que corre sin Electron, la cubra.
const os = require('node:os')
const path = require('node:path')

const TITLE = 'POWER-AGENT · git por sesión'
const MAX_LISTED = 5
const MAX_DETAIL = 120

// Mismos outcomes que disparan notifySessionGitIssue en el finalize normal:
// en los tres la rama (o el worktree) conserva trabajo sin integrar.
const REASONS = {
  conflict: () => 'conflicto al mergear',
  'dirty-target': () => 'el proyecto tenía cambios sin commitear',
  error: (detail) => {
    const flat = String(detail || '').replace(/\s+/g, ' ').trim()
    if (!flat) return 'error desconocido'
    return `error: ${flat.length > MAX_DETAIL ? flat.slice(0, MAX_DETAIL - 1) + '…' : flat}`
  }
}

function shortRepo(realCwd, home) {
  const repo = String(realCwd || '').trim()
  if (!repo) return 'repo desconocido'
  if (home && (repo === home || repo.startsWith(home + path.sep))) return '~' + repo.slice(home.length)
  return repo
}

// results: lo que devuelve recoverOrphanedWorkspaces —
// [{ claudeSessionId, realCwd, branch, outcome, detail }].
// Devuelve null si no hay nada que avisar, o { title, body, problems }.
function summarizeRecovery(results, { home = os.homedir() } = {}) {
  const list = Array.isArray(results) ? results : []
  const problems = []
  for (const r of list) {
    const reason = REASONS[r?.outcome]
    if (!reason) continue
    problems.push({
      claudeSessionId: String(r.claudeSessionId || ''),
      repo: String(r.realCwd || ''),
      branch: String(r.branch || ''),
      outcome: r.outcome,
      reason: reason(r.detail)
    })
  }
  if (!problems.length) return null

  const n = problems.length
  const head = n === 1
    ? '1 sesión recuperada al arrancar no se pudo integrar:'
    : `${n} sesiones recuperadas al arrancar no se pudieron integrar:`
  const lines = problems.slice(0, MAX_LISTED).map((p) =>
    `• ${shortRepo(p.repo, home)} · ${p.branch || 'rama desconocida'} · ${p.reason}`
  )
  if (n > MAX_LISTED) lines.push(`• y ${n - MAX_LISTED} más`)
  const tail = n === 1
    ? 'Sus cambios siguen en esa rama (o en su worktree): revísala y mérgeala a mano.'
    : 'Sus cambios siguen en esas ramas (o en su worktree): revísalas y mérgealas a mano.'
  return { title: TITLE, body: [head, ...lines, tail].join('\n'), problems }
}

module.exports = { summarizeRecovery }
