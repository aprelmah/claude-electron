const fs = require('fs')
const http = require('http')
const https = require('https')
const path = require('path')
const os = require('os')

// Instrucción de la app para las consultas que llegan por Telegram. Va como
// system prompt (--append-system-prompt), nunca concatenada al mensaje: pegada
// delante se convertía en el primer turno de la conversación y Claude Code
// titulaba la sesión con ella.
const TELEGRAM_FILE_HINT = '[Sistema: si el usuario pide un archivo, búscalo con `find ~ -name "*palabraclave*" -not -path "*/node_modules/*" 2>/dev/null` si no sabes la ruta exacta. Cuando lo encuentres, incluye al final de tu respuesta [ARCHIVO:/ruta/completa/al/archivo.ext] — solo si el archivo existe de verdad.]'

const { sanitizeChannelText } = require('./main/untrusted-input')
const { formatHealthReport } = require('./main/health-watchdog')

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function _atomicWriteJsonSync(filePath, data) {
  // SEC-H1: 0o600 — telegram-sessions/state guardan sessionId enlazado a chat.
  const tmp = `${filePath}.tmp`
  const json = JSON.stringify(data, null, 2)
  fs.writeFileSync(tmp, json, { encoding: 'utf-8', mode: 0o600 })
  fs.renameSync(tmp, filePath)
  try { fs.chmodSync(filePath, 0o600) } catch {}
}

function splitByLimit(text, limit = 3500) {
  const out = []
  let rest = text
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit)
    if (cut < Math.floor(limit * 0.4)) cut = limit
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest.trim()) out.push(rest)
  return out
}

function normalizeAllowedUsers(input) {
  if (Array.isArray(input)) {
    return new Set(input.map((x) => String(x).trim()).filter(Boolean))
  }
  if (typeof input === 'string') {
    return new Set(input.split(/[,\s]+/g).map((x) => x.trim()).filter(Boolean))
  }
  return new Set()
}

function createAbortError() {
  const err = new Error('Request aborted')
  err.name = 'AbortError'
  return err
}

// Plazo duro por petición (auditoría 2026-12): tras reposo o cambio de red un
// socket medio abierto no da ni error ni datos, y sin plazo getUpdates colgaba
// el bucle PARA SIEMPRE y un sendMessage bloqueaba la cola del chat igual.
// Nombre ≠ 'AbortError' a propósito: el bucle de lectura sale con un abort y
// en cambio un timeout es transitorio (pausa y reintenta).
const REQUEST_TIMEOUT_MS = 30000
// getUpdates es long-poll: el servidor calla `timeout` s por diseño.
const POLL_TIMEOUT_GRACE_MS = 45000
// Descargas: plazo base + proporcional al tamaño a este ritmo mínimo, para no
// matar un audio grande en una red lenta.
const DOWNLOAD_MIN_BYTES_PER_SEC = 64 * 1024
// Reintento del arranque (getMe) sin red: 5 s → 60 s.
const CONNECT_RETRY_MIN_MS = 5000
const CONNECT_RETRY_MAX_MS = 60000
// 429 al enviar: se espera lo que pide Telegram y se reintenta EL MISMO bloque,
// con tope para no bloquear la cola del chat indefinidamente.
const SEND_MAX_ATTEMPTS = 3
const SEND_MAX_RETRY_AFTER_SEC = 60

function createTimeoutError(what, ms) {
  const err = new Error(`Telegram ${what}: sin respuesta en ${Math.round(ms / 100) / 10} s`)
  err.name = 'TimeoutError'
  err.code = 'ETIMEDOUT'
  return err
}

// Arma el plazo sobre una petición en vuelo. `fail` rechaza la promesa ANTES
// del destroy: así el llamante ve siempre el TimeoutError y no el ECONNRESET
// genérico que el destroy pueda emitir después. `extend` reprograma el plazo
// (las descargas lo amplían al conocer su tamaño).
function armDeadline(req, ms, what, fail) {
  let timer = null
  const arm = (next) => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      const err = createTimeoutError(what, next)
      fail(err)
      req.destroy(err)
    }, next)
  }
  arm(ms)
  req.on('close', () => clearTimeout(timer))
  return { extend: arm }
}

function transportFor(target) {
  // http solo lo usan los tests contra un servidor local; la app siempre
  // construye URLs https://api.telegram.org.
  return target.protocol === 'http:' ? http : https
}

function abortablePause(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return }
    const done = () => {
      clearTimeout(t)
      if (signal) signal.removeEventListener('abort', done)
      resolve()
    }
    const t = setTimeout(done, ms)
    if (signal) signal.addEventListener('abort', done, { once: true })
  })
}

const MAX_MESSAGE_LEN = 3800

// Cuerpo multipart/form-data a mano (sin dependencias): lo que pide la API de
// Telegram para subir ficheros locales (sendVoice). Puro y exportado para test.
function buildMultipartBody(fields, fileField) {
  const boundary = '----poweragent' + Math.random().toString(36).slice(2) + Date.now().toString(36)
  const parts = []
  for (const [name, value] of Object.entries(fields || {})) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  }
  if (fileField) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${fileField.name}"; filename="${fileField.filename}"\r\nContent-Type: ${fileField.contentType}\r\n\r\n`))
    parts.push(fileField.buffer)
    parts.push(Buffer.from('\r\n'))
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`))
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` }
}

class TelegramStream {
  constructor(bridge, chatId, messageId) {
    this.bridge = bridge
    this.chatId = chatId
    this.messageId = messageId
    this.buffer = ''
    this.lastEditedText = ''
    this.lastEditAt = 0
    this.flushScheduled = false
    this.flushTimer = null
    this.editing = false
    this.editingPromise = null
    this.MIN_INTERVAL = 1500
    this.MIN_CHARS = 80
    this.MAX_LEN = MAX_MESSAGE_LEN
    this.closed = false
  }

  appendText(text) {
    if (!text || this.closed) return
    this.buffer += text
    this._maybeFlush()
  }

  appendStatus(line) {
    if (this.closed) return
    this.buffer += (this.buffer ? '\n' : '') + line
    this._maybeFlush(true)
  }

  _maybeFlush(force = false) {
    if (this.flushScheduled) return
    if (this.closed) return
    const now = Date.now()
    const sinceEdit = now - this.lastEditAt
    const newChars = this.buffer.length - this.lastEditedText.length
    if (force || sinceEdit >= this.MIN_INTERVAL || newChars >= this.MIN_CHARS) {
      this.flushScheduled = true
      const delay = Math.max(0, this.MIN_INTERVAL - sinceEdit)
      this.flushTimer = setTimeout(() => {
        this.flushScheduled = false
        this.flushTimer = null
        if (this.closed) return
        this._flush().catch(() => {})
      }, force ? 0 : delay)
    }
  }

  _cancelPendingFlush() {
    if (this.flushTimer) {
      try { clearTimeout(this.flushTimer) } catch {}
      this.flushTimer = null
    }
    this.flushScheduled = false
  }

  async _flush() {
    if (this.editing) return
    if (this.closed) return
    let text = this.buffer.trim()
    if (!text) return
    if (text === this.lastEditedText) return

    this.editing = true
    const work = (async () => {
      try {
        if (!this.messageId) {
          const head = text.slice(0, this.MAX_LEN)
          const sent = await this.bridge._sendMessage(this.chatId, head)
          this.messageId = sent?.message_id || null
          this.lastEditedText = head
        } else if (text.length > this.MAX_LEN) {
          const head = text.slice(0, this.MAX_LEN)
          await this.bridge._editMessage(this.chatId, this.messageId, head)
          const rest = text.slice(this.MAX_LEN)
          const newMsg = await this.bridge._sendMessage(this.chatId, rest.slice(0, this.MAX_LEN) || '...')
          this.messageId = newMsg?.message_id || this.messageId
          this.buffer = rest
          this.lastEditedText = rest.slice(0, this.MAX_LEN)
        } else {
          await this.bridge._editMessage(this.chatId, this.messageId, text)
          this.lastEditedText = text
        }
        this.lastEditAt = Date.now()
      } catch (err) {
        const desc = String(err?.description || err?.message || '')
        if (/not modified/i.test(desc)) {
          this.lastEditedText = text
        } else if (/retry after/i.test(desc) && err?.parameters?.retry_after) {
          await sleep((err.parameters.retry_after + 0.2) * 1000)
        } else {
          // silencioso: no spamear errores
        }
      } finally {
        this.editing = false
        this.editingPromise = null
      }
    })()
    this.editingPromise = work
    return work
  }

