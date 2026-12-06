'use strict'

// Decisiones puras del panel de WhatsApp (script de renderer). El panel se
// carga con require: sin window/document no monta nada y solo exporta esto.
//
// Hallazgos que cubren:
//  - "Adjuntar" no hacía nada desde mayo: pick-file devuelve una LISTA y el
//    panel esperaba cadena u objeto → ruta undefined, salida muda.
//  - El cajón oculto de la ventana principal pitaba por cada mensaje (también
//    los propios y las respuestas del bot) y pedía chats cada 15 s.

const { test, describe } = require('node:test')
const assert = require('node:assert')

const {
  pickedFilePath,
  shouldBeepForMessage,
  shouldPollChats
} = require('../whatsapp/whatsapp-panel.js')

describe('pickedFilePath', () => {
  test('la lista de pick-file da su primer elemento', () => {
    assert.strictEqual(pickedFilePath(['/Users/x/Documents/a.pdf', '/b.png']), '/Users/x/Documents/a.pdf')
  })

  test('lista vacía (cancelar) → null', () => {
    assert.strictEqual(pickedFilePath([]), null)
  })

  test('compat: cadena u objeto con path/filePath', () => {
    assert.strictEqual(pickedFilePath('/a.txt'), '/a.txt')
    assert.strictEqual(pickedFilePath({ path: '/b.txt' }), '/b.txt')
    assert.strictEqual(pickedFilePath({ filePath: '/c.txt' }), '/c.txt')
  })

  test('basura → null', () => {
    assert.strictEqual(pickedFilePath(null), null)
    assert.strictEqual(pickedFilePath(undefined), null)
    assert.strictEqual(pickedFilePath(''), null)
    assert.strictEqual(pickedFilePath([null]), null)
    assert.strictEqual(pickedFilePath([42]), null)
    assert.strictEqual(pickedFilePath({}), null)
  })
})

describe('shouldBeepForMessage', () => {
  test('nunca por mensajes propios ni respuestas del bot (fromMe)', () => {
    for (const standalone of [true, false]) {
      for (const panelVisible of [true, false]) {
        for (const windowFocused of [true, false]) {
          assert.strictEqual(
            shouldBeepForMessage({ fromMe: true, standalone, panelVisible, windowFocused }),
            false,
            JSON.stringify({ standalone, panelVisible, windowFocused })
          )
        }
      }
    }
  })

  test('ventana principal con el cajón oculto: no pita (avisa la ventana aparte)', () => {
    assert.strictEqual(shouldBeepForMessage({ fromMe: false, standalone: false, panelVisible: false, windowFocused: false }), false)
    assert.strictEqual(shouldBeepForMessage({ fromMe: false, standalone: false, panelVisible: false, windowFocused: true }), false)
  })

  test('ventana aparte: pita si no tiene el foco', () => {
    assert.strictEqual(shouldBeepForMessage({ fromMe: false, standalone: true, panelVisible: true, windowFocused: false }), true)
  })

  test('ventana aparte con foco: no pita (ya lo estás viendo)', () => {
    assert.strictEqual(shouldBeepForMessage({ fromMe: false, standalone: true, panelVisible: true, windowFocused: true }), false)
  })

  test('cajón visible en la principal (fallback sin ventana aparte): pita solo sin foco', () => {
    assert.strictEqual(shouldBeepForMessage({ fromMe: false, standalone: false, panelVisible: true, windowFocused: false }), true)
    assert.strictEqual(shouldBeepForMessage({ fromMe: false, standalone: false, panelVisible: true, windowFocused: true }), false)
  })

  test('sin argumentos no pita', () => {
    assert.strictEqual(shouldBeepForMessage(), false)
  })
})

describe('shouldPollChats', () => {
  test('ventana aparte: siempre sondea', () => {
    assert.strictEqual(shouldPollChats({ standalone: true, panelVisible: false }), true)
    assert.strictEqual(shouldPollChats({ standalone: true, panelVisible: true }), true)
  })

  test('ventana principal: solo con el cajón visible', () => {
    assert.strictEqual(shouldPollChats({ standalone: false, panelVisible: false }), false)
    assert.strictEqual(shouldPollChats({ standalone: false, panelVisible: true }), true)
  })

  test('sin argumentos: no sondea', () => {
    assert.strictEqual(shouldPollChats(), false)
  })
})
