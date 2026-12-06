'use strict'

// Integración: lo que el usuario elige en el diálogo nativo (pick-file) se
// puede enviar por WhatsApp desde ESA ventana una vez, aunque esté fuera de
// las raíces permitidas. "Adjuntar" llevaba sin funcionar desde mayo.
// Ningún envío real: el cliente de WhatsApp es un mock que solo apunta.

const { test, describe, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const { registerFilesystemIpc } = require('../main/filesystem-ipc')
const { registerWhatsappIpc } = require('../main/whatsapp-ipc')
const { createDialogPickRegistry } = require('../main/dialog-picked-paths')

describe('Adjuntar de WhatsApp: elección del diálogo → envío permitido una vez', () => {
  let ROOT, FUERA, ELEGIDO, handlers, sendMediaCalls

  beforeEach(() => {
    ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-root-'))
    FUERA = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-fuera-'))
    ELEGIDO = path.join(FUERA, 'presupuesto.pdf')
    fs.writeFileSync(ELEGIDO, 'pdf')
    sendMediaCalls = []
    handlers = {}
    const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn } }
    const dialogPicks = createDialogPickRegistry()
    registerFilesystemIpc({
      ipcMain,
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [ELEGIDO] }) },
      safeIpcHandle: (ch, fn) => ipcMain.handle(ch, fn),
      winFromEvent: () => null,
      assertSafeFsPath: () => {},
      markGraphCacheDirtyByPath: () => {},
      dialogPicks
    })
    registerWhatsappIpc({
      ipcMain,
      dialog: {},
      winFromEvent: () => null,
      getClient: () => ({ sendMedia: async (jid, p, kind) => { sendMediaCalls.push({ jid, p, kind }); return { ok: true } } }),
      getClientLoadError: () => null,
      getReachable: () => true,
      getAllowedFsRoots: () => [ROOT],
      transcribeAudioFile: async () => '',
      buildRuntimeEnv: () => ({}),
      WA_CONFIG_PATH: path.join(ROOT, 'wa-config.json'),
      WA_MEDIA_DIR: ROOT,
      TMP_DIR: ROOT,
      dialogPicks
    })
  })

  afterEach(() => {
    fs.rmSync(ROOT, { recursive: true, force: true })
    fs.rmSync(FUERA, { recursive: true, force: true })
  })

  const win = (id) => ({ sender: { id, send: () => {} } })

  test('sin pasar por el diálogo, fuera de raíces: rechazado (SEC-H6 intacto)', async () => {
    const res = await handlers['whatsapp:send-document'](win(3), '1@s.whatsapp.net', ELEGIDO, '')
    assert.strictEqual(res.ok, false)
    assert.strictEqual(sendMediaCalls.length, 0)
  })

  test('elegido en el diálogo por esa ventana: se envía, y solo una vez', async () => {
    await handlers['pick-file'](win(3))
    const ok = await handlers['whatsapp:send-document'](win(3), '1@s.whatsapp.net', ELEGIDO, '')
    assert.strictEqual(ok.ok, true)
    assert.strictEqual(sendMediaCalls.length, 1)
    const otra = await handlers['whatsapp:send-document'](win(3), '1@s.whatsapp.net', ELEGIDO, '')
    assert.strictEqual(otra.ok, false)
    assert.strictEqual(sendMediaCalls.length, 1)
  })

  test('elegido por OTRA ventana: rechazado', async () => {
    await handlers['pick-file'](win(3))
    const res = await handlers['whatsapp:send-image'](win(4), '1@s.whatsapp.net', ELEGIDO, '')
    assert.strictEqual(res.ok, false)
    assert.strictEqual(sendMediaCalls.length, 0)
  })

  test('send-audio también respeta la elección del diálogo', async () => {
    await handlers['pick-file'](win(9))
    const res = await handlers['whatsapp:send-audio'](win(9), '1@s.whatsapp.net', ELEGIDO, false)
    assert.strictEqual(res.ok, true)
  })
})
