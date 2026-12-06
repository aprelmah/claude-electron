'use strict'

// Qué fichero borra "Borrar sesión" del historial.
//
// El listado incluye sesiones nacidas en worktrees, cuyo .jsonl vive en el
// proyecto del WORKTREE; delete-session lo buscaba a partir del cwd real,
// devolvía false y la fila desaparecía igual — para volver a salir la próxima
// vez. Ahora se borra la ruta que dio el listado, pero solo si es exactamente
// <sessionId>.jsonl dentro de ~/.claude/projects (jamás otra cosa).

const path = require('path')

function resolveSessionFileToDelete({ sessionId, filePath, cwdDir, claudeRoot } = {}) {
  const sid = String(sessionId || '')
  if (!sid || !claudeRoot) return { ok: false, error: 'Sesión no válida.' }
  const root = path.resolve(claudeRoot)
  const candidate = filePath
    ? path.resolve(String(filePath))
    : (cwdDir ? path.resolve(cwdDir, `${sid}.jsonl`) : '')
  if (!candidate) return { ok: false, error: 'No encontré la carpeta de la sesión.' }
  if (path.basename(candidate) !== `${sid}.jsonl`) return { ok: false, error: 'La ruta no corresponde a esa sesión.' }
  if (!candidate.startsWith(root + path.sep)) return { ok: false, error: 'Ruta fuera de ~/.claude/projects.' }
  return { ok: true, file: candidate }
}

module.exports = { resolveSessionFileToDelete }
