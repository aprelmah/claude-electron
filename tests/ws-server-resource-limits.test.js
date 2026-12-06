'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { WebSocket } = require('ws')
const ptyModule = require('node-pty')
const { createLanWsServer, __test__ } = require('../main/ws-server')
const PORTS = require('./helpers/test-ports').forFile(__filename)

// Por qué existe este fichero: el servidor LAN escucha hacia internet (túnel)
// y cada conexión puede reservar memoria, PTYs y watchers del Mac. Aquí se
// fija que ninguna de esas reservas quede huérfana ni crezca sin tope.

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-limits-'))
  const html = path.join(dir, 'lan-client.html')
  fs.writeFileSync(html, '<!doctype html><title>LAN</title>', 'utf8')
  return { dir, html }
}

function collect(ws) {
  const box = { messages: [], waiters: [] }
  ws.on('message', (raw) => {
    let msg
    try { msg = JSON.parse(String(raw)) } catch { return }
    box.messages.push(msg)
    for (const waiter of box.waiters.slice()) {
      if (waiter.predicate(msg)) {
        box.waiters.splice(box.waiters.indexOf(waiter), 1)
        clearTimeout(waiter.timer)
        waiter.resolve(msg)
      }
    }
  })
  box.waitFor = (predicate, label, timeoutMs = 5000) => {
    const found = box.messages.find(predicate)
    if (found) return Promise.resolve(found)
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, timer: null }
      waiter.timer = setTimeout(() => {
        box.waiters.splice(box.waiters.indexOf(waiter), 1)
        reject(new Error(`${label} timeout`))
      }, timeoutMs)
      box.waiters.push(waiter)
    })
  }
  return box
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitUntil(predicate, label, timeoutMs = 5000) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`${label} timeout`)
    await sleep(20)
  }
}

async function openWs(url) {
  const ws = new WebSocket(url)
  const box = collect(ws)
  await new Promise((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
  })
  return { ws, box }
}

function waitClose(ws, timeoutMs = 5000) {
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve({ code: null })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('close timeout')), timeoutMs)
    ws.once('close', (code) => {
      clearTimeout(timer)
      resolve({ code })
    })
  })
}

// PTY falso: cuenta spawns y kills y deja empujar salida a mano.
function installFakePty() {
  const original = ptyModule.spawn
  const state = { spawns: 0, kills: 0, ptys: [] }
  ptyModule.spawn = () => {
    state.spawns += 1
    const fake = {
      _alive: true,
      dataHandler: null,
      onData(fn) { fake.dataHandler = fn; return { dispose() {} } },
      onExit() { return { dispose() {} } },
      write() {},
      resize() {},
      kill() { state.kills += 1 }
    }
    state.ptys.push(fake)
    return fake
  }
  state.restore = () => { ptyModule.spawn = original }
  return state
}

function deferred() {
  let resolve = null
  const promise = new Promise((r) => { resolve = r })
  return { promise, resolve }
}

function baseConfig(cwd) {
  return {
    cli: 'claude',
    cwd,
    bin: process.execPath,
    env: {},
    args: [],
    allowedRoots: [cwd],
    permissions: {
      'pty.execute': true,
      'fs.list': true,
      'fs.read': true,
      'fs.write': true,
      'fs.delete': false,
      'fs.rename': false,
      'viewer.open': true,
      'automations.manage': false
    }
  }
}