  async finalize(extra) {
    if (extra) this.buffer += (this.buffer ? '\n\n' : '') + extra
    this.closed = true
    this._cancelPendingFlush()
    // Espera a que cualquier _flush en curso termine antes de decidir
    // si enviar/editar. Sin esto, se produce una race condition donde
    // _flush y finalize ambos llaman a _sendMessage porque ven messageId=null.
    if (this.editingPromise) {
      try { await this.editingPromise } catch {}
    }
    let text = this.buffer.trim()
    if (!text) text = '(sin respuesta)'
    text = await this.bridge._extractAndSendFiles(this.chatId, text)
    const blocks = splitByLimit(text, this.MAX_LEN)
    if (!blocks.length) blocks.push(text)
    // `next` = primer bloque AÚN NO entregado. Antes, un fallo a mitad (p. ej.
    // 429 en el bloque 3) caía en un catch que reenviaba text.slice(0, MAX_LEN):
    // el principio duplicado y el resto perdido (auditoría 2026-12).
    let next = 0
    try {
      if (this.messageId) {
        // Con mensaje ya en pantalla, el primer bloque se EDITA en él.
        if (blocks[0] !== this.lastEditedText) {
          try {
            await this.bridge._withRetryAfter(() => this.bridge._editMessage(this.chatId, this.messageId, blocks[0]))
          } catch (err) {
            const desc = String(err?.description || err?.message || '')
            // "not modified" = ya se ve tal cual: entregado, se sigue.
            if (!/not modified/i.test(desc)) throw err
          }
        }
        next = 1
      }
      for (; next < blocks.length; next++) {
        const sent = await this.bridge._sendMessage(this.chatId, blocks[next])
        if (!this.messageId && sent?.message_id) this.messageId = sent.message_id
      }
    } catch {
      // Último intento con lo NO entregado, como mensajes nuevos y desde donde
      // se cortó; al primer fallo se para (sin red no tiene sentido insistir).
      for (let i = next; i < blocks.length; i++) {
        try { await this.bridge._sendMessage(this.chatId, blocks[i]) } catch { break }
      }
    }
  }
}

// Ventana del "siguiente mensaje = nombre del proyecto" tras tocar ➕. Sin
// TTL, un ➕ olvidado convertiría en carpeta la primera frase del día siguiente.
const PROJECT_NAME_ARM_TTL_MS = 5 * 60 * 1000

class TelegramBridge {
  constructor({
    tmpDir,
    stateDir,
    onTranscribeFile,
    onMakeVoiceNote,
    onRunQuery,
    onGetActiveCli,
    onGetCwd,
    onSetCli,
    onUnlinkRelay,
    onGetLinkStatus,
    onGetTelegramModel,
    onSetTelegramModel,
    onStatus,
    onSemanticInput,
    onSemanticOutput,
    onOpenTaskSession,
    onListProjects,
    onListSessions,
    onPairingRequest,
    onRunDoctor,
    onListTasks,
    onRunTaskNow,
    onListAutomations,
    onRunAutomationNow,
    onCreateProject
  }) {
    this.tmpDir = tmpDir
    this.stateDir = stateDir || tmpDir
    this.onTranscribeFile = onTranscribeFile
    this.onMakeVoiceNote = onMakeVoiceNote
    this.onRunQuery = onRunQuery
    this.onGetActiveCli = onGetActiveCli
    this.onGetCwd = onGetCwd
    this.onSetCli = onSetCli
    this.onUnlinkRelay = onUnlinkRelay
    this.onGetLinkStatus = onGetLinkStatus
    this.onGetTelegramModel = onGetTelegramModel
    this.onSetTelegramModel = onSetTelegramModel
    this.onStatus = onStatus
    this.onSemanticInput = onSemanticInput
    this.onSemanticOutput = onSemanticOutput
    this.onOpenTaskSession = onOpenTaskSession
    this.onPairingRequest = onPairingRequest
    this.onRunDoctor = onRunDoctor
    this.onListTasks = onListTasks
    this.onRunTaskNow = onRunTaskNow
    this.onListAutomations = onListAutomations
    this.onRunAutomationNow = onRunAutomationNow
    this.onCreateProject = onCreateProject
    this.onListProjects = onListProjects
    this.onListSessions = onListSessions
    this.lastRunByChat = new Map()
    // Último listado de /proyecto o /sesiones por chat: los botones inline
    // llevan índices (callback_data máx. 64 bytes), aquí vive el mapeo real.
    this.pendingPickers = new Map()

    this.config = null
    // running = el bridge DEBE estar vivo (ciclo de vida); polling = el bucle
    // de getUpdates existe de verdad. Hacia fuera solo se dice "running" con
    // las dos: sin red al arrancar el doctor lo daba por bueno sin bucle.
    this.running = false
    this.polling = false
    this.loopPromise = null
    // Un AbortController por arranque: stop() corta petición en vuelo, pausas
    // y reintentos de golpe.
    this.abortController = null
    // Generación del bucle: un bucle (o reintento) cuya generación ya no es la
    // vigente se retira aunque al despertar vea running=true otra vez.
    this.loopGen = 0
    this._pollErrored = false
    this.offset = 0

    // Plazos y pausas: instancia para que los tests los bajen a milisegundos.
    this.requestTimeoutMs = REQUEST_TIMEOUT_MS
    this.pollTimeoutGraceMs = POLL_TIMEOUT_GRACE_MS
    this.downloadMinBytesPerSec = DOWNLOAD_MIN_BYTES_PER_SEC
    this.connectRetryMinMs = CONNECT_RETRY_MIN_MS
    this.connectRetryMaxMs = CONNECT_RETRY_MAX_MS
    this.pollErrorPauseMs = null // null = las pausas de siempre por tipo de error
    this.stopWaitMs = 1000
    this._sleep = sleep

    this.allowedUsers = new Set()
    this.activeStreams = new Map()
    this.chatQueues = new Map()

    try { fs.mkdirSync(this.stateDir, { recursive: true }) } catch {}

    this.sessionsPath = path.join(this.stateDir, 'telegram-sessions.json')
    this.statePath = path.join(this.stateDir, 'telegram-state.json')
    this._migrateLegacyStateFromTmp()
    this.sessions = this._loadSessions()
    this.offset = this._loadOffset()

    this.botUsername = ''
    this.lastError = ''
    this.lastInfo = 'Telegram desactivado'
    this.startedAt = 0
  }

  _migrateLegacyStateFromTmp() {
    if (this.tmpDir === this.stateDir) return
    for (const name of ['telegram-sessions.json', 'telegram-state.json']) {
      const legacy = path.join(this.tmpDir, name)
      const target = path.join(this.stateDir, name)
      try {
        if (fs.existsSync(legacy) && !fs.existsSync(target)) {
          fs.copyFileSync(legacy, target)
        }
      } catch {}
    }
  }

  _loadSessions() {
    try {
      if (!fs.existsSync(this.sessionsPath)) return {}
      const raw = fs.readFileSync(this.sessionsPath, 'utf-8')
      const data = JSON.parse(raw)
      return data && typeof data === 'object' ? data : {}
    } catch {
      return {}
    }
  }

  _saveSessions() {
    try {
      _atomicWriteJsonSync(this.sessionsPath, this.sessions)
    } catch {}
  }

  _loadOffset() {
    try {
      if (!fs.existsSync(this.statePath)) return 0
      const raw = fs.readFileSync(this.statePath, 'utf-8')
      const data = JSON.parse(raw)
      const v = Number(data?.offset)
      return Number.isFinite(v) && v >= 0 ? v : 0
    } catch {
      return 0
    }
  }

  _saveOffset() {
    try {
      _atomicWriteJsonSync(this.statePath, { offset: this.offset, updatedAt: Date.now() })
    } catch {}
  }

  _getSessionId(chatId, cli) {
    return this.sessions?.[String(chatId)]?.[cli] || null
  }

  _setSessionId(chatId, cli, sessionId) {
    if (!sessionId) return
    const key = String(chatId)
    this.sessions[key] = this.sessions[key] || {}
    if (this.sessions[key][cli] === sessionId) return
    this.sessions[key][cli] = sessionId
    this._saveSessions()
  }

  _clearSessions(chatId) {
    delete this.sessions[String(chatId)]
    this._saveSessions()
  }

  _getChatCwd(chatId) {
    const v = this.sessions?.[String(chatId)]?.cwd
    return typeof v === 'string' && v.trim() ? v : null
  }

  _setChatCwd(chatId, cwd) {
    if (!cwd || typeof cwd !== 'string') return
    const key = String(chatId)
    this.sessions[key] = this.sessions[key] || {}
    if (this.sessions[key].cwd === cwd) return
    this.sessions[key].cwd = cwd
    this._saveSessions()
  }

  // Olvida las conversaciones del chat pero conserva el proyecto elegido.
  _clearChatSessionIds(chatId) {
    const key = String(chatId)
    const cur = this.sessions[key]
    if (!cur) return
    const cwd = typeof cur.cwd === 'string' && cur.cwd.trim() ? cur.cwd : null
    if (cwd) this.sessions[key] = { cwd }
    else delete this.sessions[key]
    this._saveSessions()
  }

  getStatus() {
    return {
      running: this.running && this.polling,
      connecting: this.running && !this.polling,
      botUsername: this.botUsername,
      lastError: this.lastError,
      lastInfo: this.lastInfo,
      activeChats: Object.keys(this.sessions),
      startedAt: this.startedAt
    }
  }

  // ── API pública para "transferir sesión app → Telegram" ──
  getFirstAllowedUserId() {
    if (!this.allowedUsers || this.allowedUsers.size === 0) return null
    return [...this.allowedUsers][0]
  }

  adoptSession(chatId, cli, sessionId) {
    if (!chatId || !sessionId) return false
    const c = (cli === 'codex') ? 'codex' : 'claude'
    this._setSessionId(chatId, c, sessionId)
    return true
  }

  getSessionId(chatId, cli) {
    if (!chatId) return null
    const c = (cli === 'codex') ? 'codex' : 'claude'
    return this._getSessionId(String(chatId), c)
  }

  async sendMessageTo(chatId, text) {
    if (!this.running) throw new Error('Telegram bridge no está corriendo')
    return this._sendMessage(chatId, text)
  }

  _emitStatus() {
    this.onStatus?.(this.getStatus())
  }

