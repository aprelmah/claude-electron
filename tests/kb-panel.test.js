'use strict'

// kb-panel.js REAL (cargado en un vm con un DOM mínimo), no una copia de su
// lógica. Cubre tres fallos del panel 📚 que la suite no veía porque el
// script vive en el renderer:
//  1. Tras cambiar de proyecto, "Aplicar a sesión", activar/desactivar y
//     guardar seguían operando sobre el proyecto ANTERIOR.
//  2. Un doble clic en el micro abría dos grabaciones; la primera quedaba
//     huérfana con el indicador de micro de macOS encendido.
//  3. Ir a Chat y volver tiraba el borrador sin preguntar, y una ficha que no
//     se podía leer se abría vacía y guardable.

const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const SRC = fs.readFileSync(path.join(ROOT, 'kb-panel.js'), 'utf8')
const TABS_SRC = fs.readFileSync(path.join(ROOT, 'kb-tabs-state.js'), 'utf8')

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
    this.attrs = {}
    this.dataset = {}
    this.classList = new FakeClassList()
    this.textContent = ''
    this.title = ''
    this.style = {}
    this.disabled = false
    this.checked = false
    this.value = ''
  }
  set className(v) { this.classList = new FakeClassList(); String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c)) }
  set innerHTML(_v) { this.children = [] }
  appendChild(c) { this.children.push(c); return c }
  append(...cs) { cs.forEach((c) => this.children.push(c)) }
  setAttribute(k, v) { this.attrs[k] = String(v) }
  getAttribute(k) { return this.attrs[k] }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  dispatchEvent(ev) { this.fire(ev.type, ev); return true }
  focus() {}
  scrollIntoView() {}
  fire(type, ev = {}) {
    const e = { stopPropagation() {}, preventDefault() {}, ...ev }
    return Promise.all((this.listeners[type] || []).map((fn) => fn(e)))
  }
  // Como en el DOM real: un botón deshabilitado no dispara click.
  click() { return this.disabled ? Promise.resolve() : this.fire('click') }
}

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)) }

function fakeStream() {
  const tracks = [{ stopped: false, stop() { this.stopped = true } }]
  return { tracks, getTracks: () => tracks }
}

// Proyectos de juguete: cada cwd con sus casos y fichas.
const PROJECTS = {
  '/A': {
    entries: [{ num: 1, title: 'Caso A1', body: 'resolución A1' }, { num: 2, title: 'Caso A2', body: 'resolución A2' }],
    fichas: [{ relPath: 'kb/fichas/a.md', name: 'a', active: true, size: 10 }]
  },
  '/B': {
    entries: [{ num: 1, title: 'Caso B1', body: 'resolución B1' }],
    fichas: [{ relPath: 'kb/fichas/b.md', name: 'b', active: true, size: 10 }]
  }
}

