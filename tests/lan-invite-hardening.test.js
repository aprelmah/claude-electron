'use strict'

// Una invitación (enlace de cliente) es la ÚNICA llave que sale a internet.
// Hasta 2026-12 le daba raíces legacy = [cwd, $HOME]: con fs:read se leía el
// config.json con el Bearer permanente y se rompía el invariante "solo invites,
// nunca credencial persistente". Un invitado ve SU carpeta y nada más.

const test = require('node:test')
const assert = require('node:assert')
const os = require('os')
const path = require('path')
const { resolveLanAllowedRoots } = require('../main/lan-helpers')

const CWD = path.join(os.tmpdir(), 'proyecto-cliente')

test('invitado: solo la carpeta invitada, jamás $HOME', () => {
  const roots = resolveLanAllowedRoots({ hasValidInvite: true, cwd: CWD, enterpriseRoots: undefined })
  assert.deepStrictEqual(roots, [path.resolve(CWD)])
  assert.ok(!roots.includes(path.resolve(os.homedir())))
})

test('invitado con política de empresa: sigue siendo solo su carpeta', () => {
  const roots = resolveLanAllowedRoots({ hasValidInvite: true, cwd: CWD, enterpriseRoots: [os.homedir(), '/'] })
  assert.deepStrictEqual(roots, [path.resolve(CWD)])
})

test('invitado sin cwd: ninguna raíz (nunca cae a $HOME)', () => {
  assert.deepStrictEqual(resolveLanAllowedRoots({ hasValidInvite: true, cwd: '', enterpriseRoots: undefined }), [])
})

test('operador con Bearer: sin cambios (cwd + $HOME legacy)', () => {
  const roots = resolveLanAllowedRoots({ hasValidInvite: false, cwd: CWD, enterpriseRoots: undefined })
  assert.deepStrictEqual(roots, [path.resolve(CWD), path.resolve(os.homedir())])
})

test('operador con política de empresa: las raíces de la política, tal cual', () => {
  assert.deepStrictEqual(resolveLanAllowedRoots({ hasValidInvite: false, cwd: CWD, enterpriseRoots: ['/a', '/b'] }), ['/a', '/b'])
  assert.deepStrictEqual(resolveLanAllowedRoots({ hasValidInvite: false, cwd: CWD, enterpriseRoots: [] }), [])
})

test('main.js usa la función, no la mezcla de antes', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
  assert.ok(src.includes('allowedRoots: resolveLanAllowedRoots({'), 'main.js debe decidir las raíces con resolveLanAllowedRoots')
})

// El claude de un cliente invitado arranca con --restricted: el MODELO no
// ejecuta comandos ni sale del cwd, y no hereda los settings/hooks del dueño
// (que llevan bypassPermissions). Medido 2026-12-06: --restricted NO cierra el
// "!cmd" que teclea el propio usuario — eso exige sandbox del SO.
const { buildLanCliArgs } = require('../main/lan-helpers')

test('cliente invitado con claude: --restricted', () => {
  const args = buildLanCliArgs('claude', { model: 'sonnet', restricted: true })
  assert.ok(args.includes('--restricted'))
  assert.deepStrictEqual(args.slice(0, 2), ['--model', 'sonnet'])
})

test('operador: claude sin --restricted (no cambia su sesión)', () => {
  assert.ok(!buildLanCliArgs('claude', { model: 'sonnet' }).includes('--restricted'))
})

test('codex no recibe un flag de claude', () => {
  assert.ok(!buildLanCliArgs('codex', { restricted: true }).includes('--restricted'))
})

test('main.js pide --restricted cuando hay invitación válida', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
  assert.ok(/buildLanCliArgs\(cli, \{[^}]*restricted: hasValidInvite/.test(src), 'el spawn LAN debe pasar restricted: hasValidInvite')
})
