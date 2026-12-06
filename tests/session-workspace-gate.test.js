'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { ensureWorkspaceOnce } = require('../main/session-workspace-gate')

function fakeGit() {
  const calls = { prepare: [], finalize: [] }
  let n = 0
  const gates = []
  return {
    calls,
    prepare: ({ realCwd }) => {
      calls.prepare.push(realCwd)
      const ws = { realCwd, worktreePath: `/wt/${++n}` }
      return new Promise((resolve) => gates.push(() => resolve(ws)))
    },
    finalize: (session) => { calls.finalize.push(session.gitWorkspace?.worktreePath); session.gitWorkspace = null },
    release: () => { while (gates.length) gates.shift()() }
  }
}

test('doble clic en el mismo proyecto: UN solo worktree', async () => {
  const git = fakeGit()
  const session = {}
  const a = ensureWorkspaceOnce(session, '/p', git)
  const b = ensureWorkspaceOnce(session, '/p', git)
  git.release()
  await Promise.all([a, b])
  assert.deepStrictEqual(git.calls.prepare, ['/p'])
  assert.strictEqual(session.gitWorkspace.worktreePath, '/wt/1')
  assert.deepStrictEqual(git.calls.finalize, [])
  assert.strictEqual(session.workspacePending, null)
})

test('ya preparado para el mismo proyecto: no se rehace (restart)', async () => {
  const git = fakeGit()
  const session = { gitWorkspace: { realCwd: '/p', worktreePath: '/wt/0' } }
  await ensureWorkspaceOnce(session, '/p', git)
  assert.deepStrictEqual(git.calls.prepare, [])
  assert.strictEqual(session.gitWorkspace.worktreePath, '/wt/0')
})

test('cambio de proyecto: finaliza el anterior y prepara el nuevo', async () => {
  const git = fakeGit()
  const session = { gitWorkspace: { realCwd: '/a', worktreePath: '/wt/0' } }
  const p = ensureWorkspaceOnce(session, '/b', git)
  git.release()
  await p
  assert.deepStrictEqual(git.calls.finalize, ['/wt/0'])
  assert.deepStrictEqual(git.calls.prepare, ['/b'])
  assert.strictEqual(session.gitWorkspace.realCwd, '/b')
})

test('otro proyecto mientras el primero está en vuelo: espera, finaliza y prepara', async () => {
  const git = fakeGit()
  const session = {}
  const a = ensureWorkspaceOnce(session, '/a', git)
  const b = ensureWorkspaceOnce(session, '/b', git)
  git.release()
  await a
  await new Promise((r) => setImmediate(r))
  git.release()
  await b
  assert.deepStrictEqual(git.calls.prepare, ['/a', '/b'])
  assert.deepStrictEqual(git.calls.finalize, ['/wt/1'])
  assert.strictEqual(session.gitWorkspace.realCwd, '/b')
})

test('si prepare falla, la sesión queda sin aislar y avisa', async () => {
  const warned = []
  const session = {}
  await ensureWorkspaceOnce(session, '/p', {
    prepare: async () => { throw new Error('git roto') },
    finalize: () => {},
    warn: (e) => warned.push(e.message)
  })
  assert.strictEqual(session.gitWorkspace, null)
  assert.deepStrictEqual(warned, ['git roto'])
  assert.strictEqual(session.workspacePending, null)
})
