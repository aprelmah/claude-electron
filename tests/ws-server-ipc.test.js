'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { registerWsServerIpc } = require('../main/ws-server-ipc')

// Por qué existe este fichero: "Cortar acceso" solo paraba el túnel. Las
// invitaciones (incluido el renewal de 4 h del espejo) seguían valiendo por la
// red local y las sesiones abiertas seguían dentro. lan-access:revoke-all
// corta las dos cosas; lan-tunnel:stop sigue siendo solo el túnel (lo usa
// también el interruptor del grupo LAN de ⚙️).

function setup({ running = true } = {}) {
  const handlers = new Map()
  const calls = { revoke: 0, tunnelStop: 0 }
  const lanWsServer = {
    isRunning: () => running,
    revokeAllInvites: () => { calls.revoke += 1; return { invites: 3, sessions: 1 } }
  }
  registerWsServerIpc({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    startLanServer: async () => ({}),
    stopLanServer: async () => ({}),
    getLanServerStatus: () => ({ running }),
    createLanSessionInvite: () => ({ ok: true }),
    getLanWsServer: () => lanWsServer,
    getLanTunnel: () => ({ stop: () => { calls.tunnelStop += 1 } }),
    clampLanPort: (p) => p,
    getAppConfig: () => ({}),
    DEFAULT_LAN_WS_PORT: 9999
  })
  return { handlers, calls }
}

test('lan-access:revoke-all revoca invitaciones y sesiones invitadas Y para el túnel', async () => {
  const { handlers, calls } = setup()
  assert.ok(handlers.has('lan-access:revoke-all'))
  const res = await handlers.get('lan-access:revoke-all')()
  assert.equal(res.ok, true)
  assert.deepEqual(res.revoked, { invites: 3, sessions: 1 })
  assert.equal(calls.revoke, 1)
  assert.equal(calls.tunnelStop, 1)
  assert.equal(res.running, true)
})

test('lan-access:revoke-all con el servidor parado sigue parando el túnel', async () => {
  const { handlers, calls } = setup({ running: false })
  const res = await handlers.get('lan-access:revoke-all')()
  assert.equal(res.ok, true)
  assert.equal(calls.revoke, 0)
  assert.equal(calls.tunnelStop, 1)
})

test('lan-tunnel:stop sigue siendo solo el túnel', async () => {
  const { handlers, calls } = setup()
  const res = await handlers.get('lan-tunnel:stop')()
  assert.equal(res.ok, true)
  assert.equal(calls.tunnelStop, 1)
  assert.equal(calls.revoke, 0)
})