test('PTY huérfano: si el WS se cierra mientras se prepara el worktree, no se lanza ni se registra nada', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-orphan-'))
  const fakePty = installFakePty()
  const gate = deferred()
  const git = { prepare: 0, finalize: 0 }
  const sessionGit = {
    async prepareSessionWorkspace({ realCwd }) {
      git.prepare += 1
      await gate.promise
      return { key: 'k', realCwd, branch: 'poweragent/session-k', worktreePath: cwd, workCwd: cwd }
    },
    async finalizeSessionWorkspace() { git.finalize += 1; return { outcome: 'merged' } },
    copySessionsHome() { return [] },
    copySessionToWorktree() { return true }
  }
  const server = createLanWsServer({
    clientHtmlPath: html,
    getAuthToken: () => 'bearer-huerfano',
    getSessionConfig: () => baseConfig(cwd),
    sessionGit
  })
  try {
    await server.start({ port, clientHtmlPath: html })
    const { ws } = await openWs(`ws://127.0.0.1:${port}/?token=bearer-huerfano&cli=claude`)
    await waitUntil(() => git.prepare === 1, 'prepare')
    ws.terminate()
    await sleep(150)
    gate.resolve()
    await sleep(200)

    assert.equal(fakePty.spawns - fakePty.kills, 0, `PTY vivos: spawns=${fakePty.spawns} kills=${fakePty.kills}`)
    assert.equal(server.listSessions().length, 0)
    // El worktree que llegó tarde se finaliza por el camino normal.
    assert.equal(git.finalize, 1)
  } finally {
    gate.resolve()
    fakePty.restore()
    await server.stop()
  }
})

test('PTY huérfano en session:start: cierre durante la resolución → ni PTY, ni sesión, ni lock retenido', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-orphan-start-'))
  const fakePty = installFakePty()
  let gate = deferred()
  let configCalls = 0
  const server = createLanWsServer({
    clientHtmlPath: html,
    getAuthToken: () => 'bearer-start',
    listReusableSessions: () => ([{ id: 'sesion-1', preview: 'x', mtime: Date.now(), size: 10, msgCount: 2 }]),
    getSessionConfig: async () => {
      configCalls += 1
      await gate.promise
      return baseConfig(cwd)
    }
  })
  const sockets = []
  try {
    await server.start({ port, clientHtmlPath: html })
    const first = await openWs(`ws://127.0.0.1:${port}/?token=bearer-start&lanSessionMode=manual`)
    sockets.push(first.ws)
    first.ws.send(JSON.stringify({ type: 'session:start', requestId: 'a', sessionId: 'sesion-1' }))
    await waitUntil(() => configCalls === 1, 'config')
    first.ws.terminate()
    await sleep(150)
    gate.resolve()
    await sleep(200)

    assert.equal(fakePty.spawns - fakePty.kills, 0, `PTY vivos: spawns=${fakePty.spawns} kills=${fakePty.kills}`)
    assert.equal(server.listSessions().length, 0)

    // El lock de la sesión no quedó en manos del muerto: otro cliente entra.
    gate = deferred()
    gate.resolve()
    const second = await openWs(`ws://127.0.0.1:${port}/?token=bearer-start&lanSessionMode=manual`)
    sockets.push(second.ws)
    second.ws.send(JSON.stringify({ type: 'session:start', requestId: 'b', sessionId: 'sesion-1' }))
    const started = await second.box.waitFor((m) => m.type === 'session:start' && m.requestId === 'b', 'session:start')
    assert.equal(started.ok, true, JSON.stringify(started.error || {}))
  } finally {
    gate.resolve()
    for (const ws of sockets) { try { ws.terminate() } catch {} }
    fakePty.restore()
    await server.stop()
  }
})

test('maxPayload: cubre un adjunto máximo en base64 con margen y no más', () => {
  const MiB = 1024 * 1024
  const { computeWsMaxPayload } = __test__
  assert.equal(computeWsMaxPayload(20 * MiB), 32 * MiB)
  for (const upload of [20 * MiB, 24 * MiB, 32 * MiB]) {
    const limit = computeWsMaxPayload(upload)
    assert.ok(limit >= Math.ceil((upload * 4) / 3) + MiB, `${upload} → ${limit}`)
    assert.equal(limit % MiB, 0)
  }
})

