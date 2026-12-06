'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { WebSocket } = require('ws')
const ptyModule = require('node-pty')
const { createLanWsServer } = require('../main/ws-server')
const PORTS = require('./helpers/test-ports').forFile(__filename)

// Por qué existe este fichero: una invitación ESPEJO es la llave del terminal
// vivo del Mac, y viaja por un QR hacia internet. Lo único que debe abrir es
// ESE terminal: ni el disco del Mac, ni sesiones nuevas, ni el chat aparte.
// Y "Cortar acceso" tiene que cortar de verdad, sin matar el PTY del host.

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-mirror-hard-'))
  const html = path.join(dir, 'lan-client.html')
  fs.writeFileSync(html, '<!doctype html><title>LAN</title>', 'utf8')
  fs.writeFileSync(path.join(dir, 'lan-mirror.html'), '<!doctype html><title>ESPEJO</title>', 'utf8')
  return { dir, html }
}

// Buzón por socket: el connected y el snapshot llegan nada más abrir, así que
// todo se guarda desde el primer byte y las esperas miran el buzón primero.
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

function waitClose(ws, timeoutMs = 5000) {
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve({ code: null })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('close timeout')), timeoutMs)
    ws.once('close', (code, reason) => {
      clearTimeout(timer)
      resolve({ code, reason: String(reason || '') })
    })
  })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeMirrorHost() {
  const host = { writes: [], detached: 0, handlers: null }
  host.attachLocalMirror = (mirrorId, handlers) => {
    if (mirrorId !== 'mirror-id-valido-123') return null
    host.handlers = handlers
    return {
      write: (data) => host.writes.push(String(data)),
      requestResize: () => {},
      detach: () => { host.detached += 1 },
      // kill NO existe a propósito: si alguien intentara matar el host, peta.
      snapshot: 'PANTALLA>',
      cols: 100,
      rows: 30,
      cli: 'claude',
      cwd: os.tmpdir()
    }
  }
  return host
}

async function openMirror(server, port, options = {}) {
  const created = server.createSessionInvite({ mode: 'mirror', mirrorId: 'mirror-id-valido-123', cli: 'claude' })
  const inviteToken = new URL(created.clientUrl).searchParams.get('invite')
  const wsUrl = new URL(`ws://127.0.0.1:${port}/`)
  wsUrl.searchParams.set('invite', inviteToken)
  const ws = new WebSocket(wsUrl, options)
  const box = collect(ws)
  await new Promise((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
  })
  const connected = await box.waitFor((m) => m.type === 'status' && m.state === 'connected', 'connected')
  return { ws, box, connected, inviteToken }
}

function installSpawnCounter() {
  const original = ptyModule.spawn
  const counter = { spawns: 0 }
  ptyModule.spawn = () => {
    counter.spawns += 1
    return {
      _alive: true,
      onData() { return { dispose() {} } },
      onExit() { return { dispose() {} } },
      write() {},
      resize() {},
      kill() {}
    }
  }
  counter.restore = () => { ptyModule.spawn = original }
  return counter
}

test('el espejo no toca el disco: fs:read y fs:delete fallan y el config.json con el Bearer sigue ahí', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const host = makeMirrorHost()
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-mirror-home-'))
  const secretPath = path.join(fakeHome, 'config.json')
  fs.writeFileSync(secretPath, '{"lanServer":{"authToken":"SECRETO"}}', 'utf8')
  const previousHome = process.env.HOME
  process.env.HOME = fakeHome
  const server = createLanWsServer({
    clientHtmlPath: html,
    getAuthToken: () => 'bearer-fs',
    attachLocalMirror: host.attachLocalMirror
  })
  let ws = null
  try {
    assert.equal(os.homedir(), fakeHome)
    await server.start({ port, clientHtmlPath: html })
    const opened = await openMirror(server, port)
    ws = opened.ws
    const caps = opened.connected.capabilities
    assert.equal(caps.fs.read, false)
    assert.equal(caps.fs.write, false)
    assert.equal(caps.fs.list, false)
    assert.equal(caps.fs.delete, false)
    assert.equal(caps.fs.rename, false)
    assert.equal(caps.viewer.open, false)
    assert.deepEqual(caps.allowedRoots, [])

    ws.send(JSON.stringify({ type: 'fs:read', requestId: 'r1', path: secretPath }))
    const read = await opened.box.waitFor((m) => m.type === 'fs:result' && m.requestId === 'r1', 'fs:read')
    assert.equal(read.ok, false)
    assert.ok(!JSON.stringify(read).includes('SECRETO'))

    ws.send(JSON.stringify({ type: 'fs:open', requestId: 'r2', path: secretPath }))
    const open = await opened.box.waitFor((m) => m.type === 'fs:result' && m.requestId === 'r2', 'fs:open')
    assert.equal(open.ok, false)

    ws.send(JSON.stringify({ type: 'fs:delete', requestId: 'r3', path: secretPath }))
    const del = await opened.box.waitFor((m) => m.type === 'fs:result' && m.requestId === 'r3', 'fs:delete')
    assert.equal(del.ok, false)

    ws.send(JSON.stringify({ type: 'fs:list', requestId: 'r4', path: fakeHome }))
    const list = await opened.box.waitFor((m) => m.type === 'fs:result' && m.requestId === 'r4', 'fs:list')
    assert.equal(list.ok, false)

    assert.equal(fs.readFileSync(secretPath, 'utf8'), '{"lanServer":{"authToken":"SECRETO"}}')
  } finally {
    process.env.HOME = previousHome
    try { ws?.close() } catch {}
    await server.stop()
  }
})

