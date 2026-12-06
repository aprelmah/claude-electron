'use strict'

// Carreras del picker de arranque, probadas sobre el project-picker.js REAL
// (cargado en un vm con un DOM mínimo), no sobre una copia de su lógica:
//  1. Pulsar Codex mientras carga la lista de Claude mezclaba filas de los dos
//     CLIs, y una fila de Claude se resumía con state.cli = codex.
//  2. Un doble clic en una fila (o dos en "Nueva sesión") lanzaba dos spawns
//     mientras el primero preparaba el worktree.

const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const SRC = fs.readFileSync(path.join(__dirname, '..', 'project-picker.js'), 'utf8')

class FakeClassList {
  constructor() { this.set = new Set() }
  add(...c) { c.forEach((x) => this.set.add(x)) }
  remove(...c) { c.forEach((x) => this.set.delete(x)) }
  contains(c) { return this.set.has(c) }
  toggle(c, force) {
    const on = force === undefined ? !this.set.has(c) : Boolean(force)
    if (on) this.set.add(c); else this.set.delete(c)
    return on
  }
}

class FakeEl {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase()
    this.children = []
    this.parent = null
    this.listeners = {}
    this.attrs = {}
    this.classList = new FakeClassList()
    this.textContent = ''
    this.title = ''
    this.style = {}
    this.disabled = false
    this.checked = false
    this.value = ''
  }
  set className(v) { this.classList = new FakeClassList(); String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c)) }
  set innerHTML(_v) { for (const c of this.children) c.parent = null; this.children = [] }
  appendChild(c) { c.parent = this; this.children.push(c); return c }
  remove() {
    if (!this.parent) return
    this.parent.children = this.parent.children.filter((x) => x !== this)
    this.parent = null
  }
  setAttribute(k, v) { this.attrs[k] = String(v) }
  getAttribute(k) { return this.attrs[k] }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  closest() { return null }
  click() {
    if (this.disabled) return
    for (const fn of this.listeners.click || []) fn({ stopPropagation() {}, preventDefault() {} })
  }
}

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const flush = () => new Promise((r) => setImmediate(r))

function loadPicker({ listSessions } = {}) {
  const byId = new Map()
  const document = {
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, new FakeEl('div'))
      return byId.get(id)
    },
    querySelector() { return null },
    createElement(tag) { return new FakeEl(tag) }
  }
  const listCalls = []
  const win = {
    document,
    navigator: { platform: 'MacIntel' },
    console: { error() {}, log() {}, warn() {} },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    addEventListener() {},
    dispatchEvent() {},
    api: {
      recentCwds: { list: async () => [], push: async () => {}, remove: async () => {} },
      kbPrefs: { get: async () => false, set: async () => {} },
      lastContext: { mostRecent: async () => null },
      listSessions: (cwd, cli) => {
        listCalls.push({ cwd, cli })
        return listSessions ? listSessions(cwd, cli) : Promise.resolve([])
      }
    }
  }
  win.window = win
  vm.createContext(win)
  vm.runInContext(SRC, win, { filename: 'project-picker.js' })
  const el = (id) => document.getElementById(id)
  return { win, el, listCalls }
}

// Filas de sesión pintadas (sin el "Ver más").
function rowPreviews(h) {
  return h.el('picker-sessions-list').children
    .filter((li) => !li.classList.contains('picker-load-more'))
    .map((li) => li.children[0].textContent)
}

async function openOnSessions(h, onSpawn) {
  await h.win.ProjectPicker.start({ onSpawn })
  h.win.ProjectPicker.showSession('/proj')
  await flush()
}