  _setError(error) {
    this.lastError = String(error || 'Error desconocido')
    this.lastInfo = 'Telegram con error'
    this._emitStatus()
  }

  async applyConfig(telegramConfig) {
    const cfg = {
      enabled: Boolean(telegramConfig?.enabled),
      botToken: typeof telegramConfig?.botToken === 'string' ? telegramConfig.botToken.trim() : '',
      allowedUsers: normalizeAllowedUsers(telegramConfig?.allowedUsers)
    }
    this.config = cfg

    if (!cfg.enabled) {
      await this.stop()
      this.lastError = ''
      this.lastInfo = 'Telegram desactivado'
      this._emitStatus()
      return { ok: true, running: false, message: this.lastInfo }
    }

    if (!cfg.botToken) {
      await this.stop()
      this._setError('Telegram activado pero falta el BOT TOKEN.')
      return { ok: false, running: false, error: this.lastError }
    }

    if (!cfg.allowedUsers.size) {
      await this.stop()
      this._setError('Telegram activado pero falta allowed users.')
      return { ok: false, running: false, error: this.lastError }
    }

    this.allowedUsers = cfg.allowedUsers

    try {
      await this.start()
      // Sin red, start() NO falla: deja reintentos en marcha. La config está
      // guardada y el bridge sigue en ello → ok, pero running dice la verdad.
      return { ok: true, running: this.getStatus().running, message: this.lastInfo }
    } catch (err) {
      this._setError(err?.message || err)
      return { ok: false, running: false, error: this.lastError }
    }
  }

  _isCurrentLoop(gen) {
    return this.running && this.loopGen === gen
  }

  // Token inválido (401) o mal formado (404): error de CONFIG, reintentar no
  // lo arregla. Todo lo demás (DNS, reset, timeout, 5xx, 429) es transitorio.
  _isFatalConnectError(err) {
    const code = Number(err?.httpStatus || err?.errorCode || err?.response?.error_code || 0)
    return code === 401 || code === 404
  }

  async start() {
    await this.stop()
    if (!this.config?.enabled) return

    const gen = ++this.loopGen
    const life = new AbortController()
    this.abortController = life
    this.running = true
    this.polling = false
    this.lastError = ''
    this.lastInfo = 'Conectando Telegram...'
    this.startedAt = Date.now()
    this._emitStatus()

    try {
      await this._connect(gen, life.signal)
    } catch (err) {
      if (!this._isCurrentLoop(gen)) return
      if (this._isFatalConnectError(err)) {
        this.running = false
        throw err
      }
      // Sin red al arrancar (Mac recién encendido, Wi-Fi tardía): main.js
      // llama a start() UNA vez, así que el reintento vive aquí — antes el
      // bridge quedaba muerto hasta reiniciar la app.
      this.loopPromise = this._retryConnect(gen, life.signal, err)
    }
  }

  // deleteWebhook + getMe y, si sigue siendo el arranque vigente, nace el bucle.
  async _connect(gen, signal) {
    await this._api('deleteWebhook', {}, signal)
    const me = await this._api('getMe', {}, signal)
    if (!this._isCurrentLoop(gen)) return
    this.botUsername = me?.username || ''
    // Menú nativo de Telegram (botón ≡ junto al campo de texto). Best effort:
    // si falla, el bot funciona igual con comandos escritos.
    try { await this._registerCommandMenu() } catch {}
    if (!this._isCurrentLoop(gen)) return
    this.polling = true
    this._pollErrored = false
    this.lastError = ''
    this.lastInfo = this._activeInfo()
    this._emitStatus()

    this.loopPromise = this._pollLoop(gen, signal)
  }

  _activeInfo() {
    return this.botUsername ? `Telegram activo (@${this.botUsername})` : 'Telegram activo'
  }

  async _retryConnect(gen, signal, firstErr) {
    let delay = this.connectRetryMinMs
    let err = firstErr
    while (this._isCurrentLoop(gen)) {
      this.polling = false
      this.lastError = `Sin conexión con Telegram: ${err?.message || err}`
      this.lastInfo = `Reconectando Telegram (reintento en ${Math.round(delay / 1000)} s)...`
      this._emitStatus()
      await this._pause(delay, signal)
      if (!this._isCurrentLoop(gen)) return
      try {
        await this._connect(gen, signal)
        return
      } catch (e) {
        if (!this._isCurrentLoop(gen)) return
        if (this._isFatalConnectError(e)) {
          this.running = false
          this._setError(e?.message || e)
          return
        }
        err = e
        delay = Math.min(delay * 2, this.connectRetryMaxMs)
      }
    }
  }

  // Espera que stop() corta en seco (aborta el signal del arranque).
  _pause(ms, signal) {
    return abortablePause(ms, signal)
  }

  async stop() {
    this.running = false
    this.polling = false
    // Retira el bucle/reintento vigente aunque esté dormido: al despertar verá
    // otra generación y saldrá, aunque un start() posterior ponga running=true.
    this.loopGen++
    if (this.abortController) {
      try { this.abortController.abort() } catch {}
      this.abortController = null
    }
    for (const ctrl of this.activeStreams.values()) {
      try { ctrl.abort() } catch {}
    }
    this.activeStreams.clear()
    this.chatQueues.clear()
    if (this.loopPromise) {
      try { await Promise.race([this.loopPromise, sleep(this.stopWaitMs)]) } catch {}
      this.loopPromise = null
    }
  }

  async _pollLoop(gen, signal) {
    while (this._isCurrentLoop(gen)) {
      try {
        const updates = await this._api(
          'getUpdates',
          { offset: this.offset, timeout: 30, allowed_updates: ['message', 'callback_query'] },
          signal
        )
        if (!this._isCurrentLoop(gen)) break
        // Recuperado tras un error del propio bucle (red, timeout): sin esto el
        // estado quedaba "con error" para siempre aunque todo funcionara.
        if (this._pollErrored) {
          this._pollErrored = false
          this.lastError = ''
          this.lastInfo = this._activeInfo()
          this._emitStatus()
        }
        let advanced = false
        for (const update of updates) {
          const next = (update.update_id || 0) + 1
          if (next > this.offset) {
            this.offset = next
            advanced = true
          }
          this._handleUpdate(update).catch((err) => this._setError(err?.message || err))
        }
        if (advanced) this._saveOffset()
      } catch (err) {
        if (!this._isCurrentLoop(gen)) break
        if (err?.name === 'AbortError') break
        this._pollErrored = true

        if (this._isConflictError(err)) {
          const description = this._getErrorDescription(err)
          const webhookConflict = /webhook/i.test(description)
          if (webhookConflict) {
            try {
              await this._api('deleteWebhook', { drop_pending_updates: true }, signal)
            } catch {}
            this.lastError = `Telegram 409: ${description || 'conflicto con webhook'}`
            this.lastInfo = 'Reconectando Telegram (limpiando webhook)...'
            this._emitStatus()
            await this._pause(this.pollErrorPauseMs ?? 1400, signal)
            continue
          }

          this._setError(
            `Telegram 409: otro proceso usa este bot. Cierra otras instancias/bridges con este token.${description ? ` Detalle: ${description}` : ''}`
          )
          await this._pause(this.pollErrorPauseMs ?? 2500, signal)
          continue
        }

        // Incluye el TimeoutError de _postJson: transitorio, pausa y reintenta.
        this._setError(err?.message || err)
        await this._pause(this.pollErrorPauseMs ?? 1800, signal)
      }
    }
    if (this.loopGen === gen) this.polling = false
  }

  async _handleUpdate(update) {
    if (update?.callback_query) {
      await this._handleCallback(update.callback_query)
      return
    }
    const message = update?.message
    if (!message) return

    const chatId = message?.chat?.id
    const fromId = String(message?.from?.id || '')
    if (!chatId) return

    if (!this.allowedUsers.has(fromId)) {
      await this._handleUnauthorized(chatId, message, fromId)
      return
    }

    if (message.voice?.file_id) {
      await this._handleVoice(chatId, message.voice.file_id)
      return
    }

    if (message.photo?.length) {
      const largest = message.photo[message.photo.length - 1]
      await this._handlePhoto(chatId, largest.file_id, message.caption || '')
      return
    }

    const text = (message.text || '').trim()
    if (!text) return

    if (text.startsWith('/')) {
      // Cualquier comando DESARMA el "siguiente mensaje = nombre de proyecto"
      // (one-shot a propósito; el resto de pickers sobreviven a comandos).
      const armed = this.pendingPickers.get(String(chatId))
      if (armed?.type === 'project-name') this.pendingPickers.delete(String(chatId))
      await this._handleCommand(chatId, text)
      return
    }

    const armed = this.pendingPickers.get(String(chatId))
    if (armed?.type === 'project-name') {
      this.pendingPickers.delete(String(chatId))
      if (Date.now() - (armed.ts || 0) < PROJECT_NAME_ARM_TTL_MS) {
        await this._createProjectFlow(chatId, text)
        return
      }
      // Caducó: el mensaje era otra cosa — sigue su camino normal.
    }

    await this._enqueueQuery(chatId, text)
  }