test('el espejo solo engancha: session:*, project:* y chat:ask se rechazan sin lanzar nada', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const host = makeMirrorHost()
  const spawned = installSpawnCounter()
  let chatCalls = 0
  const server = createLanWsServer({
    clientHtmlPath: html,
    getAuthToken: () => 'bearer-solo-engancha',
    attachLocalMirror: host.attachLocalMirror,
    getSessionConfig: () => ({ cli: 'claude', cwd: os.tmpdir(), bin: process.execPath, env: {}, args: [] }),
    runSemanticChatTurn: async () => { chatCalls += 1; return { text: 'no debería' } }
  })
  let ws = null
  try {
    await server.start({ port, clientHtmlPath: html })
    const opened = await openMirror(server, port)
    ws = opened.ws
    const box = opened.box
    const rejections = () => box.messages.filter((m) => m.type === 'status' && m.code === 'MIRROR_ONLY')

    // mode:'hot' desenganchaba la fachada y lanzaba un claude NUEVO en su sitio.
    ws.send(JSON.stringify({ type: 'session:start', requestId: 's1', mode: 'hot' }))
    ws.send(JSON.stringify({ type: 'session:list', requestId: 's2' }))
    ws.send(JSON.stringify({ type: 'project:list', requestId: 'p1' }))
    ws.send(JSON.stringify({ type: 'project:select', requestId: 'p2', cwd: os.tmpdir() }))
    ws.send(JSON.stringify({ type: 'chat:ask', requestId: 'c1', text: 'hola' }))
    await box.waitFor(() => rejections().length >= 5, 'rechazos', 5000).catch(() => {})
    await sleep(150)

    assert.equal(rejections().length, 5)
    assert.equal(spawned.spawns, 0)
    assert.equal(chatCalls, 0)
    assert.equal(host.detached, 0)
    assert.ok(!box.messages.some((m) => m.type === 'session:start' && m.ok === true))
    assert.ok(!box.messages.some((m) => m.type === 'session:list' && m.ok === true))
    assert.ok(!box.messages.some((m) => m.type === 'project:list'))

    // El espejo sigue vivo y enganchado después de los rechazos.
    ws.send(JSON.stringify({ type: 'input', data: 'x' }))
    await sleep(100)
    assert.deepEqual(host.writes, ['x'])
  } finally {
    spawned.restore()
    try { ws?.close() } catch {}
    await server.stop()
  }
})

test('input RAW del espejo: más de 8192 caracteres se descarta con aviso; el tope exacto pasa', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const host = makeMirrorHost()
  const server = createLanWsServer({
    clientHtmlPath: html,
    getAuthToken: () => 'bearer-input',
    attachLocalMirror: host.attachLocalMirror
  })
  let ws = null
  try {
    await server.start({ port, clientHtmlPath: html })
    const opened = await openMirror(server, port)
    ws = opened.ws
    ws.send(JSON.stringify({ type: 'input', data: 'a'.repeat(8193) }))
    const warning = await opened.box.waitFor((m) => m.type === 'status' && m.code === 'MIRROR_INPUT_TOO_LONG', 'aviso')
    assert.equal(warning.state, 'warning')
    assert.deepEqual(host.writes, [])

    ws.send(JSON.stringify({ type: 'input', data: 'b'.repeat(8192) }))
    await sleep(120)
    assert.equal(host.writes.length, 1)
    assert.equal(host.writes[0].length, 8192)
  } finally {
    try { ws?.close() } catch {}
    await server.stop()
  }
})

