'use strict'

// Registro de rutas elegidas por el usuario en el diálogo NATIVO de abrir.
// El hallazgo: "Adjuntar" en WhatsApp rechazaba cualquier fichero fuera de las
// raíces permitidas (p. ej. ~/Documents) aunque el usuario lo acabara de elegir.
// La puerta nueva acepta esa ruta, pero solo si salió del diálogo, para esa
// misma ventana, una vez y durante poco tiempo.

const { test, describe } = require('node:test')
const assert = require('node:assert')
const os = require('os')
const path = require('path')

const {
  createDialogPickRegistry,
  isMediaInputAllowed,
  sharedDialogPicks,
  DIALOG_PICK_TTL_MS
} = require('../main/dialog-picked-paths')

const DOC = path.join(os.homedir(), 'Documents', 'factura.pdf')

function clock(start = 1_000_000) {
  let t = start
  return { now: () => t, advance: (ms) => { t += ms } }
}

describe('createDialogPickRegistry', () => {
  test('una ruta elegida en el diálogo se consume UNA vez para esa ventana', () => {
    const reg = createDialogPickRegistry()
    reg.record(7, [DOC])
    assert.strictEqual(reg.consume(7, DOC), true)
    assert.strictEqual(reg.consume(7, DOC), false, 'de un solo uso')
  })

  test('otra ventana (otro webContents) no puede usar la elección ajena', () => {
    const reg = createDialogPickRegistry()
    reg.record(7, [DOC])
    assert.strictEqual(reg.consume(8, DOC), false)
    assert.strictEqual(reg.consume(7, DOC), true, 'la dueña sigue pudiendo')
  })

  test('caduca: pasado el TTL ya no vale', () => {
    const c = clock()
    const reg = createDialogPickRegistry({ now: c.now, ttlMs: 1000 })
    reg.record(1, [DOC])
    c.advance(1001)
    assert.strictEqual(reg.consume(1, DOC), false)
  })

  test('dentro del TTL vale', () => {
    const c = clock()
    const reg = createDialogPickRegistry({ now: c.now, ttlMs: 1000 })
    reg.record(1, [DOC])
    c.advance(999)
    assert.strictEqual(reg.consume(1, DOC), true)
  })

  test('el TTL por defecto es de 10 minutos', () => {
    assert.strictEqual(DIALOG_PICK_TTL_MS, 10 * 60 * 1000)
  })

  test('una ruta que nunca salió del diálogo no vale', () => {
    const reg = createDialogPickRegistry()
    reg.record(1, [DOC])
    assert.strictEqual(reg.consume(1, path.join(os.homedir(), 'Documents', 'otra.pdf')), false)
  })

  test('compara normalizado: "a/./b" es la misma ruta que "a/b"', () => {
    const reg = createDialogPickRegistry()
    reg.record(1, [DOC])
    const rara = path.join(os.homedir(), 'Documents', '.', 'factura.pdf').replace('/factura', '/./factura')
    assert.strictEqual(reg.consume(1, rara), true)
  })

  test('rutas relativas o basura no se registran ni se aceptan', () => {
    const reg = createDialogPickRegistry()
    reg.record(1, ['relativa.txt', '', null, 42, 'con\0nul'])
    assert.strictEqual(reg.size(), 0)
    assert.strictEqual(reg.consume(1, 'relativa.txt'), false)
    assert.strictEqual(reg.consume(1, null), false)
  })

  test('sin dueño identificable no se registra nada', () => {
    const reg = createDialogPickRegistry()
    reg.record(null, [DOC])
    reg.record(undefined, [DOC])
    assert.strictEqual(reg.size(), 0)
  })

  test('las caducadas se podan al registrar (no crece sin fin)', () => {
    const c = clock()
    const reg = createDialogPickRegistry({ now: c.now, ttlMs: 1000 })
    reg.record(1, [DOC])
    reg.record(2, ['/tmp/a.txt'])
    c.advance(2000)
    reg.record(3, ['/tmp/b.txt'])
    assert.strictEqual(reg.size(), 1)
  })

  test('volver a elegir el mismo fichero renueva el plazo', () => {
    const c = clock()
    const reg = createDialogPickRegistry({ now: c.now, ttlMs: 1000 })
    reg.record(1, [DOC])
    c.advance(800)
    reg.record(1, [DOC])
    c.advance(800)
    assert.strictEqual(reg.consume(1, DOC), true)
  })

  test('sharedDialogPicks es un registro listo para compartir entre módulos de main', () => {
    assert.strictEqual(typeof sharedDialogPicks.record, 'function')
    assert.strictEqual(typeof sharedDialogPicks.consume, 'function')
  })
})

describe('isMediaInputAllowed', () => {
  const ROOT = path.join(os.tmpdir(), 'wa-root')

  test('data: URL inline vale siempre (no toca el FS)', () => {
    assert.strictEqual(isMediaInputAllowed('data:image/png;base64,AAAA', { allowedRoots: [] }), true)
  })

  test('ruta dentro de las raíces permitidas vale sin diálogo', () => {
    assert.strictEqual(isMediaInputAllowed(path.join(ROOT, 'x.png'), { allowedRoots: [ROOT] }), true)
  })

  test('ruta fuera de raíces y sin diálogo: rechazada (la defensa SEC-H6 sigue)', () => {
    const reg = createDialogPickRegistry()
    assert.strictEqual(isMediaInputAllowed(DOC, { allowedRoots: [ROOT], ownerId: 1, registry: reg }), false)
  })

  test('ruta fuera de raíces RECIÉN elegida en el diálogo por esa ventana: aceptada una vez', () => {
    const reg = createDialogPickRegistry()
    reg.record(1, [DOC])
    const opts = { allowedRoots: [ROOT], ownerId: 1, registry: reg }
    assert.strictEqual(isMediaInputAllowed(DOC, opts), true)
    assert.strictEqual(isMediaInputAllowed(DOC, opts), false, 'consumida')
  })

  test('la elección de OTRA ventana no abre la puerta', () => {
    const reg = createDialogPickRegistry()
    reg.record(1, [DOC])
    assert.strictEqual(isMediaInputAllowed(DOC, { allowedRoots: [ROOT], ownerId: 2, registry: reg }), false)
  })

  test('~/.ssh sigue vetado aunque salga del diálogo (las raíces prohibidas mandan)', () => {
    const key = path.join(os.homedir(), '.ssh', 'id_rsa')
    const reg = createDialogPickRegistry()
    reg.record(1, [key])
    assert.strictEqual(isMediaInputAllowed(key, { allowedRoots: [ROOT], ownerId: 1, registry: reg }), false)
  })

  test('entrada no-string o vacía: rechazada', () => {
    assert.strictEqual(isMediaInputAllowed('', { allowedRoots: [ROOT] }), false)
    assert.strictEqual(isMediaInputAllowed(null, { allowedRoots: [ROOT] }), false)
    assert.strictEqual(isMediaInputAllowed({ path: DOC }, { allowedRoots: [ROOT] }), false)
  })

  test('sin registro ni dueño se comporta como el chequeo antiguo', () => {
    assert.strictEqual(isMediaInputAllowed(DOC, { allowedRoots: [ROOT] }), false)
  })
})
