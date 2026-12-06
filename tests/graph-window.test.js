'use strict'

// Ventana del grafo, sobre el preload y el renderer REALES cargados en vm:
//  1. Clic derecho → "Abrir" llamaba a window.api.fileRead, que el preload de
//     esta ventana nunca expuso: el modal se quedaba en "Cargando…" para siempre.
//  2. El preload pedía el grafo con `null`, así que main calculaba el de la
//     carpeta de la ventana ACTIVA e ignoraba la de esta ventana; y el plan B
//     del renderer (window.api.fetchGraph) tampoco existía.

const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const PRELOAD_SRC = fs.readFileSync(path.join(ROOT, 'graph-window-preload.js'), 'utf8')
const RENDERER_SRC = fs.readFileSync(path.join(ROOT, 'graph-window-renderer.js'), 'utf8')

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)) }

function loadPreload(handlers) {
  const exposed = {}
  const invokes = []
  const electron = {
    contextBridge: { exposeInMainWorld: (key, value) => { exposed[key] = value } },
    ipcRenderer: {
      invoke: async (channel, arg) => {
        invokes.push({ channel, arg })
        const h = handlers[channel]
        return h ? h(arg) : undefined
      },
      send() {}
    }
  }
  const ctx = { require: (m) => { if (m !== 'electron') throw new Error(`require inesperado: ${m}`); return electron } }
  vm.createContext(ctx)
  vm.runInContext(PRELOAD_SRC, ctx, { filename: 'graph-window-preload.js' })
  return { api: exposed.api, invokes }
}

describe('graph-window-preload', () => {
  test('no expone fileRead/fileWrite: "Abrir" va por el visor (menos superficie)', () => {
    const { api } = loadPreload({})
    assert.equal(api.fileRead, undefined)
    assert.equal(api.fileWrite, undefined)
    assert.equal(typeof api.openViewerWindow, 'function')
    assert.equal(typeof api.fetchGraph, 'function')
  })

  test('openViewerWindow usa el canal viewer-open con la ruta', async () => {
    const { api, invokes } = loadPreload({ 'viewer-open': () => ({ ok: true }) })
    const res = await api.openViewerWindow('/B/src/a.js')
    assert.deepEqual(res, { ok: true })
    // JSON: el objeto nace en otro realm (vm) y deepEqual estricto compara prototipos.
    assert.equal(JSON.stringify(invokes.map((i) => [i.channel, i.arg])), JSON.stringify([['viewer-open', { path: '/B/src/a.js' }]]))
  })

  test('getGraphWindowData devuelve los datos iniciales sin calcular el grafo con null', async () => {
    const { api, invokes } = loadPreload({
      'graph-window:get-data': () => ({ nodes: [], edges: [], dirs: [], cwd: '/B', selfFetch: true })
    })
    const data = await api.getGraphWindowData()
    assert.equal(data.cwd, '/B')
    assert.ok(!invokes.some((i) => i.channel === 'graph-window:fetch-graph'))
  })

  test('fetchGraph calcula la carpeta de ESTA ventana aunque otra ventana de grafo pise los datos de main', async () => {
    let shared = { nodes: [], edges: [], dirs: [], cwd: '/B', selfFetch: true }
    const { api, invokes } = loadPreload({
      'graph-window:get-data': () => shared,
      'graph-window:fetch-graph': (root) => ({ ok: true, nodes: [], edges: [], dirs: [], cwd: root })
    })
    await api.getGraphWindowData()
    shared = { nodes: [], cwd: '/OTRA' } // se abrió otra ventana de grafo
    const fetched = await api.fetchGraph()
    assert.equal(fetched.cwd, '/B')
    assert.deepEqual(invokes.filter((i) => i.channel === 'graph-window:fetch-graph').map((i) => i.arg), ['/B'])
  })
})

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
    this.listeners = {}
    this.classList = new FakeClassList()
    this.textContent = ''
    this.title = ''
    this.style = {}
    this.disabled = false
    this.value = ''
    this.className = ''
  }
  set innerHTML(_v) { this.children = [] }
  appendChild(c) { this.children.push(c); return c }
  append(...cs) { cs.forEach((c) => this.children.push(c)) }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  removeEventListener() {}
  contains(x) { return x === this || this.children.includes(x) }
  getBoundingClientRect() { return { width: 100, height: 40 } }
  remove() {}
  setAttribute() {}
  fire(type) {
    return Promise.all((this.listeners[type] || []).map((fn) => fn({ stopPropagation() {}, preventDefault() {} })))
  }
}