function loadPanel({ readFicha, getUserMedia, confirmAnswer = true } = {}) {
  const byId = new Map()
  const document = {
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, new FakeEl('div'))
      return byId.get(id)
    },
    createElement(tag) { return new FakeEl(tag) }
  }
  const calls = { list: [], apply: [], toggle: [], update: [], add: [], write: [], read: [], gum: 0, confirms: [] }
  const recorders = []
  const winListeners = {}
  let projectCwd = '/A'
  const win = {
    document,
    console: { error() {}, log() {}, warn() {} },
    setTimeout: () => 0,
    clearTimeout() {},
    Event: class { constructor(type) { this.type = type } },
    Blob: class { constructor(parts) { this.size = parts.reduce((n, p) => n + (p.size || 0), 0) } arrayBuffer() { return Promise.resolve(new ArrayBuffer(0)) } },
    MediaRecorder: class {
      constructor(stream) { this.stream = stream; this.started = false; this.stopped = false; recorders.push(this) }
      start() { this.started = true }
      stop() { this.stopped = true; queueMicrotask(() => this.onstop && this.onstop()) }
    },
    navigator: {
      mediaDevices: {
        getUserMedia: () => { calls.gum++; return getUserMedia ? getUserMedia() : Promise.resolve(fakeStream()) }
      }
    },
    alert() {},
    confirm: (msg) => { calls.confirms.push(msg); return typeof confirmAnswer === 'function' ? confirmAnswer(msg) : confirmAnswer },
    escapeHtml: (s) => String(s),
    addEventListener(type, fn) { (winListeners[type] ||= []).push(fn) },
    dispatchEvent(ev) { for (const fn of winListeners[ev.type] || []) fn(ev) },
    __resolveProjectCwd: async () => projectCwd,
    api: {
      kbPrefs: { get: async () => true },
      transcribeAudio: async () => '',
      getPathForFile: () => '',
      kb: {
        list: async (cwd) => {
          calls.list.push(cwd)
          const p = PROJECTS[cwd]
          if (!p) return { ok: false, error: `sin proyecto: ${cwd}` }
          return { ok: true, shortcuts: { relPath: 'kb/atajos.md', entries: p.entries }, fichas: p.fichas }
        },
        applyToSession: async (cwd, relPaths) => { calls.apply.push({ cwd, relPaths }); return { ok: true } },
        toggle: async (cwd, relPath, on) => { calls.toggle.push({ cwd, relPath, on }); return { ok: true } },
        updateShortcut: async (cwd, num, data) => { calls.update.push({ cwd, num, data }); return { ok: true } },
        addShortcut: async (cwd, data) => { calls.add.push({ cwd, data }); return { ok: true } },
        deleteShortcut: async () => ({ ok: true }),
        readFicha: async (cwd, relPath) => {
          calls.read.push({ cwd, relPath })
          return readFicha ? readFicha(cwd, relPath) : { ok: true, text: `texto de ${relPath}` }
        },
        writeFicha: async (cwd, relPath, text) => { calls.write.push({ cwd, relPath, text }); return { ok: true } },
        remove: async () => ({ ok: true }),
        addFile: async () => ({ ok: false, error: 'no' }),
        distill: async () => ({ ok: true }),
        onProgress: () => () => {}
      }
    }
  }
  win.window = win
  vm.createContext(win)
  vm.runInContext(TABS_SRC, win, { filename: 'kb-tabs-state.js' })
  vm.runInContext(SRC, win, { filename: 'kb-panel.js' })
  const el = (id) => document.getElementById(id)
  return {
    win, el, calls, recorders,
    setTab: (t) => win.__contentTabs.setActiveTab(t),
    async changeProject(cwd) {
      projectCwd = cwd
      win.dispatchEvent({ type: 'poweragent:project-cwd-changed', detail: { cwd } })
      await flush()
    },
    fichaRows: () => el('kb-fichas-list').children.filter((r) => r.children.length === 4),
    caseRows: () => el('kb-casos-list').children.filter((r) => r.children.length === 1)
  }
}

describe('kb-panel: el panel sigue al proyecto activo', () => {
  test('Fichas en A → Chat → cambio a B: "Aplicar a sesión" aplica las fichas de B', async () => {
    const h = loadPanel()
    await h.setTab('fichas')
    await h.setTab('chat')
    await h.changeProject('/B')
    await h.el('kb-btn-apply-session').click()
    assert.equal(h.calls.apply.length, 1)
    assert.equal(h.calls.apply[0].cwd, '/B')
    assert.deepEqual([...h.calls.apply[0].relPaths], ['kb/fichas/b.md'])
  })

  test('estando en Fichas, cambiar de proyecto recarga la lista y las filas operan sobre el nuevo', async () => {
    const h = loadPanel()
    await h.setTab('fichas')
    assert.equal(h.fichaRows()[0].children[1].textContent, 'a')
    await h.changeProject('/B')
    assert.equal(h.calls.list.at(-1), '/B')
    const row = h.fichaRows()[0]
    assert.equal(row.children[1].textContent, 'b')
    row.children[0].checked = false
    await row.children[0].fire('change')
    assert.deepEqual(h.calls.toggle.map((c) => c.cwd), ['/B'])
    assert.equal(h.el('content-tabs-project').textContent, 'B')
  })

  test('una lista vieja que responde tarde no pisa la del proyecto nuevo', async () => {
    const h = loadPanel()
    const slowA = deferred()
    const realList = h.win.api.kb.list
    h.win.api.kb.list = (cwd) => (cwd === '/A' ? slowA.promise.then(() => realList(cwd)) : realList(cwd))
    const pending = h.setTab('casos')
    await h.changeProject('/B')
    slowA.resolve()
    await pending
    await flush()
    assert.equal(h.caseRows()[0].children[0].children[0].textContent, '1 · Caso B1')
  })
})

