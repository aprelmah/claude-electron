'use strict'
// Pestañas hermanas 📚 Casos/Fichas (Fase 3). Antes eran una caja lateral
// dockeada junto al terminal (Fase 2, retirada); ahora Chat/Casos/Fichas son
// tres pestañas del mismo nivel dentro de #terminal-row — cada una ocupa
// TODO el ancho disponible, una a la vez. El terminal nunca se destruye al
// cambiar de pestaña (solo se oculta), igual que ya hacía el sub-chat.
// Todo el estado vive en este IIFE para no chocar con los `const`/`let` de
// nivel superior de renderer.js y compañía (los <script> sueltos comparten
// ámbito global).
;(function () {
  const tabBtnChat = document.getElementById('tab-btn-chat')
  const tabBtnCasos = document.getElementById('tab-btn-casos')
  const tabBtnFichas = document.getElementById('tab-btn-fichas')
  const viewChat = document.getElementById('tab-view-chat')
  const viewCasos = document.getElementById('tab-view-casos')
  const viewFichas = document.getElementById('tab-view-fichas')
  if (!tabBtnChat || !tabBtnCasos || !tabBtnFichas || !viewChat || !viewCasos || !viewFichas) return

  const paneProject = document.getElementById('content-tabs-project')
  const btnApplySession = document.getElementById('kb-btn-apply-session')

  // Devuelve false si la operación falló. Un `commitWarning` NO la anula (el
  // cambio ya está en disco) pero se canta: lo que no llega a git reaparece en
  // la siguiente sesión, y un borrado que revive es el peor fallo del panel.
  function reportKbResult(res) {
    if (!res) return true
    if (!res.ok) { alert(res.error || 'La operación falló'); return false }
    if (res.commitWarning) alert(`⚠️ ${res.commitWarning}`)
    return true
  }

  const casosList = document.getElementById('kb-casos-list')
  const btnNewCaso = document.getElementById('kb-btn-new-caso')
  const caseEditorEmpty = document.getElementById('kb-casos-editor-empty')
  const caseEditorView = document.getElementById('kb-casos-editor-view')
  const caseTitleInput = document.getElementById('kb-case-title')
  const caseBodyInput = document.getElementById('kb-case-body')
  const caseTitleMicBtn = document.getElementById('kb-case-title-mic')
  const caseBodyMicBtn = document.getElementById('kb-case-body-mic')
  const btnCaseSave = document.getElementById('kb-case-save')
  const btnCaseDelete = document.getElementById('kb-case-delete')
  const btnCaseCancel = document.getElementById('kb-case-cancel')

  const fichasList = document.getElementById('kb-fichas-list')
  const btnNewFicha = document.getElementById('kb-btn-new-ficha')
  const fichaDrop = document.getElementById('kb-ficha-drop')
  const fichaUrlInput = document.getElementById('kb-ficha-url')
  const fichaEditorEmpty = document.getElementById('kb-fichas-editor-empty')
  const fichaEditorView = document.getElementById('kb-fichas-editor-view')
  const fichaEditorLabel = document.getElementById('kb-ficha-editor-label')
  const fichaEditorText = document.getElementById('kb-ficha-editor-text')
  const btnFichaEditorSave = document.getElementById('kb-ficha-editor-save')
  const btnFichaEditorCancel = document.getElementById('kb-ficha-editor-cancel')

  let activeTab = 'chat'
  // Proyecto de lo que muestran las listas. Se VACÍA al cambiar de proyecto:
  // antes solo se fijaba al entrar en Casos/Fichas y "Aplicar a sesión",
  // activar/desactivar, destilar o guardar seguían operando sobre el proyecto
  // ANTERIOR (hasta inyectar sus fichas en otra ventana con "✓ Aplicado").
  let currentCwd = ''
  let tabSeq = 0
  let kbBusy = false
  let currentCaseId = null
  // Cada editor recuerda el proyecto de lo que edita: si el proyecto cambia
  // con un borrador abierto y Luismi decide conservarlo, se guarda donde
  // nació, no en el proyecto nuevo.
  let caseEditorCwd = ''
  let caseBaseline = null // { title, body } al abrir; null = editor cerrado
  let currentFichaRelPath = null
  let fichaEditorCwd = ''
  let fichaBaseline = null // texto leído; null = cerrado o lectura fallida
  let fichaOpenSeq = 0
  let stopProgress = null

  function fmtSize(bytes) {
    if (!Number.isFinite(bytes)) return ''
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  async function resolveActiveCwd() {
    if (typeof window.__resolveProjectCwd === 'function') {
      try { return await window.__resolveProjectCwd() } catch { return '' }
    }
    return ''
  }

  async function setActiveTab(tab) {
    activeTab = tab
    tabBtnChat.classList.toggle('active', tab === 'chat')
    tabBtnCasos.classList.toggle('active', tab === 'casos')
    tabBtnFichas.classList.toggle('active', tab === 'fichas')
    viewChat.classList.toggle('hidden', tab !== 'chat')
    viewCasos.classList.toggle('hidden', tab !== 'casos')
    viewFichas.classList.toggle('hidden', tab !== 'fichas')
    const seq = ++tabSeq
    // Con la pestaña oculta no se sigue grabando (micro abierto sin botón a la
    // vista). Lo ya grabado se transcribe igual y entra en el borrador.
    if (tab !== 'casos') stopCaseDictation()

    if (tab === 'chat') {
      if (typeof scheduleTerminalRefit === 'function') scheduleTerminalRefit()
      return
    }

    const cwd = await resolveActiveCwd()
    // Otro cambio de pestaña o de proyecto llegó mientras resolvíamos: manda el último.
    if (seq !== tabSeq) return
    currentCwd = cwd
    paneProject.textContent = cwd ? (cwd.split('/').pop() || cwd) : ''
    paneProject.title = cwd

    // Un borrador con cambios sobrevive a ir y volver de Chat: antes se cerraba
    // al volver y lo escrito se perdía sin avisar. Sin cambios, se cierra como siempre.
    if (tab === 'casos') {
      if (!keepDraft(isCaseDirty(), caseEditorCwd, cwd, 'el caso')) closeCaseEditor()
      await refreshCasos()
    } else if (tab === 'fichas') {
      if (!keepDraft(isFichaDirty(), fichaEditorCwd, cwd, 'la ficha')) closeFichaEditor()
      await refreshFichas()
    }
  }

  // Al (re)entrar en la pestaña: borrador del MISMO proyecto → se conserva.
  // De OTRO proyecto (cambió con el editor abierto) → decide Luismi; si lo
  // conserva, se guardará en el proyecto donde nació (editorCwd).
  function keepDraft(dirty, editorCwd, cwd, what) {
    if (!dirty) return false
    if (editorCwd === cwd) return true
    const from = editorCwd.split('/').pop() || editorCwd
    return !confirm(`Has cambiado de proyecto y ${what} que editabas (de «${from}») tiene cambios sin guardar.\n\nAceptar: descartarlos.\nCancelar: seguir editando (se guardará en «${from}»).`)
  }

  // Antes de pisar un editor con otro contenido (otro caso, otra ficha, "Nueva").
  function confirmDiscard(dirty, what) {
    return !dirty || confirm(`${what} tiene cambios sin guardar. ¿Descartarlos?`)
  }

  function isCaseDirty() {
    return caseBaseline !== null &&
      (caseTitleInput.value !== caseBaseline.title || caseBodyInput.value !== caseBaseline.body)
  }

  function isFichaDirty() {
    return currentFichaRelPath !== null && fichaBaseline !== null && fichaEditorText.value !== fichaBaseline
  }

  tabBtnChat.addEventListener('click', () => setActiveTab('chat'))
  tabBtnCasos.addEventListener('click', () => setActiveTab('casos'))
  tabBtnFichas.addEventListener('click', () => setActiveTab('fichas'))

  // --- Conocimiento sí/no por proyecto -------------------------------------
  // No todos los proyectos llevan Casos/Fichas: la pref se elige en el picker
  // (o en el popover AGENTE) y vive atada al cwd. Con el conocimiento apagado
  // las dos pestañas desaparecen y solo queda Chat.
  async function applyKbVisibility(enabledHint = null) {
    let enabled = enabledHint
    if (typeof enabled !== 'boolean') {
      const cwd = await resolveActiveCwd()
      if (!cwd) return
      try { enabled = await window.api.kbPrefs.get(cwd) } catch { enabled = false }
    }
    const plan = window.KbTabsState.decideKbTabs({ enabled, activeTab })
    tabBtnCasos.classList.toggle('hidden', !plan.showCasos)
    tabBtnFichas.classList.toggle('hidden', !plan.showFichas)
    btnApplySession?.classList.toggle('hidden', !plan.showApply)
    if (plan.tabChanged) await setActiveTab(plan.nextTab)
  }

  window.addEventListener('poweragent:kb-pref-changed', (ev) => {
    applyKbVisibility(ev?.detail?.enabled).catch(() => {})
  })
  window.addEventListener('poweragent:kb-pref-changed-external', (ev) => {
    applyKbVisibility(ev?.detail?.enabled).catch(() => {})
  })
  window.addEventListener('poweragent:project-cwd-changed', () => {
    // Lo listado era del proyecto anterior: nada debe operar ya sobre él. Si
    // estás en Casos/Fichas se recarga contra el nuevo (el cwd sale del
    // proyecto del picker vía resolveActiveCwd, jamás de ptyCwd()).
    currentCwd = ''
    applyKbVisibility()
      .then(() => { if (activeTab !== 'chat') return setActiveTab(activeTab) })
      .catch(() => {})
  })
  window.__applyKbVisibility = applyKbVisibility
  setTimeout(() => { applyKbVisibility().catch(() => {}) }, 1200)

  // --- Casos -------------------------------------------------------------

  function showCasoEmpty() {
    caseEditorEmpty.classList.remove('hidden')
    caseEditorView.classList.add('hidden')
  }

  function showCasoEditorView() {
    caseEditorEmpty.classList.add('hidden')
    caseEditorView.classList.remove('hidden')
  }

  function insertTranscribedText(el, text) {
    if (!el || !text) return
    const clean = String(text).trim()
    if (!clean) return
    const needsSpace = el.value.length > 0 && !/\s$/.test(el.value)
    el.value = el.value + (needsSpace ? ' ' : '') + clean
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }

  function flashMicError(btn, msg) {
    console.error('[kb-panel mic]', msg)
    const original = btn.dataset.baseTitle || btn.title
    btn.title = msg
    btn.classList.add('kb-mic-error')
    setTimeout(() => {
      btn.classList.remove('kb-mic-error')
      btn.title = original
    }, 3000)
  }

  function attachDictationButton(btn, targetEl) {
    if (!btn || !targetEl) return { stop() {} }
    btn.dataset.baseTitle = btn.title
    let mediaRecorder = null
    // 'idle' | 'starting' | 'recording'. 'starting' existe porque getUserMedia
    // tarda (la primera vez espera al permiso de macOS): antes se marcaba
    // "grabando" DESPUÉS del await, un doble clic abría dos streams y el
    // primero quedaba huérfano con el indicador de micro encendido.
    let state = 'idle'
    let startSeq = 0

    async function start() {
      if (state !== 'idle') return
      state = 'starting'
      const seq = ++startSeq
      let stream
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch (err) {
        if (seq !== startSeq) return
        state = 'idle'
        flashMicError(btn, `Sin micro: ${err.message || err}`)
        return
      }
      // Cancelado mientras se concedía el micro (editor cerrado, pestaña
      // cambiada): el stream llega igual y hay que soltarlo.
      if (seq !== startSeq) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      try {
        // Trozos por grabación: el onstop de la anterior es asíncrono y no
        // debe leer los de la siguiente.
        const chunks = []
        mediaRecorder = new MediaRecorder(stream, { mimeType: 'audio/webm' })
        mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data) }
        mediaRecorder.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop())
          const blob = new Blob(chunks, { type: 'audio/webm' })
          if (blob.size < 500) return
          btn.classList.add('busy')
          try {
            const buf = await blob.arrayBuffer()
            const text = await window.api.transcribeAudio(buf)
            insertTranscribedText(targetEl, text)
          } catch (err) {
            flashMicError(btn, `Error transcripción: ${err.message || err}`)
          } finally {
            btn.classList.remove('busy')
          }
        }
        mediaRecorder.start()
        state = 'recording'
        btn.classList.add('recording')
        btn.setAttribute('aria-pressed', 'true')
      } catch (err) {
        stream.getTracks().forEach((t) => t.stop())
        mediaRecorder = null
        state = 'idle'
        flashMicError(btn, `Sin micro: ${err.message || err}`)
      }
    }

    function stop() {
      if (state === 'starting') { state = 'idle'; startSeq++; return }
      if (state !== 'recording') return
      state = 'idle'
      btn.classList.remove('recording')
      btn.setAttribute('aria-pressed', 'false')
      if (mediaRecorder) { mediaRecorder.stop(); mediaRecorder = null }
    }

    // Mientras arranca se ignoran los clics; cancelar sigue siendo posible
    // por stop() (cerrar el editor o salir de la pestaña).
    btn.addEventListener('click', () => {
      if (state === 'starting') return
      state === 'recording' ? stop() : start()
    })
    return { stop }
  }

  const caseTitleDictation = attachDictationButton(caseTitleMicBtn, caseTitleInput)
  const caseBodyDictation = attachDictationButton(caseBodyMicBtn, caseBodyInput)

  function stopCaseDictation() {
    caseTitleDictation.stop()
    caseBodyDictation.stop()
  }

  function openCaseEditor(entry, cwd) {
    if (!confirmDiscard(isCaseDirty(), 'El caso abierto')) return
    currentCaseId = entry ? entry.num : null
    caseEditorCwd = cwd
    caseTitleInput.value = entry ? entry.title : ''
    caseBodyInput.value = entry ? entry.body : ''
    caseBaseline = { title: caseTitleInput.value, body: caseBodyInput.value }
    btnCaseDelete.classList.toggle('hidden', !entry)
    showCasoEditorView()
    caseTitleInput.focus()
  }

  function closeCaseEditor() {
    currentCaseId = null
    caseEditorCwd = ''
    caseBaseline = null
    stopCaseDictation()
    showCasoEmpty()
  }

  async function saveCaseEditor() {
    const title = caseTitleInput.value.trim()
    const body = caseBodyInput.value.trim()
    if (!title || !body) { alert('Título y resolución son obligatorios'); return }
    const cwd = caseEditorCwd
    btnCaseSave.disabled = true
    try {
      const res = currentCaseId
        ? await window.api.kb.updateShortcut(cwd, currentCaseId, { title, body })
        : await window.api.kb.addShortcut(cwd, { title, body, related: [] })
      if (!reportKbResult(res)) return
      closeCaseEditor()
      await refreshCasos()
    } finally {
      btnCaseSave.disabled = false
    }
  }

  async function deleteCaseEditor() {
    if (currentCaseId == null) return
    if (!confirm(`¿Borrar el caso ${currentCaseId}?`)) return
    const res = await window.api.kb.deleteShortcut(caseEditorCwd, currentCaseId)
    if (!reportKbResult(res)) return
    closeCaseEditor()
    await refreshCasos()
  }

  btnNewCaso.addEventListener('click', () => openCaseEditor(null, currentCwd))
  btnCaseSave.addEventListener('click', () => saveCaseEditor())
  btnCaseDelete.addEventListener('click', () => deleteCaseEditor())
  btnCaseCancel.addEventListener('click', () => closeCaseEditor())

  function previewOf(body) {
    const flat = String(body || '').replace(/\s+/g, ' ').trim()
    return flat.length > 80 ? flat.slice(0, 80) + '…' : flat
  }

  async function refreshCasos() {
    const cwd = currentCwd
    if (!cwd) return
    const data = await window.api.kb.list(cwd)
    // El proyecto cambió mientras se listaba: esta respuesta ya no es la buena.
    if (cwd !== currentCwd) return
    casosList.innerHTML = ''
    if (!data.ok) {
      // escapeHtml es el global de renderer.js (misma página, ámbito compartido)
      casosList.innerHTML = `<div class="kb-list-empty">${escapeHtml(data.error)}</div>`
      return
    }
    const entries = data.shortcuts?.entries || []
    if (!entries.length) {
      casosList.innerHTML = '<div class="kb-list-empty">Sin casos todavía.</div>'
      return
    }
    for (const entry of entries) {
      const row = document.createElement('div')
      row.className = 'kb-case-item'
      const main = document.createElement('div')
      main.className = 'kb-case-item-main'
      const title = document.createElement('div')
      title.className = 'kb-case-item-title'
      title.textContent = `${entry.num} · ${entry.title}`
      const preview = document.createElement('div')
      preview.className = 'kb-case-item-preview'
      preview.textContent = previewOf(entry.body)
      main.append(title, preview)
      row.appendChild(main)
      row.addEventListener('click', () => openCaseEditor(entry, cwd))
      casosList.appendChild(row)
    }
  }

  // --- Fichas --------------------------------------------------------------

  function showFichaEmpty() {
    fichaEditorEmpty.classList.remove('hidden')
    fichaEditorView.classList.add('hidden')
  }

  function showFichaEditorView() {
    fichaEditorEmpty.classList.add('hidden')
    fichaEditorView.classList.remove('hidden')
  }

  async function openFichaEditor(relPath, cwd) {
    if (!confirmDiscard(isFichaDirty(), 'La ficha abierta')) return
    const seq = ++fichaOpenSeq
    currentFichaRelPath = relPath
    fichaEditorCwd = cwd
    fichaBaseline = null
    fichaEditorLabel.textContent = relPath
    fichaEditorText.value = 'Cargando…'
    fichaEditorText.disabled = true
    btnFichaEditorSave.disabled = true
    showFichaEditorView()
    let raw
    try {
      raw = await window.api.kb.readFicha(cwd, relPath)
    } catch (err) {
      raw = { ok: false, error: err?.message || String(err) }
    }
    // Se abrió otra ficha (o se cerró) mientras se leía esta.
    if (seq !== fichaOpenSeq) return
    if (!raw || !raw.ok) {
      // Antes se abría vacío y habilitado: Guardar dejaba la ficha en blanco.
      fichaEditorText.value = `No se pudo leer la ficha: ${raw?.error || 'error desconocido'}`
      return
    }
    fichaEditorText.value = raw.text
    fichaBaseline = raw.text
    fichaEditorText.disabled = false
    btnFichaEditorSave.disabled = false
  }

  function closeFichaEditor() {
    fichaOpenSeq++
    currentFichaRelPath = null
    fichaEditorCwd = ''
    fichaBaseline = null
    showFichaEmpty()
  }

  async function saveFichaEditor() {
    // Sin lectura buena no hay nada que guardar (ver openFichaEditor).
    if (!currentFichaRelPath || fichaBaseline === null) return
    btnFichaEditorSave.disabled = true
    try {
      const res = await window.api.kb.writeFicha(fichaEditorCwd, currentFichaRelPath, fichaEditorText.value)
      if (!reportKbResult(res)) return
      closeFichaEditor()
      await refreshFichas()
    } finally {
      btnFichaEditorSave.disabled = false
    }
  }

  btnFichaEditorSave.addEventListener('click', () => saveFichaEditor())
  btnFichaEditorCancel.addEventListener('click', () => closeFichaEditor())

  async function refreshFichas() {
    const cwd = currentCwd
    if (!cwd) return
    const data = await window.api.kb.list(cwd)
    if (cwd !== currentCwd) return
    fichasList.innerHTML = ''
    if (!data.ok) {
      fichasList.innerHTML = `<div class="kb-list-empty">${escapeHtml(data.error)}</div>`
      return
    }
    const atajosRelPath = data.shortcuts?.relPath
    const fichas = data.fichas.filter((f) => f.relPath !== atajosRelPath)
    if (!fichas.length) {
      fichasList.innerHTML = '<div class="kb-list-empty">Sin fichas todavía.</div>'
    }
    for (const ficha of fichas) {
      const row = document.createElement('div')
      row.className = 'kb-ficha-item'
      const check = document.createElement('input')
      check.type = 'checkbox'
      check.checked = ficha.active
      check.title = ficha.active ? 'Desactivar' : 'Activar'
      check.addEventListener('change', async () => {
        check.disabled = true
        // Cada fila actúa sobre el proyecto del que se listó.
        const res = await window.api.kb.toggle(cwd, ficha.relPath, check.checked)
        if (!reportKbResult(res)) { await refreshFichas(); return }
        check.disabled = false
      })
      const name = document.createElement('span')
      name.className = 'kb-ficha-name'
      name.textContent = ficha.name + (ficha.missing ? ' (falta el fichero)' : '')
      name.title = ficha.relPath
      name.addEventListener('dblclick', () => openFichaEditor(ficha.relPath, cwd))
      const meta = document.createElement('span')
      meta.className = 'kb-ficha-meta'
      meta.textContent = fmtSize(ficha.size)
      const del = document.createElement('button')
      del.className = 'kb-mini-btn'
      del.textContent = '🗑'
      del.title = 'Quitar (a la Papelera si es una ficha del panel)'
      del.addEventListener('click', async (e) => {
        e.stopPropagation()
        if (!confirm(`¿Quitar «${ficha.name}»?`)) return
        reportKbResult(await window.api.kb.remove(cwd, ficha.relPath, true))
        refreshFichas()
      })
      row.append(check, name, meta, del)
      fichasList.appendChild(row)
    }
  }

  function pickAndDistillFile() {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.pdf,.md,.txt,.html,.htm,.vtt,.srt,.mp3,.wav,.m4a,.aac,.flac,.ogg'
    input.addEventListener('change', async () => {
      const file = input.files[0]
      if (!file) return
      const filePath = window.api.getPathForFile(file)
      if (filePath) await addAndDistillFile(filePath)
    })
    input.click()
  }

  // El cwd se fija al empezar: si el proyecto cambia a mitad, el fichero
  // añadido y su destilado acaban en el MISMO proyecto.
  async function addAndDistillFile(filePath) {
    const cwd = currentCwd
    const added = await window.api.kb.addFile(cwd, filePath)
    if (!added.ok) { alert(added.error); return }
    await runDistill(cwd, { kind: 'file', relPath: added.relPath })
  }

  async function runDistill(cwd, source) {
    kbBusy = true
    fichaDrop.classList.add('dragover')
    if (stopProgress) { stopProgress(); stopProgress = null }
    stopProgress = window.api.kb.onProgress(({ stage, detail }) => {
      fichaDrop.textContent = `⏳ ${stage}${detail ? ' — ' + detail : ''}`
    })
    try {
      const res = await window.api.kb.distill(cwd, source)
      reportKbResult(res)
    } finally {
      if (stopProgress) { stopProgress(); stopProgress = null }
      kbBusy = false
      fichaDrop.classList.remove('dragover')
      fichaDrop.textContent = '⬇ Arrastra un PDF, documento o audio · o haz clic para elegir'
      await refreshFichas()
    }
  }

  btnNewFicha.addEventListener('click', () => {
    if (!confirmDiscard(isFichaDirty(), 'La ficha abierta')) return
    closeFichaEditor()
    fichaUrlInput.scrollIntoView({ block: 'nearest' })
    fichaUrlInput.focus()
  })

  fichaDrop.addEventListener('click', () => { if (!kbBusy) pickAndDistillFile() })
  fichaDrop.addEventListener('dragover', (e) => { e.preventDefault(); if (!kbBusy) fichaDrop.classList.add('dragover') })
  fichaDrop.addEventListener('dragleave', () => { if (!kbBusy) fichaDrop.classList.remove('dragover') })
  fichaDrop.addEventListener('drop', async (e) => {
    e.preventDefault()
    if (!kbBusy) fichaDrop.classList.remove('dragover')
    if (kbBusy) return
    const file = e.dataTransfer.files[0]
    if (!file) return
    const filePath = window.api.getPathForFile(file)
    if (filePath) await addAndDistillFile(filePath)
  })
  fichaUrlInput.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || kbBusy || !fichaUrlInput.value.trim()) return
    const url = fichaUrlInput.value.trim()
    fichaUrlInput.value = ''
    await runDistill(currentCwd, { kind: 'url', url })
  })

  // --- Aplicar a sesión ------------------------------------------------------

  btnApplySession.addEventListener('click', async () => {
    // Siempre el proyecto ACTIVO ahora, no el último que se listó: aplicar
    // las fichas de otro proyecto a esta sesión es el fallo que se cerró.
    const cwd = await resolveActiveCwd()
    if (!cwd) return
    const data = await window.api.kb.list(cwd)
    const relPaths = data.ok ? data.fichas.filter((f) => f.active).map((f) => f.relPath) : []
    if (!relPaths.length) { alert('No hay fichas activas que aplicar'); return }
    const res = await window.api.kb.applyToSession(cwd, relPaths)
    if (!res.ok) { alert(res.error); return }
    const original = btnApplySession.textContent
    btnApplySession.textContent = '✓ Aplicado'
    setTimeout(() => { btnApplySession.textContent = original }, 1500)
  })

  window.__contentTabs = { setActiveTab }
})()
