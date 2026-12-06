(() => {
  const state = {
    path: '',
    kind: null,
    originalText: '',
    dirty: false,
    textarea: null,
  }

  const el = {
    body: document.body,
    dot: document.getElementById('dirty-dot'),
    name: document.getElementById('file-name'),
    fullPath: document.getElementById('file-path'),
    host: document.getElementById('content-host'),
    btnSpeak: document.getElementById('btn-speak'),
    speakIconPlay: document.getElementById('speak-icon-play'),
    speakIconStop: document.getElementById('speak-icon-stop'),
    btnSend: document.getElementById('btn-send'),
    btnSave: document.getElementById('btn-save'),
    btnMin: document.getElementById('btn-minimize'),
    btnClose: document.getElementById('btn-close'),
    toast: document.getElementById('toast'),
  }

  let toastTimer = null
  function showToast(msg) {
    el.toast.textContent = msg
    el.toast.classList.add('show')
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 1500)
  }

  function basename(p) {
    if (!p) return ''
    const parts = p.split(/[\\/]/)
    return parts[parts.length - 1] || p
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;')
  }

  function setDirty(d) {
    state.dirty = d
    if (d) {
      el.dot.classList.add('on')
      el.btnSave.disabled = false
      el.name.textContent = '● ' + basename(state.path)
    } else {
      el.dot.classList.remove('on')
      el.btnSave.disabled = state.kind !== 'text'
      el.name.textContent = basename(state.path)
    }
  }

  async function applyTheme() {
    try {
      let t = localStorage.getItem('claude-electron-theme')
      if (t !== 'dark' && t !== 'light') t = await window.api.getSystemTheme()
      el.body.classList.remove('dark', 'light')
      el.body.classList.add(t === 'light' ? 'light' : 'dark')
    } catch {
      el.body.classList.add('dark')
    }
  }

  // ── Lectura en voz alta ──
  let speaking = false
  function setSpeaking(on) {
    speaking = on
    el.btnSpeak.classList.toggle('reading', on)
    el.speakIconPlay.style.display = on ? 'none' : ''
    el.speakIconStop.style.display = on ? '' : 'none'
    el.btnSpeak.title = on ? 'Parar la lectura' : 'Léemelo en voz alta'
  }

  async function toggleSpeak() {
    if (speaking) {
      setSpeaking(false)
      try { await window.api.viewerSpeakStop() } catch {}
      return
    }
    if (state.kind !== 'text' || !state.textarea) return
    // Con texto seleccionado se lee la selección; si no, el documento entero.
    const ta = state.textarea
    const sel = ta.selectionStart !== ta.selectionEnd ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : ''
    const text = sel || ta.value
    let res
    try { res = await window.api.viewerSpeak(text) } catch { res = null }
    if (res && res.ok) setSpeaking(true)
    else showToast(res && res.reason ? res.reason : 'No se pudo leer el documento')
  }

  function formatSize(bytes) {
    const n = Number(bytes) || 0
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB'
    return (n / 1024).toFixed(1) + ' KB'
  }

  function renderImage(res, p) {
    // Por encima del tope (20 MB) main ya no la lee: pasarla a base64 por IPC
    // congelaba la app. Se avisa en vez de pintar una imagen rota.
    if (res.tooLarge || typeof res.base64 !== 'string') {
      const max = res.maxBytes ? ' · máximo ' + formatSize(res.maxBytes) : ''
      el.host.innerHTML = `<div id="binary-msg"><strong>Imagen demasiado grande para previsualizar</strong><span>${escapeHtml(formatSize(res.size) + max)}</span></div>`
      el.btnSave.disabled = true
      el.btnSpeak.disabled = true
      return
    }
    const ext = (p.split('.').pop() || '').toLowerCase()
    const mime = ext === 'svg' ? 'image/svg+xml' : `image/${ext === 'jpg' ? 'jpeg' : ext}`
    el.host.innerHTML = `<div id="image-wrap"><img src="data:${mime};base64,${res.base64}" alt=""/></div>`
    el.btnSave.disabled = true
    el.btnSpeak.disabled = true
  }

  // main ya solo manda el tamaño de los binarios (no el contenido): es lo
  // único que se pinta aquí.
  function renderBinary(res) {
    el.host.innerHTML = `<div id="binary-msg"><strong>Archivo binario</strong><span>${escapeHtml(formatSize(res.size))} · no editable</span></div>`
    el.btnSave.disabled = true
    el.btnSpeak.disabled = true
  }

  function renderText(res) {
    state.originalText = res.text || ''
    const ta = document.createElement('textarea')
    ta.className = 'viewer-editor'
    ta.value = state.originalText
    ta.spellcheck = false
    ta.addEventListener('input', () => setDirty(ta.value !== state.originalText))
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault()
        const s = ta.selectionStart, en = ta.selectionEnd
        ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(en)
        ta.selectionStart = ta.selectionEnd = s + 2
        setDirty(ta.value !== state.originalText)
      }
    })
    el.host.innerHTML = ''
    el.host.appendChild(ta)
    state.textarea = ta
    el.btnSpeak.disabled = false
    setDirty(false)
    setTimeout(() => ta.focus(), 30)
  }

  async function loadFile(p) {
    state.path = p
    el.name.textContent = basename(p)
    el.fullPath.textContent = p

    let res
    try {
      res = await window.api.fileRead(p)
    } catch (err) {
      el.host.innerHTML = `<div id="binary-msg"><strong>Error</strong><span>${escapeHtml(String(err && err.message || err))}</span></div>`
      return
    }

    if (!res || !res.ok) {
      el.host.innerHTML = `<div id="binary-msg"><strong>Error</strong><span>${escapeHtml((res && res.error) || 'No se pudo leer el archivo')}</span></div>`
      return
    }

    state.kind = res.kind
    if (res.kind === 'image') renderImage(res, p)
    else if (res.kind === 'binary') renderBinary(res)
    else renderText(res)
  }

  async function doSave() {
    if (!state.dirty || state.kind !== 'text' || !state.textarea) return
    const content = state.textarea.value
    try {
      const res = await window.api.fileWrite(state.path, content)
      if (res && res.ok) {
        state.originalText = content
        setDirty(false)
        showToast('Guardado')
      } else {
        showToast('Error al guardar')
      }
    } catch {
      showToast('Error al guardar')
    }
  }

  function confirmCloseIfDirty() {
    if (!state.dirty) return true
    return window.confirm('Tienes cambios sin guardar. ¿Cerrar igual?')
  }

  function doClose() {
    if (!confirmCloseIfDirty()) return
    window.api.viewerClose()
  }

  el.btnSpeak.addEventListener('click', toggleSpeak)
  window.api.onSpeechEnded(() => setSpeaking(false))

  el.btnSend.addEventListener('click', () => {
    if (!state.path) return
    window.api.viewerInject(state.path)
    window.api.viewerClose()
  })
  el.btnSave.addEventListener('click', doSave)
  el.btnMin.addEventListener('click', () => window.api.viewerMinimize())
  el.btnClose.addEventListener('click', doClose)

  window.addEventListener('keydown', (e) => {
    if (e.metaKey && e.key.toLowerCase() === 's') {
      e.preventDefault()
      doSave()
      return
    }
    if (e.metaKey && e.key.toLowerCase() === 'w') {
      e.preventDefault()
      doClose()
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      doClose()
    }
  })

  applyTheme()
  window.api.viewerInit((data) => {
    if (data && data.path) loadFile(data.path)
  })
})()