describe('kb-panel: el dictado no deja el micro abierto', () => {
  test('doble clic mientras arranca → un solo getUserMedia', async () => {
    const gum = deferred()
    const h = loadPanel({ getUserMedia: () => gum.promise })
    await h.setTab('casos')
    await h.el('kb-btn-new-caso').click()
    const mic = h.el('kb-case-body-mic')
    mic.click()
    mic.click()
    gum.resolve(fakeStream())
    await flush()
    assert.equal(h.calls.gum, 1)
    assert.equal(h.recorders.length, 1)
    assert.ok(mic.classList.contains('recording'))
  })

  test('si se cancela mientras macOS concede el micro, el stream que llega se suelta', async () => {
    const gum = deferred()
    const h = loadPanel({ getUserMedia: () => gum.promise })
    await h.setTab('casos')
    await h.el('kb-btn-new-caso').click()
    const mic = h.el('kb-case-body-mic')
    mic.click()
    await h.el('kb-case-cancel').click() // cierra el editor → stop() del dictado
    const stream = fakeStream()
    gum.resolve(stream)
    await flush()
    assert.equal(h.recorders.length, 0, 'no debe arrancar a grabar')
    assert.ok(stream.tracks[0].stopped, 'las pistas del stream tardío deben pararse')
    assert.ok(!mic.classList.contains('recording'))
  })

  test('grabar y volver a pulsar para; salir de Casos también para la grabación', async () => {
    const h = loadPanel()
    await h.setTab('casos')
    await h.el('kb-btn-new-caso').click()
    const mic = h.el('kb-case-title-mic')
    mic.click()
    await flush()
    assert.equal(h.recorders.length, 1)
    mic.click()
    assert.ok(h.recorders[0].stopped)

    mic.click()
    await flush()
    assert.equal(h.recorders.length, 2)
    await h.setTab('chat')
    assert.ok(h.recorders[1].stopped, 'con la pestaña oculta no se sigue grabando')
  })
})

