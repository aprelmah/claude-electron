'use strict'

// Abrir un binario grande congelaba la app: main lo leía ENTERO y síncrono,
// lo pasaba a base64 y lo mandaba por IPC… para que el visor pintara solo el
// tamaño. Ahora la decisión de qué leer es pura (planFileRead) y el handler
// solo lee lo que alguien va a pintar.
//
// Y "Adjuntar" de WhatsApp: pick-file/pick-image registran lo que el usuario
// elige en el diálogo nativo para que el chequeo de media lo acepte.

const { test, describe } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  registerFilesystemIpc,
  planFileRead,
  MAX_TEXT_READ_BYTES,
  MAX_IMAGE_READ_BYTES
} = require('../main/filesystem-ipc')
const { createDialogPickRegistry } = require('../main/dialog-picked-paths')

function setupHandlers({ dialog, dialogPicks } = {}) {
  const handlers = {}
  const ipcMain = { handle: (channel, fn) => { handlers[channel] = fn } }
  function safeIpcHandle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      try { return await fn(event, ...args) } catch (err) { return { ok: false, error: err?.message || String(err) } }
    })
  }
  registerFilesystemIpc({
    ipcMain,
    dialog: dialog || { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    safeIpcHandle,
    winFromEvent: () => null,
    assertSafeFsPath: () => {},
    markGraphCacheDirtyByPath: () => {},
    dialogPicks
  })
  return handlers
}

const fakeEvent = { sender: { id: 5, send: () => {} } }
const MB = 1024 * 1024

describe('planFileRead (decisión pura)', () => {
  test('binario: solo metadatos, sin leer, pese el que pese', () => {
    assert.deepStrictEqual(planFileRead({ kind: 'binary', size: 10 }), { action: 'meta' })
    assert.deepStrictEqual(planFileRead({ kind: 'binary', size: 500 * MB }), { action: 'meta' })
  })

  test('imagen dentro del tope: se lee a base64', () => {
    assert.deepStrictEqual(planFileRead({ kind: 'image', size: 2 * MB }), { action: 'read-base64' })
    assert.deepStrictEqual(planFileRead({ kind: 'image', size: MAX_IMAGE_READ_BYTES }), { action: 'read-base64' })
  })

  test('imagen por encima de 20 MB: solo metadatos con tooLarge', () => {
    assert.strictEqual(MAX_IMAGE_READ_BYTES, 20 * MB)
    assert.deepStrictEqual(
      planFileRead({ kind: 'image', size: MAX_IMAGE_READ_BYTES + 1 }),
      { action: 'meta', tooLarge: true, maxBytes: MAX_IMAGE_READ_BYTES }
    )
  })

  test('texto dentro del tope de 5 MB: se lee como texto', () => {
    assert.strictEqual(MAX_TEXT_READ_BYTES, 5 * MB)
    assert.deepStrictEqual(planFileRead({ kind: 'text', size: 100 }), { action: 'read-text' })
  })

  test('texto por encima de 5 MB: rechazo con el mensaje de siempre', () => {
    assert.deepStrictEqual(
      planFileRead({ kind: 'text', size: MAX_TEXT_READ_BYTES + 1 }),
      { action: 'reject', error: 'Archivo demasiado grande (>5MB)' }
    )
  })

  test('tipo desconocido o tamaño raro: lo más barato, metadatos', () => {
    assert.deepStrictEqual(planFileRead({ kind: 'loquesea', size: 1 }), { action: 'meta' })
    assert.deepStrictEqual(planFileRead({}), { action: 'meta' })
  })
})

