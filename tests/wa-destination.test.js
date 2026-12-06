const { test, describe } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const REPO_ROOT = path.resolve(__dirname, '..')
const { normalizeWaDestination } = require(path.join(REPO_ROOT, 'whatsapp', 'wa-destination.js'))

// Regla madre del runbook: jamás se asume un país. Antes se quitaban los no
// dígitos y listo: «653765305» (local español) salía hacia +65 (Singapur) y
// «0034…» producía «0034…@c.us», un JID que no existe.

const OK = [
  ['+34600100200', '34600100200@s.whatsapp.net'],
  ['+34 600 100 200', '34600100200@s.whatsapp.net'],
  ['+34-600-10-02-00', '34600100200@s.whatsapp.net'],
  ['+1 (650) 536-1212', '16505361212@s.whatsapp.net'],
  ['0034600100200', '34600100200@s.whatsapp.net'],
  ['  +34600100200  ', '34600100200@s.whatsapp.net'],
  ['+12345678', '12345678@s.whatsapp.net'], // 8 dígitos: el mínimo
  ['+123456789012345', '123456789012345@s.whatsapp.net'], // 15: el máximo E.164
  // JID completos: los chats entrantes ya llegan así y NO pueden romperse.
  ['34600100200@s.whatsapp.net', '34600100200@s.whatsapp.net'],
  ['34600100200:12@s.whatsapp.net', '34600100200:12@s.whatsapp.net'],
  ['16505361212@c.us', '16505361212@c.us'],
  ['34692932809-1368036185@g.us', '34692932809-1368036185@g.us'],
  ['120363025246125486@g.us', '120363025246125486@g.us'],
  ['246183784116374@lid', '246183784116374@lid'],
  ['246183784116374:3@lid', '246183784116374:3@lid'],
  ['246183784116374@hosted.lid', '246183784116374@hosted.lid']
]

const KO = [
  ['653765305', 'local sin prefijo'],
  ['34600100200', 'con país pero sin + ni 00: no se adivina'],
  ['600 100 200', 'local con espacios'],
  ['', 'vacío'],
  ['   ', 'solo espacios'],
  [null, 'null'],
  [undefined, 'undefined'],
  [34600100200, 'número JS (sin prefijo)'],
  ['+1234567', '7 dígitos: corto'],
  ['+1234567890123456', '16 dígitos: largo'],
  ['00123', '00 corto'],
  ['+0034600100200', 'el código de país no empieza por 0'],
  ['000034600100200', '00 seguido de 00'],
  ['+34abc600100200', 'letras'],
  ['+34600100200x', 'basura al final'],
  ['++34600100200', 'doble +'],
  // Un JID PN de 9 dígitos NO es rechazable (hay países con 9 dígitos totales,
  // p. ej. +376): el JID ya viene cualificado. Lo que se cierra es construirlo
  // a partir de un número suelto, que era lo que hacía wa-send.
  ['6537653@c.us', 'JID PN de 7 dígitos: por debajo de E.164'],
  ['3460010020012345@s.whatsapp.net', 'JID PN de 16 dígitos'],
  ['0034600100200@c.us', 'el JID inválido que producía wa-send'],
  ['+34600100200@s.whatsapp.net', '+ dentro del JID'],
  ['34600100200@', 'JID sin servidor'],
  ['@s.whatsapp.net', 'JID sin local'],
  ['a@b@s.whatsapp.net', 'dos @'],
  ['status@broadcast', 'servidor no admitido'],
  ['34600100200@example.com', 'servidor inventado'],
  ['34600100200@constructor', 'clave del prototipo como servidor'],
  ['abc@g.us', 'grupo no numérico'],
  ['abc@lid', 'lid no numérico']
]