  // Desconocido: con emparejamiento configurado (estilo Hermes), recibe un
  // código de 6 dígitos que el dueño aprueba en Configuración → Telegram.
  // El mismo usuario insistiendo recibe el MISMO código (el manager lo
  // garantiza), así que esto no fabrica códigos a demanda de un spammer.
  // Sin hook, o si el hook peta: rechazo legacy de siempre.
  async _handleUnauthorized(chatId, message, fromId) {
    let res = null
    if (typeof this.onPairingRequest === 'function') {
      try {
        res = await this.onPairingRequest({
          userId: fromId,
          chatId: String(chatId),
          username: message?.from?.username || '',
          firstName: message?.from?.first_name || ''
        })
      } catch { res = null }
    }
    if (res?.ok && res.code) {
      await this._sendMessage(chatId, `Código de vinculación: ${res.code}\nPide al dueño que lo apruebe en POWER-AGENT (Configuración → Telegram). Caduca en 10 minutos.`)
      return
    }
    if (res?.reason === 'rate-limited') {
      await this._sendMessage(chatId, 'Demasiadas solicitudes pendientes. Inténtalo más tarde.')
      return
    }
    await this._sendMessage(chatId, 'No autorizado. Pide que te añadan a allowed users.')
  }

  _enqueueQuery(chatId, prompt, opts) {
    // Saneado de canal (untrusted-input.js): el emisor está allowlisted, pero
    // el texto puede venir reenviado/pegado con Unicode invisible o escapes de
    // terminal, y esto acaba en un PTY con bypassPermissions. Solo limpieza;
    // sin bloqueo — quien manda aquí es Luismi.
    const scan = sanitizeChannelText(prompt)
    if (scan.findings.length) {
      try { console.warn('[telegram] entrada saneada:', scan.findings.map((f) => f.type).join(', ')) } catch {}
    }
    prompt = scan.text
    return this._chainForChat(chatId, () => this._runQuery(chatId, prompt, opts))
  }

  // Encola `fn` en LA MISMA cola por chat que los mensajes del bridge y
  // devuelve lo que devuelva. Para turnos que entran por otra puerta (el
  // «Continuar» del bot de avisos): fuera de la cola salían dos --resume de
  // la misma sesión a la vez y la conversación se bifurcaba. Sin saneado ni
  // lógica extra: eso es cosa de quien llama.
  runInChatQueue(chatId, fn) {
    return this._chainForChat(chatId, fn)
  }

  // Clave SIEMPRE en texto: Telegram da chat.id como número y main.js suele
  // pasar String(chatId); con claves mixtas serían dos colas para un chat.
  // Un fallo de un trabajo no rompe la cola (el siguiente arranca igual).
  _chainForChat(chatId, fn) {
    const key = String(chatId)
    const prev = this.chatQueues.get(key) || Promise.resolve()
    const next = prev.catch(() => {}).then(() => fn())
    this.chatQueues.set(key, next)
    next.catch(() => {}).finally(() => {
      if (this.chatQueues.get(key) === next) this.chatQueues.delete(key)
    })
    return next
  }

  async _runQuery(chatId, prompt, opts = {}) {
    if (!this.running) return
    // Audio va, audio viene: la consulta que entró como nota de voz responde
    // con nota de voz (si hay onMakeVoiceNote; si no, texto de siempre).
    const voiceReply = !!(opts?.voiceReply && typeof this.onMakeVoiceNote === 'function')
    const cli = (await this.onGetActiveCli?.()) || 'claude'
    const sessionId = this._getSessionId(chatId, cli)
    const promptText = String(prompt || '')
    try {
      this.onSemanticInput?.({
        chatId: String(chatId),
        cli,
        sessionId: sessionId || null,
        prompt: promptText
      })
    } catch {}

    if (this.activeStreams.has(chatId)) {
      try { this.activeStreams.get(chatId).abort() } catch {}
    }
    const abortController = new AbortController()
    this.activeStreams.set(chatId, abortController)

    const accion = voiceReply ? 'record_voice' : 'typing'
    this._sendChatAction(chatId, accion).catch(() => {})
    const typingInterval = setInterval(() => {
      this._sendChatAction(chatId, accion).catch(() => {})
    }, 4000)

    // En modo voz NO se streamea texto: se acumula y al final sale como nota
    // de voz (o como texto de fallback, entero, si la síntesis falla).
    const stream = voiceReply ? null : new TelegramStream(this, chatId, null)
    let voiceBuf = ''
    let runOk = false
    let runError = ''
    let resolvedSessionId = sessionId || null

    try {
      // Instrucción de la app, no mensaje del usuario: viaja como system prompt.
      // Pegada delante del prompt se convertía en el primer turno de la
      // conversación, y Claude Code titula la sesión con él — todas las sesiones
      // abiertas desde Telegram salían llamadas "[Sistema: si el usuario pide un
      // archivo…" y no se distinguían en el picker.
      const result = await this.onRunQuery?.({
        cli,
        prompt,
        appendSystemPrompt: TELEGRAM_FILE_HINT,
        userPrompt: prompt,
        chatId: String(chatId),
        sessionId,
        chatCwd: this._getChatCwd(chatId),
        signal: abortController.signal,
        onText: (text) => { if (voiceReply) voiceBuf += text; else stream.appendText(text) },
        onToolUse: (name) => { if (!voiceReply) stream.appendStatus(`[${name}]`) },
        onSessionId: (id) => this._setSessionId(chatId, cli, id)
      })
      if (result?.sessionId) this._setSessionId(chatId, cli, result.sessionId)
      resolvedSessionId = result?.sessionId || this._getSessionId(chatId, cli) || resolvedSessionId
      runOk = true
      clearInterval(typingInterval)
      // Pie de contexto: hace visible al instante cualquier cruce de sesiones
      // ("qué raro responde" → se ve el proyecto/sesión equivocados). Solo si
      // hay respuesta real: sobre "(sin respuesta)" no aporta y confunde.
      const footer = this._contextFooter(chatId, cli)
      if (voiceReply) {
        await this._deliverVoiceReply(chatId, voiceBuf.trim() || String(result?.text || '').trim(), footer)
      } else {
        await stream.finalize(footer && stream.buffer.trim() ? footer : undefined)
      }
    } catch (err) {
      runError = err?.message || String(err)
      clearInterval(typingInterval)
      const cierre = err?.name === 'AbortError' ? '(cancelado)' : `Error: ${err?.message || err}`
      if (voiceReply) {
        try { await this._sendMessage(chatId, cierre) } catch {}
      } else {
        await stream.finalize(cierre)
      }
    } finally {
      clearInterval(typingInterval)
      if (this.activeStreams.get(chatId) === abortController) {
        this.activeStreams.delete(chatId)
      }
      try {
        this.onSemanticOutput?.({
          chatId: String(chatId),
          cli,
          sessionId: resolvedSessionId || this._getSessionId(chatId, cli) || null,
          prompt: promptText,
          ok: runOk,
          error: runError
        })
      } catch {}
    }
  }

  // Entrega la respuesta de un turno que entró por voz: nota de voz con el
  // pie de contexto como caption; si la síntesis falla o devuelve null, el
  // texto completo de fallback (con pie). El .ogg lo borra siempre este método.
  async _deliverVoiceReply(chatId, texto, footer) {
    if (!texto) {
      try { await this._sendMessage(chatId, '(sin respuesta)') } catch {}
      return
    }
    let enviado = false
    let oggPath = null
    try {
      oggPath = await this.onMakeVoiceNote(texto)
      if (oggPath) {
        await this._sendVoiceNote(chatId, oggPath, footer || undefined)
        enviado = true
      }
    } catch (err) {
      console.warn('[telegram] nota de voz fallida, caigo a texto:', err?.message || err)
    } finally {
      if (oggPath) { try { fs.unlinkSync(oggPath) } catch {} }
    }
    if (!enviado) {
      const completo = footer ? `${texto}\n\n${footer}` : texto
      for (const parte of splitByLimit(completo, MAX_MESSAGE_LEN)) {
        try { await this._sendMessage(chatId, parte) } catch {}
      }
    }
  }

  async _sendVoiceNote(chatId, filePath, caption) {
    const buffer = fs.readFileSync(filePath)
    const fields = { chat_id: String(chatId) }
    if (caption) fields.caption = String(caption).slice(0, 1024)
    return this._apiUpload('sendVoice', fields, { name: 'voice', filename: 'nota.ogg', contentType: 'audio/ogg', buffer })
  }

