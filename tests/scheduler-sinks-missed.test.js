'use strict'

// Un run 'missed' (no llegó a ejecutarse: Mac en reposo y no era del mismo día)
// se avisa como PERDIDA, no como ERROR, y — regla del runbook — por el bot de
// avisos si está configurado, sin tocar el bridge principal ni ofrecer
// "continuar sesión" (no hay sesión).

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createSinks, statusLabel } = require('../scheduler/sinks')

test('statusLabel: OK / PERDIDA / ERROR', () => {
  assert.equal(statusLabel('ok'), 'OK')
  assert.equal(statusLabel('missed'), 'PERDIDA')
  assert.equal(statusLabel('error'), 'ERROR')
  assert.equal(statusLabel('blocked_config'), 'ERROR')
})

test('missed sale por el notify bot como PERDIDA, sin sesión y sin tocar el bridge', async () => {
  const notifyCalls = []
  const bridgeCalls = []
  const sinks = createSinks({
    telegramBridge: { running: true, config: { allowedUsers: ['1'] }, sendMessageTo: async (...a) => bridgeCalls.push(a) },
    getNotifyBot: () => ({ running: true, sendTaskNotification: async (p) => notifyCalls.push(p) }),
    getNotifyChatId: () => '42'
  })
  const run = {
    status: 'missed',
    runId: 'r1',
    sessionId: null,
    error: 'No se ejecutó a su hora (04/12 21:00): el Mac estaba en reposo o la app bloqueada.'
  }
  await sinks.telegram({ task: { name: 'riego', cli: 'claude', sessionId: 'viejo' }, run })
  assert.equal(notifyCalls.length, 1)
  assert.match(notifyCalls[0].text, /riego — PERDIDA/)
  assert.match(notifyCalls[0].text, /04\/12 21:00/)
  assert.equal(notifyCalls[0].session, null)
  assert.equal(bridgeCalls.length, 0)
})