describe('project-picker: listas de Claude y Codex no se mezclan', () => {
  for (const order of ['claude-primero', 'codex-primero']) {
    test(`pulsar Codex mientras carga Claude solo pinta Codex (${order})`, async () => {
      const pending = {}
      const h = loadPicker({ listSessions: (_cwd, cli) => { pending[cli] = deferred(); return pending[cli].promise } })
      await openOnSessions(h, async () => {})
      assert.deepEqual(h.listCalls.map((c) => c.cli), ['claude'])

      h.el('btn-cli-codex').click()
      assert.deepEqual(h.listCalls.map((c) => c.cli), ['claude', 'codex'])

      const claudeRows = [{ id: 'c1', preview: 'de claude' }]
      const codexRows = [{ id: 'x1', preview: 'de codex' }]
      if (order === 'claude-primero') {
        pending.claude.resolve(claudeRows); await flush()
        assert.equal(h.el('picker-sessions-loading').classList.contains('hidden'), false,
          'la respuesta vieja no apaga el "Cargando" de la vigente')
        pending.codex.resolve(codexRows); await flush()
      } else {
        pending.codex.resolve(codexRows); await flush()
        pending.claude.resolve(claudeRows); await flush()
      }
      assert.deepEqual(rowPreviews(h), ['de codex'])
      assert.equal(h.el('picker-sessions-empty').classList.contains('hidden'), true)
    })
  }

  test('ninguna fila de Claude se resume como codex', async () => {
    const pending = {}
    const spawns = []
    const h = loadPicker({ listSessions: (_cwd, cli) => { pending[cli] = deferred(); return pending[cli].promise } })
    // Copia a un objeto de este realm: el del vm tiene otro prototipo.
    await openOnSessions(h, async (a) => { spawns.push({ cwd: a.cwd, cli: a.cli, sessionId: a.sessionId }) })
    h.el('btn-cli-codex').click()
    pending.codex.resolve([{ id: 'x1', preview: 'de codex' }]); await flush()
    pending.claude.resolve([{ id: 'c1', preview: 'de claude' }]); await flush()

    for (const li of h.el('picker-sessions-list').children) { li.click(); await flush() }
    assert.deepEqual(spawns, [{ cwd: '/proj', cli: 'codex', sessionId: 'x1' }])
  })

  test('una respuesta vieja vacía no pinta "sin sesiones" encima de la vigente', async () => {
    const pending = {}
    const h = loadPicker({ listSessions: (_cwd, cli) => { pending[cli] = deferred(); return pending[cli].promise } })
    await openOnSessions(h, async () => {})
    h.el('btn-cli-codex').click()
    pending.codex.resolve([{ id: 'x1', preview: 'de codex' }]); await flush()
    pending.claude.resolve([]); await flush()
    assert.deepEqual(rowPreviews(h), ['de codex'])
    assert.equal(h.el('picker-sessions-empty').classList.contains('hidden'), true)
  })
})

describe('project-picker: un spawn a la vez', () => {
  const rows = [{ id: 's1', preview: 'una' }, { id: 's2', preview: 'otra' }]

  test('doble clic en una fila lanza UN spawn', async () => {
    const gate = deferred()
    let calls = 0
    const h = loadPicker({ listSessions: async () => rows })
    await openOnSessions(h, () => { calls++; return gate.promise })
    const li = h.el('picker-sessions-list').children[0]
    li.click()
    li.click()
    h.el('picker-sessions-list').children[1].click()
    await flush()
    assert.equal(calls, 1)
    gate.resolve()
    await flush()
    assert.equal(h.el('project-picker-overlay').classList.contains('hidden'), true)
  })

  test('"Nueva sesión" dos veces lanza UN spawn y el botón queda deshabilitado mientras', async () => {
    const gate = deferred()
    let calls = 0
    const h = loadPicker({ listSessions: async () => rows })
    await openOnSessions(h, () => { calls++; return gate.promise })
    const btn = h.el('btn-picker-new-session')
    btn.click()
    assert.equal(btn.disabled, true)
    assert.equal(h.el('project-picker-overlay').getAttribute('aria-busy'), 'true')
    btn.disabled = false // simula un clic que se cuela igual (teclado, evento ya en cola)
    btn.click()
    await flush()
    assert.equal(calls, 1)
    gate.resolve()
    await flush()
    assert.equal(btn.disabled, false)
    assert.equal(h.el('project-picker-overlay').getAttribute('aria-busy'), 'false')
  })

  test('si el spawn falla se libera y se puede reintentar', async () => {
    const gates = []
    const h = loadPicker({ listSessions: async () => rows })
    await openOnSessions(h, () => { const d = deferred(); gates.push(d); return d.promise })
    const li = h.el('picker-sessions-list').children[0]
    li.click()
    gates[0].reject(new Error('worktree falló'))
    await flush()
    assert.equal(h.el('project-picker-overlay').classList.contains('hidden'), false, 'el picker sigue abierto')
    li.click()
    await flush()
    assert.equal(gates.length, 2, 'tras el fallo el siguiente clic vuelve a lanzar')
  })
})
