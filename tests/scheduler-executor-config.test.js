'use strict'

// El executor de tareas leía la config UNA vez, al arrancar: main.js le pasaba
// el objeto `appConfig` y saveAppConfig REASIGNA esa variable, así que lo
// cambiado luego en Configuración no llegaba a las tareas. Además, con modelo
// «Default» el spawn salía sin --model (vuelve el gate de contexto 1M; regla
// del runbook: todo spawn claude pasa --model).
// Ahora: getConfig() vivo (con compatibilidad del objeto) y suelo de modelo:
// tarea → config viva → getDefaultModel() → 'sonnet'.

const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const { createExecutor, _internal } = require('../scheduler/executor')

function capture() {
  const calls = []
  const runner = async (opts) => { calls.push(opts); return { text: 'ok', sessionId: 's' } }
  return { calls, runClaudeHeadless: runner, runCodexHeadless: runner }
}

const task = (over = {}) => ({ id: 't', name: 'T', cli: 'claude', prompt: 'hola', cwd: '/tmp', ...over })

describe('executor: config viva', () => {
  test('getConfig se lee en CADA ejecución', async () => {
    const r = capture()
    let cfg = { telegram: { claudeModel: 'opus', claudeEffort: 'low' } }
    const exec = createExecutor({ runClaudeHeadless: r.runClaudeHeadless, runCodexHeadless: r.runCodexHeadless, getConfig: () => cfg, userDataDir: '/tmp' })
    await exec(task())
    cfg = { telegram: { claudeModel: 'haiku', claudeEffort: 'high' } }
    await exec(task())
    assert.equal(r.calls[0].model, 'opus')
    assert.equal(r.calls[1].model, 'haiku')
    assert.equal(r.calls[1].effort, 'high')
  })

  test('compatibilidad: sigue aceptando el objeto appConfig', async () => {
    const r = capture()
    const exec = createExecutor({ ...r, appConfig: { telegram: { claudeModel: 'opus' } }, userDataDir: '/tmp' })
    await exec(task())
    assert.equal(r.calls[0].model, 'opus')
  })

  test('si getConfig revienta, cae al objeto en vez de romper la tarea', async () => {
    const r = capture()
    const exec = createExecutor({ ...r, appConfig: { telegram: { claudeModel: 'opus' } }, getConfig: () => { throw new Error('x') }, userDataDir: '/tmp' })
    await exec(task())
    assert.equal(r.calls[0].model, 'opus')
  })
})

describe('executor: suelo de --model para claude', () => {
  test('modelo de la tarea manda', async () => {
    const r = capture()
    const exec = createExecutor({ ...r, getConfig: () => ({ telegram: { claudeModel: 'opus' } }), getDefaultModel: () => 'haiku', userDataDir: '/tmp' })
    await exec(task({ model: 'sonnet' }))
    assert.equal(r.calls[0].model, 'sonnet')
  })

  test('«Default» en tarea y config → getDefaultModel()', async () => {
    const r = capture()
    const exec = createExecutor({ ...r, getConfig: () => ({ telegram: { claudeModel: '' } }), getDefaultModel: () => 'opus', userDataDir: '/tmp' })
    await exec(task())
    assert.equal(r.calls[0].model, 'opus')
  })

  test('sin nada inyectado → sonnet, nunca vacío', async () => {
    const r = capture()
    const exec = createExecutor({ ...r, appConfig: {}, userDataDir: '/tmp' })
    await exec(task())
    assert.equal(r.calls[0].model, 'sonnet')
  })

  test('getDefaultModel que revienta o devuelve vacío → sonnet', async () => {
    assert.equal(_internal.resolveModelEffort(task(), {}, () => { throw new Error('x') }).model, 'sonnet')
    assert.equal(_internal.resolveModelEffort(task(), {}, () => '  ').model, 'sonnet')
  })

  test('codex no recibe el suelo de claude (su modelo por defecto lo pone codex)', () => {
    const r = _internal.resolveModelEffort(task({ cli: 'codex' }), { telegram: { claudeModel: 'opus' } }, () => 'opus')
    assert.equal(r.model, '')
  })
})