test('revokeAllInvites: corta espejo e invitados, quema el renewal y deja al operador; el PTY del host vive', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const host = makeMirrorHost()
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-revoke-proj-'))
  const server = createLanWsServer({
    clientHtmlPath: html,
    getAuthToken: () => 'bearer-operador',
    attachLocalMirror: host.attachLocalMirror
  })
  const sockets = []
  try {
    await server.start({ port, clientHtmlPath: html })
    const mirror = await openMirror(server, port)
    sockets.push(mirror.ws)
    const renewal = await mirror.box.waitFor((m) => m.type === 'mirror-renewal', 'renewal')

    // Invitado de cliente esperando en el selector (aún sin sesión registrada).
    const guestInvite = server.createSessionInvite({ cwd: projectDir, sessionId: 'sesion-cliente-1', cli: 'claude' })
    const guestUrl = new URL(`ws://127.0.0.1:${port}/`)
    guestUrl.searchParams.set('invite', new URL(guestInvite.clientUrl).searchParams.get('invite'))
    const guest = new WebSocket(guestUrl)
    sockets.push(guest)
    await new Promise((resolve, reject) => { guest.once('open', resolve); guest.once('error', reject) })

    // Invitación emitida pero nunca usada.
    const unused = server.createSessionInvite({ mode: 'mirror', mirrorId: 'mirror-id-valido-123', cli: 'claude' })
    const unusedToken = new URL(unused.clientUrl).searchParams.get('invite')

    // Operador con Bearer, en el selector: NO entró por invitación.
    const operator = new WebSocket(`ws://127.0.0.1:${port}/?token=bearer-operador&lanSessionMode=manual`)
    sockets.push(operator)
    await new Promise((resolve, reject) => { operator.once('open', resolve); operator.once('error', reject) })

    const mirrorClosed = waitClose(mirror.ws)
    const guestClosed = waitClose(guest)
    const result = server.revokeAllInvites()
    assert.ok(result.invites >= 2, `invitaciones purgadas: ${result.invites}`)
    assert.equal(result.sessions, 2)
    await mirrorClosed
    await guestClosed

    // Desenganchar, jamás matar: el fake del host no tiene kill().
    assert.equal(host.detached, 1)
    assert.equal(server.listSessions().length, 0)
    await sleep(100)
    assert.equal(operator.readyState, WebSocket.OPEN)

    // Ni el renewal ni la invitación sin usar abren ya el WS.
    for (const token of [renewal.invite, unusedToken]) {
      const url = new URL(`ws://127.0.0.1:${port}/`)
      url.searchParams.set('invite', token)
      const retry = new WebSocket(url)
      sockets.push(retry)
      const status = await new Promise((resolve) => {
        retry.once('unexpected-response', (_req, res) => resolve(res.statusCode))
        retry.once('open', () => resolve('open'))
        retry.once('error', () => resolve('error'))
      })
      assert.equal(status, 401)
    }
  } finally {
    for (const ws of sockets) { try { ws.terminate() } catch {} }
    await server.stop()
  }
})

test('latido: un espejo que no contesta a los ping se termina y suelta el terminal; el vivo sigue', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const host = makeMirrorHost()
  const server = createLanWsServer({
    clientHtmlPath: html,
    getAuthToken: () => 'bearer-latido',
    attachLocalMirror: host.attachLocalMirror,
    heartbeatIntervalMs: 80
  })
  const sockets = []
  try {
    await server.start({ port, clientHtmlPath: html })
    const alive = new WebSocket(`ws://127.0.0.1:${port}/?token=bearer-latido&lanSessionMode=manual`)
    sockets.push(alive)
    await new Promise((resolve, reject) => { alive.once('open', resolve); alive.once('error', reject) })

    // Móvil fantasma: la pestaña murió sin cerrar el TCP — no contesta pongs.
    const ghost = await openMirror(server, port, { autoPong: false })
    sockets.push(ghost.ws)
    assert.equal(server.listSessions().length, 1)
    await waitClose(ghost.ws, 3000)
    await sleep(100)

    assert.equal(host.detached, 1)
    assert.equal(server.listSessions().length, 0)
    assert.equal(alive.readyState, WebSocket.OPEN)
  } finally {
    for (const ws of sockets) { try { ws.terminate() } catch {} }
    await server.stop()
  }
})

