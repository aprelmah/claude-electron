// tests/session-git-recovery-report.test.js
// Aviso agregado de la recuperación al arrancar: recoverOrphanedWorkspaces
// integra los worktrees huérfanos y, si alguno no se puede mergear, la rama
// queda viva. Sin aviso, nadie se entera de que hay trabajo esperando.
const { test } = require('node:test')
const assert = require('node:assert')
const { summarizeRecovery } = require('../main/session-git-recovery-report')

const HOME = '/Users/x'

test('sin resultados o todo limpio → null (no se molesta al usuario)', () => {
  assert.equal(summarizeRecovery(), null)
  assert.equal(summarizeRecovery(null), null)
  assert.equal(summarizeRecovery([]), null)
  assert.equal(summarizeRecovery([
    { claudeSessionId: 'a', realCwd: '/r', branch: 'poweragent/session-a', outcome: 'clean' },
    { claudeSessionId: 'b', realCwd: '/r', branch: 'poweragent/session-b', outcome: 'merged' },
    { claudeSessionId: 'c', realCwd: '/r', branch: 'poweragent/session-c', outcome: 'merged-pushed' },
    { claudeSessionId: 'd', realCwd: '/r', branch: 'poweragent/session-d', outcome: 'gone' }
  ], { home: HOME }), null)
})

test('conflicto, repo sucio y error → UN aviso con repo · rama · motivo de cada uno', () => {
  const r = summarizeRecovery([
    { claudeSessionId: 'ok', realCwd: '/Users/x/limpio', branch: 'poweragent/session-ok', outcome: 'merged' },
    { claudeSessionId: 's1', realCwd: '/Users/x/proyA', branch: 'poweragent/session-1', outcome: 'conflict', detail: 'CONFLICT (content)' },
    { claudeSessionId: 's2', realCwd: '/Users/x/proyB', branch: 'poweragent/session-2', outcome: 'dirty-target' },
    { claudeSessionId: 's3', realCwd: '/opt/proyC', branch: 'poweragent/session-3', outcome: 'error', detail: 'fatal: algo\n  salió mal' }
  ], { home: HOME })
  assert.ok(r)
  assert.equal(r.title, 'POWER-AGENT · git por sesión')
  assert.equal(r.problems.length, 3)
  assert.match(r.body, /^3 sesiones recuperadas al arrancar no se pudieron integrar/)
  assert.match(r.body, /~\/proyA · poweragent\/session-1 · conflicto al mergear/)
  assert.match(r.body, /~\/proyB · poweragent\/session-2 · el proyecto tenía cambios sin commitear/)
  assert.match(r.body, /\/opt\/proyC · poweragent\/session-3 · error: fatal: algo salió mal/, 'el detalle multilínea se aplana')
  assert.match(r.body, /mérgealas a mano/)
  assert.doesNotMatch(r.body, /limpio/, 'lo integrado no se menciona')
  assert.deepEqual(r.problems[0], {
    claudeSessionId: 's1',
    repo: '/Users/x/proyA',
    branch: 'poweragent/session-1',
    outcome: 'conflict',
    reason: 'conflicto al mergear'
  })
})

test('una sola sesión → singular', () => {
  const r = summarizeRecovery([
    { claudeSessionId: 's', realCwd: '/Users/x/p', branch: 'poweragent/session-s', outcome: 'conflict' }
  ], { home: HOME })
  assert.match(r.body, /^1 sesión recuperada al arrancar no se pudo integrar/)
  assert.match(r.body, /mérgeala a mano/)
})

test('datos incompletos no rompen: repo y rama desconocidos, error sin detalle', () => {
  const r = summarizeRecovery([{ claudeSessionId: '', outcome: 'error' }], { home: HOME })
  assert.equal(r.problems.length, 1)
  assert.match(r.body, /repo desconocido · rama desconocida · error desconocido/)
})

test('detalle largo se recorta y la lista se corta con "y N más"; problems los guarda todos', () => {
  const largo = 'x'.repeat(500)
  const muchos = Array.from({ length: 8 }, (_, i) => ({
    claudeSessionId: `s${i}`, realCwd: `/r${i}`, branch: `poweragent/session-${i}`, outcome: 'error', detail: largo
  }))
  const r = summarizeRecovery(muchos, { home: HOME })
  assert.equal(r.problems.length, 8)
  assert.match(r.body, /^8 sesiones/)
  assert.ok(!r.body.includes('x'.repeat(200)), 'el detalle no inunda la notificación')
  assert.match(r.body, /y 3 más/)
  assert.ok(!r.body.includes('/r7 ·'), 'solo se listan las primeras')
})

test('el home solo se abrevia en límite de segmento', () => {
  const r = summarizeRecovery([
    { claudeSessionId: 's', realCwd: '/Users/xavier/p', branch: 'b', outcome: 'dirty-target' }
  ], { home: HOME })
  assert.match(r.body, /\/Users\/xavier\/p · b/)
})
