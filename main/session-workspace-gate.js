'use strict'

// Aislamiento git de una ventana: UN worktree por sesión aunque lleguen dos
// peticiones a la vez. prepareSessionWorkspace tarda segundos (commit del
// conocimiento + `git worktree add`) y un doble clic en el picker lanzaba dos:
// el PTY arrancaba en el primero, `session.gitWorkspace` se quedaba con el
// segundo, y al cerrar se finalizaba el vacío — el trabajo del agente quedaba
// en un worktree huérfano, sin merge y sin sus transcripts en casa.
//
// ensureWorkspaceOnce(session, realCwd, { prepare, finalize, warn }):
//   - mismo proyecto con un prepare en vuelo → espera ESE prepare;
//   - otro proyecto en vuelo → espera a que acabe y luego decide;
//   - worktree ya listo para ese proyecto → nada (restart / hot-switch);
//   - worktree de otro proyecto → finalize y prepara el nuevo.

async function ensureWorkspaceOnce(session, realCwd, { prepare, finalize, warn = () => {} } = {}) {
  if (!session || !realCwd) return
  const pending = session.workspacePending
  if (pending) {
    if (pending.realCwd === realCwd) return pending.promise
    try { await pending.promise } catch {}
    return ensureWorkspaceOnce(session, realCwd, { prepare, finalize, warn })
  }
  if (session.gitWorkspace) {
    if (session.gitWorkspace.realCwd === realCwd) return
    finalize(session)
  }
  const entry = { realCwd, promise: null }
  entry.promise = (async () => {
    try {
      session.gitWorkspace = await prepare({ realCwd })
    } catch (err) {
      warn(err)
      session.gitWorkspace = null
    }
  })()
  session.workspacePending = entry
  try {
    await entry.promise
  } finally {
    if (session.workspacePending === entry) session.workspacePending = null
  }
}

module.exports = { ensureWorkspaceOnce }