test('maxPayload: un frame por encima del tope cierra con 1009 sin tumbar el servidor', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const server = createLanWsServer({ clientHtmlPath: html, getAuthToken: () => 'bearer-payload' })
  const sockets = []
  try {
    await server.start({ port, clientHtmlPath: html })
    const big = await openWs(`ws://127.0.0.1:${port}/?token=bearer-payload&lanSessionMode=manual`)
    sockets.push(big.ws)
    const closed = waitClose(big.ws, 10000)
    big.ws.send('x'.repeat(32 * 1024 * 1024 + 1))
    const { code } = await closed
    assert.equal(code, 1009)

    const after = await openWs(`ws://127.0.0.1:${port}/?token=bearer-payload&lanSessionMode=manual`)
    sockets.push(after.ws)
    assert.equal(after.ws.readyState, WebSocket.OPEN)
  } finally {
    for (const ws of sockets) { try { ws.terminate() } catch {} }
    await server.stop()
  }
})

test('contrapresión: si el cliente no drena la salida del PTY, se le corta en vez de acumular memoria', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-backpressure-'))
  const fakePty = installFakePty()
  const server = createLanWsServer({
    clientHtmlPath: html,
    getAuthToken: () => 'bearer-contrapresion',
    getSessionConfig: () => baseConfig(cwd),
    maxBufferedBytes: 256 * 1024
  })
  let ws = null
  try {
    await server.start({ port, clientHtmlPath: html })
    const opened = await openWs(`ws://127.0.0.1:${port}/?token=bearer-contrapresion&cli=claude`)
    ws = opened.ws
    await opened.box.waitFor((m) => m.type === 'status' && m.state === 'connected', 'connected')
    assert.equal(fakePty.spawns, 1)
    const closed = waitClose(ws, 5000)
    // El cliente no lee mientras el PTY escupe: todo se apila en el socket.
    ws._socket.pause()
    const chunk = 'y'.repeat(64 * 1024)
    for (let i = 0; i < 400; i += 1) fakePty.ptys[0].dataHandler(chunk)
    ws._socket.resume()
    await closed
    await sleep(100)
    assert.equal(server.listSessions().length, 0)
    assert.equal(fakePty.kills, 1)
  } finally {
    try { ws?.terminate() } catch {}
    fakePty.restore()
    await server.stop()
  }
})

test('fs:watch: como mucho 8 watchers por sesión; el 9º da un error claro y re-vigilar el mismo id no cuenta', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-watch-limit-'))
  const fakePty = installFakePty()
  const server = createLanWsServer({
    clientHtmlPath: html,
    getAuthToken: () => 'bearer-watch',
    getSessionConfig: () => baseConfig(cwd)
  })
  let ws = null
  try {
    await server.start({ port, clientHtmlPath: html })
    const opened = await openWs(`ws://127.0.0.1:${port}/?token=bearer-watch&cli=claude`)
    ws = opened.ws
    await opened.box.waitFor((m) => m.type === 'status' && m.state === 'connected', 'connected')
    for (let i = 1; i <= 8; i += 1) {
      ws.send(JSON.stringify({ type: 'fs:watch', requestId: `w${i}`, watchId: `vigia-${i}`, path: cwd }))
      const res = await opened.box.waitFor((m) => m.type === 'fs:result' && m.requestId === `w${i}`, `watch ${i}`)
      assert.equal(res.ok, true, `watch ${i}: ${JSON.stringify(res.error || {})}`)
    }
    ws.send(JSON.stringify({ type: 'fs:watch', requestId: 'w9', watchId: 'vigia-9', path: cwd }))
    const ninth = await opened.box.waitFor((m) => m.type === 'fs:result' && m.requestId === 'w9', 'watch 9')
    assert.equal(ninth.ok, false)
    assert.equal(ninth.error.code, 'WATCH_LIMIT')

    ws.send(JSON.stringify({ type: 'fs:watch', requestId: 'w1b', watchId: 'vigia-1', path: cwd, depth: 2 }))
    const again = await opened.box.waitFor((m) => m.type === 'fs:result' && m.requestId === 'w1b', 'watch 1 otra vez')
    assert.equal(again.ok, true)
  } finally {
    try { ws?.terminate() } catch {}
    fakePty.restore()
    await server.stop()
  }
})