describe('kb-panel: los editores no pierden lo escrito', () => {
  test('borrador de caso: ir a Chat y volver lo conserva sin preguntar', async () => {
    const h = loadPanel()
    await h.setTab('casos')
    await h.el('kb-btn-new-caso').click()
    h.el('kb-case-title').value = 'Nuevo caso'
    h.el('kb-case-body').value = 'cómo se resolvió'
    await h.setTab('chat')
    await h.setTab('casos')
    assert.equal(h.el('kb-case-title').value, 'Nuevo caso')
    assert.equal(h.el('kb-case-body').value, 'cómo se resolvió')
    assert.ok(!h.el('kb-casos-editor-view').classList.contains('hidden'))
    assert.equal(h.calls.confirms.length, 0)
  })

  test('editor sin cambios: al volver se cierra como siempre', async () => {
    const h = loadPanel()
    await h.setTab('casos')
    await h.caseRows()[0].click()
    await h.setTab('chat')
    await h.setTab('casos')
    assert.ok(h.el('kb-casos-editor-view').classList.contains('hidden'))
    assert.equal(h.calls.confirms.length, 0)
  })

  test('abrir otro caso con el borrador sucio pregunta; si se cancela, el borrador sigue', async () => {
    const h = loadPanel({ confirmAnswer: false })
    await h.setTab('casos')
    await h.caseRows()[0].click()
    h.el('kb-case-body').value = 'editado a mano'
    await h.caseRows()[1].click()
    assert.equal(h.calls.confirms.length, 1)
    assert.equal(h.el('kb-case-title').value, 'Caso A1')
    assert.equal(h.el('kb-case-body').value, 'editado a mano')
  })

  test('cambio de proyecto con borrador sucio: conservarlo lo guarda en SU proyecto', async () => {
    const h = loadPanel({ confirmAnswer: false })
    await h.setTab('casos')
    await h.caseRows()[0].click()
    h.el('kb-case-body').value = 'editado a mano'
    await h.changeProject('/B')
    assert.equal(h.calls.confirms.length, 1)
    assert.equal(h.el('kb-case-body').value, 'editado a mano')
    assert.equal(h.caseRows()[0].children[0].children[0].textContent, '1 · Caso B1')
    await h.el('kb-case-save').click()
    assert.deepEqual(h.calls.update.map((c) => c.cwd), ['/A'])
  })

  test('cambio de proyecto con borrador sucio: aceptar lo descarta', async () => {
    const h = loadPanel({ confirmAnswer: true })
    await h.setTab('casos')
    await h.caseRows()[0].click()
    h.el('kb-case-body').value = 'editado a mano'
    await h.changeProject('/B')
    assert.equal(h.calls.confirms.length, 1)
    assert.ok(h.el('kb-casos-editor-view').classList.contains('hidden'))
  })

  test('ficha que no se puede leer: editor deshabilitado, error visible y Guardar no escribe', async () => {
    const h = loadPanel({ readFicha: () => ({ ok: false, error: 'EACCES: permiso denegado' }) })
    await h.setTab('fichas')
    await h.fichaRows()[0].children[1].fire('dblclick')
    await flush()
    const text = h.el('kb-ficha-editor-text')
    assert.ok(text.disabled)
    assert.match(text.value, /EACCES/)
    assert.ok(h.el('kb-ficha-editor-save').disabled)
    await h.el('kb-ficha-editor-save').fire('click')
    assert.equal(h.calls.write.length, 0)
  })

  test('ficha que lanza al leer: mismo trato que un error devuelto', async () => {
    const h = loadPanel({ readFicha: () => { throw new Error('IPC caído') } })
    await h.setTab('fichas')
    await h.fichaRows()[0].children[1].fire('dblclick')
    await flush()
    assert.ok(h.el('kb-ficha-editor-text').disabled)
    assert.match(h.el('kb-ficha-editor-text').value, /IPC caído/)
  })

  test('ficha leída bien: Guardar escribe en el proyecto de la ficha', async () => {
    const h = loadPanel()
    await h.setTab('fichas')
    await h.fichaRows()[0].children[1].fire('dblclick')
    await flush()
    const text = h.el('kb-ficha-editor-text')
    assert.ok(!text.disabled)
    assert.ok(!h.el('kb-ficha-editor-save').disabled)
    text.value = 'nuevo contenido'
    await h.el('kb-ficha-editor-save').click()
    assert.deepEqual(h.calls.write.map((c) => [c.cwd, c.relPath, c.text]), [['/A', 'kb/fichas/a.md', 'nuevo contenido']])
  })

  test('ficha sucia: ir a Chat y volver la conserva', async () => {
    const h = loadPanel()
    await h.setTab('fichas')
    await h.fichaRows()[0].children[1].fire('dblclick')
    await flush()
    h.el('kb-ficha-editor-text').value = 'a medias'
    await h.setTab('chat')
    await h.setTab('fichas')
    assert.equal(h.el('kb-ficha-editor-text').value, 'a medias')
    assert.ok(!h.el('kb-fichas-editor-view').classList.contains('hidden'))
  })
})