  // Como _api pero multipart/form-data: la única vía para subir un fichero
  // local a la API de Telegram sin dependencias.
  async _apiUpload(method, fields, fileField) {
    const token = this.config?.botToken
    if (!token) throw new Error('Bot token no configurado.')
    const { body, contentType } = buildMultipartBody(fields, fileField)
    const data = await new Promise((resolve, reject) => {
      const target = new URL(`https://api.telegram.org/bot${token}/${method}`)
      const req = https.request({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || 443,
        path: target.pathname,
        method: 'POST',
        headers: { 'Content-Type': contentType, 'Content-Length': body.length }
      }, (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('error', reject)
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8'))) }
          catch (err) { reject(err) }
        })
      })
      // Subida colgada = cola del chat colgada: plazo proporcional al cuerpo.
      armDeadline(req, this._uploadTimeoutMs(body.length), method, reject)
      req.on('error', reject)
      req.end(body)
    })
    if (!data.ok) {
      const err = new Error(`Telegram ${method}: ${data.description || 'error'}`)
      err.description = data.description
      err.errorCode = data.error_code
      err.parameters = data.parameters
      throw err
    }
    return data.result
  }

  // setMyCommands puebla el botón "Menú" nativo de Telegram con los comandos.
  async _registerCommandMenu() {
    await this._api('setMyCommands', {
      commands: [
        { command: 'menu', description: 'Menú con botones' },
        { command: 'proyecto', description: 'Elegir proyecto' },
        { command: 'nuevoproyecto', description: 'Crear proyecto nuevo' },
        { command: 'sesiones', description: 'Elegir conversación previa' },
        { command: 'modelo', description: 'Cambiar modelo (Telegram)' },
        { command: 'vinculo', description: 'Ver a qué está enganchado este chat' },
        { command: 'status', description: 'Estado del bridge' },
        { command: 'doctor', description: 'Chequeo de salud completo' },
        { command: 'tareas', description: 'Lanzar una tarea programada ahora' },
        { command: 'autos', description: 'Ejecutar una automatización ahora' },
        { command: 'abrir', description: 'Abrir la sesión en el Mac' },
        { command: 'reset', description: 'Conversación nueva' },
        { command: 'desvincular', description: 'Cortar el relay PTY' },
        { command: 'cli', description: 'Cambiar CLI (claude|codex)' },
        { command: 'cancel', description: 'Cancelar respuesta en curso' },
        { command: 'help', description: 'Ayuda' }
      ]
    })
  }

  // «📁 proyecto · abc12345» — o '' si no hay nada que enseñar.
  _contextFooter(chatId, cli) {
    let proj = ''
    try {
      const cwd = this._getChatCwd(chatId)
      if (cwd) proj = path.basename(cwd)
    } catch {}
    let sid = ''
    try { sid = String(this._getSessionId(chatId, cli) || '').slice(0, 8) } catch {}
    if (proj && sid) return `📁 ${proj} · ${sid}`
    if (proj) return `📁 ${proj}`
    if (sid) return `📁 sesión ${sid}`
    return ''
  }

  async _sendChatAction(chatId, action) {
    return this._api('sendChatAction', { chat_id: chatId, action })
  }

  async _handlePhoto(chatId, fileId, caption) {
    try {
      const saveDir = path.join(os.homedir(), 'Desktop', 'Telegram')
      if (!fs.existsSync(saveDir)) fs.mkdirSync(saveDir, { recursive: true })

      const fileInfo = await this._api('getFile', { file_id: fileId })
      const filePath = fileInfo?.file_path
      if (!filePath) throw new Error('No se pudo resolver file_path.')

      const url = `https://api.telegram.org/file/bot${this.config.botToken}/${filePath}`
      const buf = await this._downloadBuffer(url)

      const ext = path.extname(filePath) || '.jpg'
      const fileName = `foto-${Date.now()}${ext}`
      const localPath = path.join(saveDir, fileName)
      fs.writeFileSync(localPath, buf)

      const instruction = caption.trim()
        ? `El usuario te ha enviado una imagen (guardada en ${localPath}). Lee la imagen con tu herramienta Read y responde a esto: ${caption.trim()}`
        : `El usuario te ha enviado una imagen (guardada en ${localPath}). Lee la imagen con tu herramienta Read, descríbela brevemente y pregúntale qué quiere hacer con ella.`

      await this._enqueueQuery(chatId, instruction)
    } catch (err) {
      await this._sendMessage(chatId, `Error con la foto: ${err?.message || err}`)
    }
  }

  async _handleVoice(chatId, fileId) {
    try {
      // Audio va, audio viene: nada de mensajes de estado ni de eco de la
      // transcripción (pedido por Luismi, 2026-08-06) — el feedback mientras
      // se transcribe es la acción de chat, y la respuesta llega como nota de
      // voz desde _runQuery. Los errores sí van en texto.
      this._sendChatAction(chatId, 'typing').catch(() => {})
      const fileInfo = await this._api('getFile', { file_id: fileId })
      const filePath = fileInfo?.file_path
      if (!filePath) throw new Error('No se pudo resolver file_path de Telegram.')

      const url = `https://api.telegram.org/file/bot${this.config.botToken}/${filePath}`
      const audioBuffer = await this._downloadBuffer(url)

      const localPath = path.join(this.tmpDir, `tg-voice-${Date.now()}.ogg`)
      fs.writeFileSync(localPath, audioBuffer)

      let transcript = ''
      try {
        transcript = await this.onTranscribeFile?.(localPath)
      } finally {
        try { fs.unlinkSync(localPath) } catch {}
      }

      if (!transcript || !transcript.trim()) {
        await this._sendMessage(chatId, 'No pude extraer texto de la nota de voz.')
        return
      }

      const cleaned = transcript.trim()
      await this._enqueueQuery(chatId, cleaned, { voiceReply: true })
    } catch (err) {
      await this._sendMessage(chatId, `Error en voz: ${err?.message || err}`)
    }
  }

  async _handleCommand(chatId, rawText) {
    const text = rawText.trim()
    const lower = text.toLowerCase()

    if (lower === '/start' || lower === '/help') {
      await this._sendMessage(chatId, [
        'POWER-AGENT Telegram bridge.',
        '',
        'Comandos:',
        '/status  -> estado del bridge',
        '/proyecto -> elegir proyecto (carpeta) para este chat',
        '/nuevoproyecto <nombre> -> crear proyecto nuevo y elegirlo',
        '/sesiones -> elegir conversación previa del proyecto',
        '/cwd     -> carpeta actual',
        '/reset   -> empezar conversación nueva (olvida sesión)',
        '/vinculo -> ver a qué proyecto/sesión está enganchado este chat',
        '/salir   -> desconectar este chat del relay PTY (alias /desvincular)',
        '/cancel  -> cancelar respuesta en curso',
        '/cli claude|codex -> cambiar CLI',
        '/abrir   -> abrir en el Mac la sesión del último run programado',
        '/tareas  -> lanzar una tarea programada ahora',
        '/autos   -> ejecutar una automatización ahora',
        '/doctor  -> chequeo de salud completo (CLI, bridges, tareas)',
        '',
        'Manda texto normal o una nota de voz para hablar con el CLI activo.'
      ].join('\n'))
      return
    }

    if (lower === '/doctor') {
      // El mismo chequeo de las 8:00, disparado a mano desde el móvil. La
      // respuesta viene SIEMPRE (también el "todo en orden": un pase manual
      // sin respuesta parecería roto). quiet en el watchdog: la respuesta ya
      // va por aquí, sin duplicar el aviso.
      if (typeof this.onRunDoctor !== 'function') {
        await this._sendMessage(chatId, 'El doctor no está disponible en esta versión.')
        return
      }
      await this._sendMessage(chatId, '🩺 Pasando revista…')
      try {
        const res = await this.onRunDoctor()
        if (!res || res.ok === false) {
          await this._sendMessage(chatId, `No pude pasar el doctor: ${res?.error || 'error desconocido'}`)
          return
        }
        const problems = Array.isArray(res.problems) ? res.problems : []
        await this._sendMessage(chatId, problems.length
          ? formatHealthReport(problems)
          : '🩺 Todo en orden: CLI, Telegram, WhatsApp, launchd y tareas OK.')
      } catch (err) {
        await this._sendMessage(chatId, `No pude pasar el doctor: ${err?.message || err}`)
      }
      return
    }

    if (lower === '/status') {
      const activeCli = await this.onGetActiveCli?.()
      const cwd = await this.onGetCwd?.()
      const chatCwd = this._getChatCwd(chatId)
      const session = this._getSessionId(chatId, activeCli)
      await this._sendMessage(chatId, [
        `Bridge: ${this.running ? 'ON' : 'OFF'}`,
        `Bot: ${this.botUsername ? '@' + this.botUsername : '(sin username)'}`,
        `CLI: ${activeCli || 'desconocido'}`,
        `Proyecto del chat: ${chatCwd || `(el de la app: ${cwd || 'desconocido'})`}`,
        `Sesión: ${session ? session.slice(0, 8) + '…' : '(nueva)'}`
      ].join('\n'))
      return
    }

    if (lower === '/cwd') {
      const cwd = await this.onGetCwd?.()
      await this._sendMessage(chatId, `CWD: ${cwd || '(desconocido)'}`)
      return
    }

    if (lower === '/reset' || lower === '/restart') {
      this._clearChatSessionIds(chatId)
      const ctrl = this.activeStreams.get(chatId)
      if (ctrl) try { ctrl.abort() } catch {}
      await this._sendMessage(chatId, 'Conversación reseteada. Próximo mensaje empieza sesión nueva.')
      return
    }

    if (lower === '/menu' || lower === '/m') {
      // Botonera: cada botón dispara el comando equivalente (callback mnu:*).
      await this._sendMessage(chatId, 'Menú:', {
        reply_markup: {
          inline_keyboard: [
            [{ text: '📁 Proyecto', callback_data: 'mnu:proyecto' }, { text: '🗂 Sesiones', callback_data: 'mnu:sesiones' }],
            [{ text: '🧠 Modelo', callback_data: 'mnu:modelo' }, { text: '🔗 Vínculo', callback_data: 'mnu:vinculo' }],
            [{ text: '📊 Estado', callback_data: 'mnu:status' }, { text: '🩺 Doctor', callback_data: 'mnu:doctor' }],
            [{ text: '📌 Tareas', callback_data: 'mnu:tareas' }, { text: '⚙️ Automatizaciones', callback_data: 'mnu:autos' }],
            [{ text: '🖥 Abrir en el Mac', callback_data: 'mnu:abrir' }, { text: '🆕 Conversación nueva', callback_data: 'mnu:reset' }],
            [{ text: '✂️ Desvincular', callback_data: 'mnu:desvincular' }]
          ]
        }
      })
      return
    }

    if (lower === '/tareas' || lower === '/tasks') {
      // Mismo patrón que /proyecto: botones con índice (callback_data máx.
      // 64 bytes), el mapeo real vive en pendingPickers.
      if (typeof this.onListTasks !== 'function') {
        await this._sendMessage(chatId, 'Las tareas no están disponibles en esta versión.')
        return
      }
      let tasks = []
      try { tasks = (await this.onListTasks()) || [] } catch (err) {
        await this._sendMessage(chatId, `No pude listar las tareas: ${err?.message || err}`)
        return
      }
      if (!tasks.length) {
        await this._sendMessage(chatId, 'No hay tareas programadas. Se crean en el Mac (botón 📌).')
        return
      }
      const items = tasks.slice(0, 20)
      this.pendingPickers.set(String(chatId), { type: 'task', items })
      await this._sendMessage(chatId, 'Tareas programadas — toca una para lanzarla YA:', {
        reply_markup: {
          inline_keyboard: items.map((t, i) => ([{
            text: `▶️ ${String(t.name || t.id).slice(0, 48)}${t.enabled === false ? ' (off)' : ''}`,
            callback_data: `tsk:${i}`
          }]))
        }
      })
      return
    }

    if (lower === '/autos' || lower === '/automatizaciones') {
      if (typeof this.onListAutomations !== 'function') {
        await this._sendMessage(chatId, 'Las automatizaciones no están disponibles en esta versión.')
        return
      }
      let autos = []
      try { autos = (await this.onListAutomations()) || [] } catch (err) {
        await this._sendMessage(chatId, `No pude listar las automatizaciones: ${err?.message || err}`)
        return
      }
      const installed = autos.filter((a) => a?.status === 'installed')
      if (!installed.length) {
        await this._sendMessage(chatId, 'No hay automatizaciones instaladas.')
        return
      }
      const items = installed.slice(0, 20)
      this.pendingPickers.set(String(chatId), { type: 'automation', items })
      await this._sendMessage(chatId, 'Automatizaciones — toca una para ejecutarla YA:', {
        reply_markup: {
          inline_keyboard: items.map((a, i) => ([{
            text: `▶️ ${String(a.name || a.slug || a.id).slice(0, 48)}`,
            callback_data: `aut:${i}`
          }]))
        }
      })
      return
    }

    if (lower === '/modelo' || lower === '/model' || lower.startsWith('/modelo ') || lower.startsWith('/model ')) {
      const cli = (await this.onGetActiveCli?.()) || 'claude'
      const arg = text.split(/\s+/).slice(1).join(' ').trim()
      if (arg) {
        const model = arg.toLowerCase() === 'default' ? '' : arg
        const res = await this.onSetTelegramModel?.({ cli, model })
        if (res?.ok === false) {
          await this._sendMessage(chatId, `No pude cambiar el modelo: ${res.error || 'error'}`)
        } else {
          await this._sendMessage(chatId, `Modelo de ${cli} para Telegram: ${model || 'Default'} (aplica desde el próximo mensaje).`)
        }
        return
      }
      let current = ''
      try { current = (await this.onGetTelegramModel?.(cli)) || '' } catch {}
      if (cli !== 'claude') {
        await this._sendMessage(chatId, `Modelo actual de ${cli} para Telegram: ${current || 'Default'}. Cámbialo con /modelo <nombre> (o /modelo default).`)
        return
      }
      await this._sendMessage(chatId, `Modelo actual de claude para Telegram: ${current || 'Default'}. Elige:`, {
        reply_markup: {
          inline_keyboard: [[
            { text: 'Default', callback_data: 'mod:default' },
            { text: 'Haiku', callback_data: 'mod:haiku' },
            { text: 'Sonnet', callback_data: 'mod:sonnet' },
            { text: 'Opus', callback_data: 'mod:opus' }
          ]]
        }
      })
      return
    }

    if (lower === '/vinculo' || lower === '/link') {
      // Radiografía del enlace del chat, para cortar mezclas desde el móvil
      // sin ir al Mac: binding PTY (si main lo conoce) + sesión persistida.
      const activeCli = (await this.onGetActiveCli?.()) || 'claude'
      let link = null
      try { link = await this.onGetLinkStatus?.({ chatId: String(chatId) }) } catch {}
      const lines = []
      if (link?.bound) {
        const proj = link.cwd ? path.basename(link.cwd) : '(proyecto desconocido)'
        lines.push(`🔗 Enlazado por relay PTY a ${proj} (${link.cli || 'claude'})`)
        if (link.sessionId) lines.push(`Sesión: ${String(link.sessionId).slice(0, 8)}`)
      } else {
        lines.push('Sin enlace de relay PTY.')
      }
      const chatCwd = this._getChatCwd(chatId)
      if (chatCwd) lines.push(`Proyecto del chat: ${path.basename(chatCwd)} (${chatCwd})`)
      const sid = this._getSessionId(chatId, activeCli)
      if (sid) lines.push(`Sesión persistida (${activeCli}): ${String(sid).slice(0, 8)}`)
      if (!link?.bound && !chatCwd && !sid) lines.push('Este chat no tiene proyecto ni sesión asociados. Usa /proyecto.')
      lines.push('', '/desvincular corta el relay PTY. /reset olvida la sesión.')
      await this._sendMessage(chatId, lines.join('\n'))
      return
    }

    if (lower === '/salir' || lower === '/unlink' || lower === '/disconnect' || lower === '/desvincular') {
      const result = await this.onUnlinkRelay?.(String(chatId))
      if (result?.ok) {
        const sync = result.sync || null
        if (result.detached) {
          if (sync?.mode === 'codex' && sync?.refreshed) {
            await this._sendMessage(chatId, 'Relay PTY desconectado. Contexto Codex recargado en la PTY de la app.')
          } else if (sync?.mode === 'codex' && sync?.ok === false) {
            await this._sendMessage(chatId, `Relay PTY desconectado, pero falló el refresco de contexto Codex: ${sync.error || 'error'}`)
          } else {
            await this._sendMessage(chatId, 'Relay PTY desconectado para este chat.')
          }
        } else {
          await this._sendMessage(chatId, 'Este chat ya estaba desconectado del relay PTY.')
        }
      } else {
        await this._sendMessage(chatId, `No se pudo desconectar: ${result?.error || 'error'}`)
      }
      return
    }

    if (lower === '/cancel' || lower === '/stop') {
      const ctrl = this.activeStreams.get(chatId)
      if (ctrl) {
        try { ctrl.abort() } catch {}
        await this._sendMessage(chatId, 'Cancelando...')
      } else {
        await this._sendMessage(chatId, 'No hay respuesta en curso.')
      }
      return
    }

    if (lower.startsWith('/cli ')) {
      const target = lower.replace('/cli', '').trim()
      if (target !== 'claude' && target !== 'codex') {
        await this._sendMessage(chatId, 'Uso: /cli claude|codex')
        return
      }
      const result = await this.onSetCli?.(target)
      if (result?.ok) {
        await this._sendMessage(chatId, `CLI cambiado a ${target}.`)
      } else {
        await this._sendMessage(chatId, `No se pudo cambiar CLI: ${result?.error || 'error'}`)
      }
      return
    }

    if (lower === '/abrir' || lower === '/sesion' || lower === '/sesión' || lower === '/continuar') {
      const last = this.lastRunByChat.get(String(chatId))
      if (!last || !last.sessionId) {
        await this._sendMessage(chatId, 'No hay sesión reciente para abrir. Espera a que termine una tarea programada.')
        return
      }
      const targetCli = last.cli === 'codex' ? 'codex' : 'claude'
      const notes = []
      try {
        const unlinkRes = await this.onUnlinkRelay?.(String(chatId))
        if (unlinkRes?.detached) notes.push('relay PTY anterior desenlazado')
      } catch {}
      try {
        const activeCli = await this.onGetActiveCli?.()
        if (activeCli && activeCli !== targetCli) {
          const switchRes = await this.onSetCli?.(targetCli)
          if (switchRes?.ok) notes.push(`CLI cambiado a ${targetCli}`)
          else notes.push(`atención: CLI activo es ${activeCli}, la sesión usa ${targetCli}`)
        }
      } catch {}
      this._setSessionId(chatId, targetCli, last.sessionId)
      let openErr = null
      try {
        const result = await this.onOpenTaskSession?.({
          sessionId: last.sessionId,
          cli: targetCli,
          cwd: last.cwd || '',
          taskName: last.taskName || '',
          chatId: String(chatId)
        })
        if (!result?.ok) openErr = result?.error || 'desconocido'
      } catch (err) {
        openErr = err?.message || String(err)
      }
      const label = last.taskName || `${last.sessionId.slice(0, 8)}…`
      const lines = [
        `Enlazado a la sesión "${label}".`,
        'Tus próximos mensajes continúan esta conversación.'
      ]
      if (notes.length) lines.push(`(${notes.join(' · ')})`)
      if (openErr) lines.push(`No abrí ventana local: ${openErr}`)
      else lines.push('Ventana abierta en el Mac.')
      await this._sendMessage(chatId, lines.join('\n'))
      return
    }

    if (lower === '/proyecto' || lower === '/proyectos') {
      let projects = []
      try { projects = (await this.onListProjects?.()) || [] } catch { projects = [] }
      const items = projects
        .map((p) => (typeof p === 'string' ? p : p?.cwd))
        .filter((p) => typeof p === 'string' && p.trim())
        .slice(0, 10)
      this.pendingPickers.set(String(chatId), { type: 'project', items, ts: Date.now() })
      const keyboard = items.map((cwd, i) => [{ text: this._projectLabel(cwd, items), callback_data: `prj:${i}` }])
      keyboard.push([{ text: '➕ Nuevo proyecto', callback_data: 'prj:new' }])
      await this._sendMessage(chatId, items.length ? 'Elige proyecto:' : 'No hay proyectos recientes.', {
        reply_markup: { inline_keyboard: keyboard }
      })
      return
    }

    if (lower === '/nuevoproyecto' || lower.startsWith('/nuevoproyecto ')) {
      const name = text.split(/\s+/).slice(1).join(' ').trim()
      if (!name) {
        await this._sendMessage(chatId, 'Uso: /nuevoproyecto <nombre>\nEj: /nuevoproyecto mi-web')
        return
      }
      await this._createProjectFlow(chatId, name)
      return
    }

    if (lower === '/sesiones') {
      const cwd = this._getChatCwd(chatId) || (await this.onGetCwd?.()) || ''
      if (!cwd) {
        await this._sendMessage(chatId, 'No hay proyecto activo. Elige uno con /proyecto.')
        return
      }
      const cli = (await this.onGetActiveCli?.()) || 'claude'
      let rows = []
      try { rows = (await this.onListSessions?.({ cwd, cli })) || [] } catch { rows = [] }
      const items = rows.slice(0, 10).map((r) => ({
        id: r.id,
        preview: String(r.preview || '(sin contenido)').replace(/\s+/g, ' ').trim(),
        mtime: Number(r.mtime) || 0
      }))
      this.pendingPickers.set(String(chatId), { type: 'session', cli, cwd, items, ts: Date.now() })
      const keyboard = items.map((s, i) => [{ text: this._sessionLabel(s), callback_data: `ses:${i}` }])
      keyboard.push([{ text: '+ Nueva sesión', callback_data: 'ses:new' }])
      const header = items.length
        ? `Sesiones de ${path.basename(cwd)} (${cli}):`
        : `No hay sesiones previas de ${cli} en ${path.basename(cwd)}. ¿Empezamos una nueva?`
      await this._sendMessage(chatId, header, { reply_markup: { inline_keyboard: keyboard } })
      return
    }

    await this._sendMessage(chatId, 'Comando no reconocido. Usa /help.')
  }

  _projectLabel(cwd, all) {
    const base = path.basename(cwd)
    const dupes = all.filter((c) => path.basename(c) === base)
    const label = dupes.length > 1 ? `${path.basename(path.dirname(cwd))}/${base}` : base
    return label.slice(0, 48)
  }

  _sessionLabel(s) {
    let when = ''
    if (s.mtime > 0) {
      try {
        const d = new Date(s.mtime)
        when = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} `
      } catch {}
    }
    return `${when}${s.preview}`.slice(0, 48)
  }

  // Crear proyecto y dejarlo elegido — compartido por /nuevoproyecto y por el
  // "siguiente mensaje = nombre" que arma el botón ➕ del picker.
  async _createProjectFlow(chatId, name) {
    if (typeof this.onCreateProject !== 'function') {
      await this._sendMessage(chatId, 'Crear proyectos no está disponible en esta versión.')
      return
    }
    let res
    try { res = await this.onCreateProject(name) } catch (err) {
      res = { ok: false, error: err?.message || String(err) }
    }
    if (!res?.ok) {
      await this._sendMessage(chatId, `No pude crear el proyecto: ${res?.error || 'error'}\nPrueba otra vez con /nuevoproyecto <nombre>.`)
      return
    }
    // Mismo cierre que elegir proyecto en el picker: fuera el relay PTY viejo
    // y sesión limpia — el siguiente mensaje arranca conversación ahí.
    try { await this.onUnlinkRelay?.(String(chatId)) } catch {}
    this._setChatCwd(chatId, res.cwd)
    this._clearChatSessionIds(chatId)
    await this._sendMessage(chatId, [
      res.existed ? `Ya existía — te lo dejo elegido: ${res.cwd}` : `Proyecto creado: ${res.cwd}`,
      'Escribe y empiezas conversación nueva ahí.'
    ].join('\n'))
  }

  async _handleCallback(cb) {
    const chatId = cb?.message?.chat?.id
    const fromId = String(cb?.from?.id || '')
    const data = String(cb?.data || '')
    // Siempre responder el callback para que Telegram quite el spinner del botón.
    try { await this._api('answerCallbackQuery', { callback_query_id: cb?.id }) } catch {}
    if (!chatId || !this.allowedUsers.has(fromId)) return

    const key = String(chatId)
    const picker = this.pendingPickers.get(key)

    // Botones del /menu: despachan el comando equivalente.
    if (data.startsWith('mnu:')) {
      await this._handleCommand(chatId, `/${data.slice(4)}`)
      return
    }

    // Botones de /modelo (solo claude; codex va por argumento).
    if (data.startsWith('mod:')) {
      const value = data.slice(4)
      const model = value === 'default' ? '' : value
      const res = await this.onSetTelegramModel?.({ cli: 'claude', model })
      if (res?.ok === false) {
        await this._sendMessage(chatId, `No pude cambiar el modelo: ${res.error || 'error'}`)
      } else {
        await this._sendMessage(chatId, `Modelo de claude para Telegram: ${model || 'Default'} (aplica desde el próximo mensaje).`)
      }
      return
    }

    // Lanzar tarea programada YA. El resultado llega por el camino de siempre
    // (sinks de la tarea: notify bot / bot principal); aquí solo se confirma
    // el disparo — sin esperar al run, que puede tardar minutos.
    if (data.startsWith('tsk:')) {
      const idx = Number(data.slice(4))
      const item = picker?.type === 'task' ? picker.items[idx] : null
      if (!item) {
        await this._sendMessage(chatId, 'Ese listado caducó. Pide /tareas otra vez.')
        return
      }
      this.pendingPickers.delete(key)
      try {
        const res = await this.onRunTaskNow?.(item.id)
        if (res?.ok === false) {
          await this._sendMessage(chatId, `No pude lanzar «${item.name || item.id}»: ${res.error || 'error'}`)
          return
        }
        await this._sendMessage(chatId, `▶️ Lanzada «${item.name || item.id}». El resultado llega por el aviso de siempre.`)
      } catch (err) {
        await this._sendMessage(chatId, `No pude lanzar «${item.name || item.id}»: ${err?.message || err}`)
      }
      return
    }

    if (data.startsWith('aut:')) {
      const idx = Number(data.slice(4))
      const item = picker?.type === 'automation' ? picker.items[idx] : null
      if (!item) {
        await this._sendMessage(chatId, 'Ese listado caducó. Pide /autos otra vez.')
        return
      }
      this.pendingPickers.delete(key)
      try {
        const res = await this.onRunAutomationNow?.(item.id)
        if (res?.ok === false) {
          await this._sendMessage(chatId, `No pude ejecutar «${item.name || item.slug}»: ${res.error || 'error'}`)
          return
        }
        await this._sendMessage(chatId, `▶️ Ejecutada «${item.name || item.slug}». Si avisa, lo hará por su canal de siempre.`)
      } catch (err) {
        await this._sendMessage(chatId, `No pude ejecutar «${item.name || item.slug}»: ${err?.message || err}`)
      }
      return
    }

    if (data === 'prj:new') {
      if (typeof this.onCreateProject !== 'function') {
        await this._sendMessage(chatId, 'Crear proyectos no está disponible en esta versión.')
        return
      }
      // Armar: el siguiente mensaje de texto ES el nombre (bug de UX real,
      // 2026-08-08: Luismi escribió el nombre a secas y viajó como prompt).
      this.pendingPickers.set(key, { type: 'project-name', ts: Date.now() })
      await this._sendMessage(chatId, 'Dime el nombre del proyecto en tu siguiente mensaje (o /cancel para dejarlo).')
      return
    }

    if (data.startsWith('prj:')) {
      const idx = Number(data.slice(4))
      const cwd = picker?.type === 'project' ? picker.items[idx] : null
      if (!cwd) {
        await this._sendMessage(chatId, 'Ese listado caducó. Pide /proyecto otra vez.')
        return
      }
      this.pendingPickers.delete(key)
      // El binding de relay PTY tiene prioridad en el enrutado: si sigue vivo,
      // seguiría mandando los mensajes a la sesión antigua. Fuera.
      try { await this.onUnlinkRelay?.(key) } catch {}
      this._setChatCwd(chatId, cwd)
      this._clearChatSessionIds(chatId)
      await this._sendMessage(chatId, [
        `Proyecto: ${cwd}`,
        'Escribe y empiezas conversación nueva ahí, o /sesiones para retomar una.'
      ].join('\n'))
      return
    }

    if (data === 'ses:new') {
      this.pendingPickers.delete(key)
      try { await this.onUnlinkRelay?.(key) } catch {}
      this._clearChatSessionIds(chatId)
      const cwd = this._getChatCwd(chatId)
      await this._sendMessage(chatId, `Listo. Tu próximo mensaje empieza sesión nueva${cwd ? ` en ${path.basename(cwd)}` : ''}.`)
      return
    }

    if (data.startsWith('ses:')) {
      const idx = Number(data.slice(4))
      const item = picker?.type === 'session' ? picker.items[idx] : null
      if (!item) {
        await this._sendMessage(chatId, 'Ese listado caducó. Pide /sesiones otra vez.')
        return
      }
      this.pendingPickers.delete(key)
      try { await this.onUnlinkRelay?.(key) } catch {}
      this._setChatCwd(chatId, picker.cwd)
      this._setSessionId(chatId, picker.cli, item.id)
      await this._sendMessage(chatId, [
        `Sesión enlazada: ${item.preview.slice(0, 120)}`,
        'Tus próximos mensajes continúan esa conversación.'
      ].join('\n'))
      return
    }
  }

  async sendMessage(chatId, text) {
    return this._sendMessage(chatId, text)
  }

  async _extractAndSendFiles(chatId, text) {
    const FILE_RE = /\[ARCHIVO:([^\]]+)\]/g
    const matches = [...text.matchAll(FILE_RE)]
    if (!matches.length) return text
    const cleaned = text.replace(FILE_RE, '').replace(/\n{3,}/g, '\n\n').trim()
    for (const m of matches) {
      const rawPath = m[1].trim()
      const absPath = rawPath.startsWith('~') ? path.join(os.homedir(), rawPath.slice(1)) : rawPath
      try {
        await this._sendDocument(chatId, absPath)
      } catch (err) {
        await this._sendMessage(chatId, `No pude enviar ${path.basename(absPath)}: ${err.message}`)
      }
    }
    return cleaned || '(sin respuesta)'
  }

  async _sendDocument(chatId, filePath) {
    const token = this.config?.botToken
    if (!token) throw new Error('Bot token no configurado.')
    if (!fs.existsSync(filePath)) throw new Error(`Archivo no encontrado: ${filePath}`)
    const stat = fs.statSync(filePath)
    if (stat.size > 50 * 1024 * 1024) throw new Error(`Archivo demasiado grande (límite 50 MB): ${path.basename(filePath)}`)
    const fileData = fs.readFileSync(filePath)
    const fileName = path.basename(filePath)
    const boundary = `----TGBoundary${Date.now()}`
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n${chatId}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`
    )
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
    const body = Buffer.concat([head, fileData, tail])
    return new Promise((resolve, reject) => {
      const req = https.request({
        hostname: 'api.telegram.org',
        port: 443,
        path: `/bot${token}/sendDocument`,
        method: 'POST',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
          'content-length': body.length
        }
      }, (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('error', reject)
        res.on('end', () => {
          let data
          try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { reject(new Error('Respuesta inválida')); return }
          if (!data.ok) { reject(new Error(`sendDocument: ${data.description || 'error'}`)); return }
          resolve(data.result)
        })
      })
      armDeadline(req, this._uploadTimeoutMs(body.length), 'sendDocument', reject)
      req.on('error', reject)
      req.write(body)
      req.end()
    })
  }

  rememberRunForChat(chatId, runInfo) {
    if (!chatId || !runInfo || !runInfo.sessionId) return
    const key = String(chatId)
    this.lastRunByChat.set(key, {
      sessionId: String(runInfo.sessionId),
      cli: runInfo.cli === 'codex' ? 'codex' : 'claude',
      cwd: typeof runInfo.cwd === 'string' ? runInfo.cwd : '',
      taskName: typeof runInfo.taskName === 'string' ? runInfo.taskName : '',
      runId: typeof runInfo.runId === 'string' ? runInfo.runId : '',
      ts: Date.now()
    })
    if (this.lastRunByChat.size > 64) {
      const oldestKey = this.lastRunByChat.keys().next().value
      if (oldestKey) this.lastRunByChat.delete(oldestKey)
    }
  }

  async _sendMessage(chatId, text, extra) {
    const normalized = String(text || '').trim()
    if (!normalized) return null
    const blocks = splitByLimit(normalized, MAX_MESSAGE_LEN)
    let last = null
    for (let i = 0; i < blocks.length; i++) {
      const payload = {
        chat_id: chatId,
        text: blocks[i],
        disable_web_page_preview: true
      }
      // El teclado inline va solo en el último bloque, pegado a los botones.
      if (extra && i === blocks.length - 1) Object.assign(payload, extra)
      // Un 429 en el bloque i reintenta EL bloque i: los anteriores ya están
      // entregados y no se repiten.
      last = await this._withRetryAfter(() => this._api('sendMessage', payload))
    }
    return last
  }

  // Telegram responde 429 con parameters.retry_after cuando vamos rápido: se
  // espera lo que pide y se reintenta la MISMA llamada. Con tope de intentos y
  // de espera: un retry_after desmesurado no puede bloquear la cola del chat.
  async _withRetryAfter(fn) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn()
      } catch (err) {
        const ra = Number(err?.parameters?.retry_after)
        if (!(ra >= 0) || attempt >= SEND_MAX_ATTEMPTS || ra > SEND_MAX_RETRY_AFTER_SEC) throw err
        await this._sleep((ra + 0.2) * 1000)
      }
    }
  }

  async _editMessage(chatId, messageId, text) {
    if (!messageId) return this._sendMessage(chatId, text)
    return this._api('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: String(text).slice(0, MAX_MESSAGE_LEN),
      disable_web_page_preview: true
    })
  }

  _getErrorDescription(err) {
    if (!err) return ''
    return String(err.description || err?.response?.description || err.message || '').trim()
  }

  _isConflictError(err) {
    const code = Number(err?.httpStatus || err?.errorCode || err?.response?.error_code || 0)
    if (code === 409) return true
    const desc = this._getErrorDescription(err).toLowerCase()
    return desc.includes('conflict') || desc.includes("can't use getupdates")
  }

  async _postJson(url, payload, signal, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(createAbortError())
        return
      }

      const target = new URL(url)
      const body = Buffer.from(JSON.stringify(payload || {}))
      const req = transportFor(target).request({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || 443,
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': body.length
        }
      }, (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () => {
          const status = res.statusCode || 0
          const raw = Buffer.concat(chunks).toString('utf8')
          let data = null
          try {
            data = raw ? JSON.parse(raw) : {}
          } catch (err) {
            if (status < 200 || status >= 300) {
              const httpErr = new Error(`HTTP ${status}`)
              httpErr.httpStatus = status
              httpErr.responseText = raw
              reject(httpErr)
              return
            }
            reject(new Error(`Respuesta JSON invalida: ${err?.message || err}`))
            return
          }

          if (status < 200 || status >= 300) {
            const description = data?.description || `HTTP ${status}`
            const httpErr = new Error(description)
            httpErr.httpStatus = status
            httpErr.errorCode = data?.error_code
            httpErr.description = data?.description
            httpErr.parameters = data?.parameters
            httpErr.response = data
            reject(httpErr)
            return
          }
          resolve(data || {})
        })
      })

      const onAbort = () => req.destroy(createAbortError())
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      // Etiqueta = método (último tramo de la ruta): jamás la URL, lleva el token.
      armDeadline(req, timeoutMs || this.requestTimeoutMs, path.posix.basename(target.pathname), reject)

      req.on('error', reject)
      req.on('close', () => {
        if (signal) signal.removeEventListener('abort', onAbort)
      })

      req.write(body)
      req.end()
    })
  }

  async _downloadBuffer(url, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(createAbortError())
        return
      }

      const target = new URL(url)
      const req = transportFor(target).request({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || 443,
        path: `${target.pathname}${target.search}`,
        method: 'GET'
      }, (res) => {
        const status = res.statusCode || 0
        if (status < 200 || status >= 300) {
          reject(new Error(`Error descargando audio: HTTP ${status}`))
          res.resume()
          return
        }
        // Con el tamaño ya conocido, el plazo pasa a ser proporcional: un
        // audio grande por una red lenta no debe morir a los 30 s.
        const len = Number(res.headers['content-length'])
        if (len > 0) deadline.extend(this.requestTimeoutMs + Math.ceil((len / this.downloadMinBytesPerSec) * 1000))
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () => resolve(Buffer.concat(chunks)))
      })

      const onAbort = () => req.destroy(createAbortError())
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      const deadline = armDeadline(req, this.requestTimeoutMs, 'descarga', reject)

      req.on('error', reject)
      req.on('close', () => {
        if (signal) signal.removeEventListener('abort', onAbort)
      })
      req.end()
    })
  }

  _uploadTimeoutMs(bytes) {
    return this.requestTimeoutMs + Math.ceil((bytes / this.downloadMinBytesPerSec) * 1000)
  }

  async _api(method, payload, signal) {
    const token = this.config?.botToken
    if (!token) throw new Error('Bot token no configurado.')

    // getUpdates es long-poll: el servidor calla `timeout` s a propósito, así
    // que su plazo es ese más un margen; el resto, el plazo general.
    const timeoutMs = method === 'getUpdates'
      ? (Number(payload?.timeout) || 0) * 1000 + this.pollTimeoutGraceMs
      : this.requestTimeoutMs
    const data = await this._postJson(`https://api.telegram.org/bot${token}/${method}`, payload || {}, signal, timeoutMs)
    if (!data.ok) {
      const err = new Error(`Telegram ${method}: ${data.description || 'error'}`)
      err.description = data.description
      err.errorCode = data.error_code
      err.parameters = data.parameters
      throw err
    }
    return data.result
  }
}

module.exports = { TelegramBridge, TelegramStream, buildMultipartBody }