describe('file-read: el handler obedece al plan', () => {
  let tmp
  const mk = () => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fsipc-plan-')) }
  const rm = () => fs.rmSync(tmp, { recursive: true, force: true })

  test('binario local: devuelve size SIN base64 (no se lee el contenido)', async () => {
    mk()
    try {
      const fp = path.join(tmp, 'blob.bin')
      const buf = Buffer.alloc(64 * 1024, 1); buf[0] = 0 // NUL → binario
      fs.writeFileSync(fp, buf)
      const res = await setupHandlers()['file-read'](fakeEvent, fp)
      assert.strictEqual(res.ok, true)
      assert.strictEqual(res.kind, 'binary')
      assert.strictEqual(res.size, 64 * 1024)
      assert.strictEqual(res.base64, undefined)
    } finally { rm() }
  })

  test('binario: no llama a readFileSync con el fichero entero', async () => {
    mk()
    const orig = fs.readFileSync
    const leidos = []
    try {
      const fp = path.join(tmp, 'grande.bin')
      const buf = Buffer.alloc(1024, 1); buf[3] = 0
      fs.writeFileSync(fp, buf)
      fs.readFileSync = function (p, ...rest) { leidos.push(String(p)); return orig.call(fs, p, ...rest) }
      const res = await setupHandlers()['file-read'](fakeEvent, fp)
      assert.strictEqual(res.ok, true)
      assert.ok(!leidos.includes(fp), 'el binario no debe leerse entero')
    } finally { fs.readFileSync = orig; rm() }
  })

  test('imagen pequeña: base64 como antes', async () => {
    mk()
    try {
      const fp = path.join(tmp, 'foto.png')
      fs.writeFileSync(fp, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      const res = await setupHandlers()['file-read'](fakeEvent, fp)
      assert.strictEqual(res.ok, true)
      assert.strictEqual(res.kind, 'image')
      assert.strictEqual(res.base64, Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'))
      assert.strictEqual(res.size, 4)
    } finally { rm() }
  })

  test('imagen de más de 20 MB: metadatos y tooLarge, sin base64', async () => {
    mk()
    try {
      const fp = path.join(tmp, 'enorme.png')
      // Fichero disperso: ocupa nada en disco pero stat dice 21 MB.
      const fd = fs.openSync(fp, 'w'); fs.ftruncateSync(fd, 21 * MB); fs.closeSync(fd)
      const res = await setupHandlers()['file-read'](fakeEvent, fp)
      assert.strictEqual(res.ok, true)
      assert.strictEqual(res.kind, 'image')
      assert.strictEqual(res.tooLarge, true)
      assert.strictEqual(res.maxBytes, 20 * MB)
      assert.strictEqual(res.size, 21 * MB)
      assert.strictEqual(res.base64, undefined)
    } finally { rm() }
  })

  test('texto grande sigue rechazado con su mensaje', async () => {
    mk()
    try {
      const fp = path.join(tmp, 'log.txt')
      const fd = fs.openSync(fp, 'w'); fs.ftruncateSync(fd, 6 * MB); fs.closeSync(fd)
      const res = await setupHandlers()['file-read'](fakeEvent, fp)
      assert.strictEqual(res.ok, false)
      assert.match(res.error, /demasiado grande/)
    } finally { rm() }
  })

  test('una carpeta no se intenta leer', async () => {
    mk()
    try {
      const res = await setupHandlers()['file-read'](fakeEvent, tmp)
      assert.strictEqual(res.ok, false)
      assert.match(res.error, /carpeta/)
    } finally { rm() }
  })
})

describe('pick-file / pick-image registran la elección del diálogo nativo', () => {
  const ELEGIDO = path.join(os.homedir(), 'Documents', 'presupuesto.pdf')

  test('pick-file devuelve la LISTA y registra las rutas para esa ventana', async () => {
    const reg = createDialogPickRegistry()
    const handlers = setupHandlers({
      dialogPicks: reg,
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [ELEGIDO] }) }
    })
    const res = await handlers['pick-file'](fakeEvent)
    assert.deepStrictEqual(res, [ELEGIDO])
    assert.strictEqual(reg.consume(5, ELEGIDO), true)
  })

  test('pick-image también registra', async () => {
    const reg = createDialogPickRegistry()
    const handlers = setupHandlers({
      dialogPicks: reg,
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [ELEGIDO] }) }
    })
    await handlers['pick-image'](fakeEvent)
    assert.strictEqual(reg.consume(5, ELEGIDO), true)
  })

  test('cancelar no registra nada y devuelve []', async () => {
    const reg = createDialogPickRegistry()
    const handlers = setupHandlers({ dialogPicks: reg })
    assert.deepStrictEqual(await handlers['pick-file'](fakeEvent), [])
    assert.strictEqual(reg.size(), 0)
  })

  test('evento sin webContents identificable: no registra (y no revienta)', async () => {
    const reg = createDialogPickRegistry()
    const handlers = setupHandlers({
      dialogPicks: reg,
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [ELEGIDO] }) }
    })
    assert.deepStrictEqual(await handlers['pick-file']({ sender: {} }), [ELEGIDO])
    assert.strictEqual(reg.size(), 0)
  })
})