test('audio del espejo: más de 8 MiB decodificado se rechaza sin transcribir', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const host = makeMirrorHost()
  let transcribed = 0
  const server = createLanWsServer({
    clientHtmlPath: html,
    getAuthToken: () => 'bearer-audio-grande',
    attachLocalMirror: host.attachLocalMirror,
    transcribeAudio: async () => { transcribed += 1; return 'texto' }
  })
  let ws = null
  try {
    await server.start({ port, clientHtmlPath: html })
    const opened = await openMirror(server, port)
    ws = opened.ws
    const big = Buffer.alloc(8 * 1024 * 1024 + 3, 1).toString('base64')
    ws.send(JSON.stringify({ type: 'audio', data: big }))
    const err = await opened.box.waitFor((m) => m.type === 'status' && m.code === 'AUDIO_TOO_BIG', 'audio grande')
    assert.equal(err.state, 'error')
    await sleep(100)
    assert.equal(transcribed, 0)
    assert.deepEqual(host.writes, [])
  } finally {
    try { ws?.close() } catch {}
    await server.stop()
  }
})

test('cola de audio: como mucho 3 pendientes; el resto se rechaza en vez de acumularse', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const host = makeMirrorHost()
  let calls = 0
  let release = null
  const gate = new Promise((resolve) => { release = resolve })
  const server = createLanWsServer({
    clientHtmlPath: html,
    getAuthToken: () => 'bearer-cola',
    attachLocalMirror: host.attachLocalMirror,
    transcribeAudio: async () => { calls += 1; await gate; return `t${calls}` }
  })
  let ws = null
  try {
    await server.start({ port, clientHtmlPath: html })
    const opened = await openMirror(server, port)
    ws = opened.ws
    const data = Buffer.from('ogg').toString('base64')
    for (let i = 0; i < 5; i += 1) ws.send(JSON.stringify({ type: 'audio', data }))
    await sleep(250)
    const full = opened.box.messages.filter((m) => m.type === 'status' && m.code === 'AUDIO_QUEUE_FULL')
    assert.equal(full.length, 2)
    release()
    await sleep(800)
    const transcripts = opened.box.messages.filter((m) => m.type === 'transcript')
    assert.equal(transcripts.length, 3)
    assert.equal(calls, 3)
  } finally {
    release?.()
    try { ws?.close() } catch {}
    await server.stop()
  }
})

test('adjuntos del espejo: al guardar uno nuevo se purgan los de más de 24 h', async () => {
  const { html } = makeFixture()
  const port = PORTS.next()
  const host = makeMirrorHost()
  const fakeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-mirror-tmp-'))
  const previousTmp = process.env.TMPDIR
  const server = createLanWsServer({
    clientHtmlPath: html,
    getAuthToken: () => 'bearer-adjuntos',
    attachLocalMirror: host.attachLocalMirror
  })
  let ws = null
  try {
    await server.start({ port, clientHtmlPath: html })
    const opened = await openMirror(server, port)
    ws = opened.ws
    process.env.TMPDIR = fakeTmp
    assert.equal(os.tmpdir(), fakeTmp)
    const dropDir = path.join(fakeTmp, 'poweragent-espejo')
    fs.mkdirSync(dropDir, { recursive: true })
    const oldFile = path.join(dropDir, '1-vieja.jpg')
    const recentFile = path.join(dropDir, '2-reciente.jpg')
    fs.writeFileSync(oldFile, 'VIEJA')
    fs.writeFileSync(recentFile, 'RECIENTE')
    const dayAndHourAgo = (Date.now() - 25 * 60 * 60 * 1000) / 1000
    const hourAgo = (Date.now() - 60 * 60 * 1000) / 1000
    fs.utimesSync(oldFile, dayAndHourAgo, dayAndHourAgo)
    fs.utimesSync(recentFile, hourAgo, hourAgo)

    ws.send(JSON.stringify({ type: 'mirror:attach', name: 'nueva.jpg', data: Buffer.from('NUEVA').toString('base64') }))
    const ok = await opened.box.waitFor((m) => m.type === 'mirror:attach-ok', 'attach-ok')
    await sleep(150)
    assert.ok(ok.path.startsWith(dropDir))
    assert.equal(fs.existsSync(ok.path), true)
    assert.equal(fs.existsSync(recentFile), true)
    assert.equal(fs.existsSync(oldFile), false)
  } finally {
    if (previousTmp === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previousTmp
    try { ws?.close() } catch {}
    await server.stop()
  }
})