describe('normalizeWaDestination (canónica)', () => {
  for (const [input, jid] of OK) {
    test(`acepta ${JSON.stringify(input)}`, () => {
      assert.deepStrictEqual(normalizeWaDestination(input), { ok: true, jid })
    })
  }
  for (const [input, why] of KO) {
    test(`rechaza ${JSON.stringify(input)} (${why})`, () => {
      const r = normalizeWaDestination(input)
      assert.strictEqual(r.ok, false)
      assert.ok(!r.jid)
      assert.ok(typeof r.error === 'string' && r.error.length > 10, 'error claro')
    })
  }

  test('el local sin prefijo explica que no se asume país', () => {
    assert.match(normalizeWaDestination('653765305').error, /no se asume ningún país/i)
  })

  test('jamás antepone un país: ningún resultado OK empieza por un código que no viniera en la entrada', () => {
    for (const local of ['653765305', '600100200', '912345678']) {
      assert.strictEqual(normalizeWaDestination(local).ok, false)
    }
  })
})

// El bridge (index.js, ESM) y wa-send.cjs corren desde ~/.claude/whatsapp-bridge/,
// una copia suelta sin acceso al repo: llevan la función DUPLICADA entre
// marcadores. Se extrae el bloque como texto y se evalúa aislado — nunca se
// hace require de wa-send.cjs, que al cargarse lee el token y dispara el envío.
function loadInlineCopy(relFile) {
  const src = fs.readFileSync(path.join(REPO_ROOT, relFile), 'utf-8')
  const m = src.match(/\/\/ >>> wa-destination[^\n]*\n([\s\S]*?)\/\/ <<< wa-destination/)
  assert.ok(m, `${relFile} debe llevar el bloque // >>> wa-destination … // <<< wa-destination`)
  const sandbox = {}
  vm.runInNewContext(`${m[1]}\n;this.normalizeWaDestination = normalizeWaDestination;`, sandbox)
  assert.strictEqual(typeof sandbox.normalizeWaDestination, 'function')
  return sandbox.normalizeWaDestination
}

describe('las copias del bridge se comportan igual que la canónica', () => {
  for (const rel of ['whatsapp-bridge/index.js', 'whatsapp-bridge/wa-send.cjs']) {
    test(rel, () => {
      const copy = loadInlineCopy(rel)
      for (const [input] of [...OK, ...KO]) {
        const a = normalizeWaDestination(input)
        // vm crea objetos de otro realm: se comparan por JSON, no por prototipo.
        const b = JSON.parse(JSON.stringify(copy(input)))
        assert.deepStrictEqual(b, a, `difiere para ${JSON.stringify(input)}`)
      }
    })
  }

  test('wa-send.cjs ya no construye el JID quitando no-dígitos', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'whatsapp-bridge', 'wa-send.cjs'), 'utf-8')
    assert.ok(!/replace\(\/\\D\/g,\s*""\)/.test(src), 'queda el replace(/\\D/g,"") viejo')
    assert.ok(!/\+\s*"@c\.us"/.test(src), 'queda el num+"@c.us" viejo')
  })

  test('el toJid del bridge pasa por la normalización', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'whatsapp-bridge', 'index.js'), 'utf-8')
    const m = src.match(/function toJid\(to\) \{([\s\S]*?)\n\}/)
    assert.ok(m, 'toJid existe')
    assert.match(m[1], /normalizeWaDestination\(/)
    assert.ok(!/`\$\{to\}@s\.whatsapp\.net`/.test(m[1]), 'queda el atajo viejo que añadía @s.whatsapp.net a cualquier cosa')
  })
})

describe('numberToJid del cliente usa la misma regla', () => {
  const wa = require(path.join(REPO_ROOT, 'whatsapp', 'whatsapp-client.js'))
  const { numberToJid } = wa.__private || {}

  test('JID entrante pasa tal cual', () => {
    assert.strictEqual(numberToJid('246183784116374@lid'), '246183784116374@lid')
    assert.strictEqual(numberToJid('34692932809-1368036185@g.us'), '34692932809-1368036185@g.us')
  })

  test('internacional explícito → JID', () => {
    assert.strictEqual(numberToJid('+34600100200'), '34600100200@s.whatsapp.net')
  })

  test('local ambiguo → vacío (los llamadores lo convierten en error, nunca en envío)', () => {
    assert.strictEqual(numberToJid('653765305'), '')
    assert.strictEqual(numberToJid('0034600100200@c.us'), '')
  })
})