function loadRenderer({ initial, fetchGraph, openViewerWindow }) {
  const byId = new Map()
  const document = {
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, new FakeEl('div'))
      return byId.get(id)
    },
    querySelector() { return new FakeEl('div') },
    createElement(tag) { return new FakeEl(tag) },
    addEventListener() {},
    removeEventListener() {}
  }
  const calls = { viewer: [], fetch: 0 }
  const store = new Map()
  const win = {
    document,
    console: { log() {}, warn() {}, error() {} },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    setTimeout: (fn) => { fn(); return 0 },
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    GraphRenderer: { init: () => ({ destroy() {}, setForces() {} }) },
    api: {
      closeWindow() {},
      getGraphWindowData: async () => (typeof initial === 'function' ? initial() : initial),
      fetchGraph: async () => { calls.fetch++; return fetchGraph ? fetchGraph() : { ok: false, error: 'sin grafo' } },
      openViewerWindow: async (p) => { calls.viewer.push(p); return openViewerWindow ? openViewerWindow(p) : { ok: true } }
    }
  }
  win.window = win
  vm.createContext(win)
  vm.runInContext(RENDERER_SRC, win, { filename: 'graph-window-renderer.js' })
  const el = (id) => document.getElementById(id)
  async function clickAbrir(node) {
    win.showGraphContextMenu(node, 10, 10)
    const item = el('graph-context-menu').children.find((c) => c.textContent === 'Abrir')
    assert.ok(item, 'el menú debe ofrecer "Abrir"')
    await item.fire('click')
    await flush()
  }
  return { win, el, calls, clickAbrir }
}

const SELF_FETCH = { nodes: [], edges: [], dirs: [], cwd: '/B', selfFetch: true }
const NODE = { id: '/B/src/a.js', path: '/B/src/a.js', label: 'a.js', type: 'file' }

describe('graph-window-renderer', () => {
  test('ventana selfFetch: calcula el grafo por fetchGraph y si falla lo dice', async () => {
    const h = loadRenderer({ initial: SELF_FETCH, fetchGraph: () => ({ ok: false, error: 'La ruta no existe: /B' }) })
    await flush()
    assert.equal(h.calls.fetch, 1)
    assert.match(h.el('loading').textContent, /La ruta no existe: \/B/)
  })

  test('si getGraphWindowData revienta, se ve el error (no "Cargando grafo…" eterno)', async () => {
    const h = loadRenderer({ initial: () => { throw new Error('IPC caído') } })
    await flush()
    assert.match(h.el('loading').textContent, /IPC caído/)
  })

  test('"Abrir" abre el fichero en el visor y no deja ningún modal colgado', async () => {
    const h = loadRenderer({ initial: SELF_FETCH })
    await flush()
    h.el('graph-file-modal').classList.add('hidden') // como en graph-window.html
    await h.clickAbrir(NODE)
    assert.deepEqual(h.calls.viewer, ['/B/src/a.js'])
    assert.ok(h.el('graph-file-modal').classList.contains('hidden'), 'si el visor abre, no hay modal')
    assert.notEqual(h.el('graph-file-modal-textarea').value, 'Cargando…')
  })

  test('"Abrir" con el visor rechazando la ruta: el modal muestra el error', async () => {
    const h = loadRenderer({ initial: SELF_FETCH, openViewerWindow: () => ({ ok: false, error: 'Path not allowed' }) })
    await flush()
    h.el('graph-file-modal').classList.add('hidden')
    await h.clickAbrir(NODE)
    assert.ok(!h.el('graph-file-modal').classList.contains('hidden'), 'el modal debe verse')
    assert.match(h.el('graph-file-modal-notice').textContent, /Path not allowed/)
    assert.ok(!h.el('graph-file-modal-notice').classList.contains('hidden'))
    assert.notEqual(h.el('graph-file-modal-textarea').value, 'Cargando…')
  })

  test('"Abrir" con el IPC lanzando: también se muestra el error', async () => {
    const h = loadRenderer({ initial: SELF_FETCH, openViewerWindow: () => { throw new Error('canal roto') } })
    await flush()
    h.el('graph-file-modal').classList.add('hidden')
    await h.clickAbrir(NODE)
    assert.ok(!h.el('graph-file-modal').classList.contains('hidden'))
    assert.match(h.el('graph-file-modal-notice').textContent, /canal roto/)
  })
})
