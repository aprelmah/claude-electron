const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('api', {
  getPathForFile: (file) => {
    try { return webUtils?.getPathForFile?.(file) || '' } catch { return '' }
  },
  startPty: (cols, rows, cwd, opts) => ipcRenderer.invoke('pty-start', { cols, rows, cwd, cli: opts?.cli, sessionId: opts?.sessionId }),
  writePty: (data) => ipcRenderer.send('pty-input', data),
  resizePty: (cols, rows) => ipcRenderer.send('pty-resize', { cols, rows }),
  restartPty: (cwd, cols, rows, opts) => ipcRenderer.invoke('pty-restart', { cwd, cols, rows, resume: !!opts?.resume }),
  ptyCwd: () => ipcRenderer.invoke('pty-cwd'),
  onPtyData: (cb) => ipcRenderer.on('pty-data', (_, d) => cb(d)),
  onPtyExit: (cb) => ipcRenderer.on('pty-exit', () => cb()),
  onPtyRestarting: (cb) => ipcRenderer.on('pty-restarting', (_, payload) => cb(payload)),
  onPtyError: (cb) => ipcRenderer.on('pty-error', (_, message) => cb(message)),
  onPtyBusy: (cb) => ipcRenderer.on('pty-busy', (_, message) => cb(message)),
  onPtyNotice: (cb) => ipcRenderer.on('pty-notice', (_, message) => cb(message)),
  onMirrorSize: (cb) => ipcRenderer.on('mirror-size', (_, info) => cb(info)),
  onMirrorSerializeRequest: (cb) => ipcRenderer.on('mirror-serialize-request', (_, req) => cb(req)),
  replyMirrorSerialize: (id, data) => ipcRenderer.send('mirror-serialize-reply', { id, data }),

  transcribeAudio: (arrayBuffer) => ipcRenderer.invoke('transcribe-audio', arrayBuffer),
  pickImage: () => ipcRenderer.invoke('pick-image'),
  pickFile: () => ipcRenderer.invoke('pick-file'),

  readDir: (path) => ipcRenderer.invoke('fs-read-dir', path),
  pickFolder: () => ipcRenderer.invoke('fs-pick-folder'),
  isDir: (p) => ipcRenderer.invoke('fs:is-dir', p),
  homeDir: () => ipcRenderer.invoke('fs-home'),
  watchDir: (p) => ipcRenderer.invoke('fs-watch-dir', p),
  onTreeChanged: (cb) => ipcRenderer.on('tree-changed', (_, reason) => cb(reason)),

  listSessions: (cwd, cli) => ipcRenderer.invoke('list-sessions', cwd, cli),
  searchSessionContent: (cwd, query) => ipcRenderer.invoke('search-session-content', cwd, query),
  deleteSession: (cwd, sessionId, filePath) => ipcRenderer.invoke('delete-session', { cwd, sessionId, filePath }),
  updateSessionTitle: (cwd, sessionId, title) => ipcRenderer.invoke('update-session-title', { cwd, sessionId, title }),
  resumeSession: (sessionId, cwd, cols, rows, cli) => ipcRenderer.invoke('resume-session', { sessionId, cwd, cols, rows, cli }),

  recentCwds: {
    list: () => ipcRenderer.invoke('recent-cwds:list'),
    push: (cwd) => ipcRenderer.invoke('recent-cwds:push', cwd),
    remove: (cwd) => ipcRenderer.invoke('recent-cwds:remove', cwd)
  },
  kbPrefs: {
    get: (cwd) => ipcRenderer.invoke('kb-prefs:get', cwd),
    set: (cwd, enabled) => ipcRenderer.invoke('kb-prefs:set', { cwd, enabled })
  },
  lastContext: {
    get: () => ipcRenderer.invoke('last-context:get'),
    mostRecent: () => ipcRenderer.invoke('last-context:most-recent'),
    clear: () => ipcRenderer.invoke('last-context:clear')
  },

  fileInfo: (p) => ipcRenderer.invoke('file-info', p),
  fileRead: (p) => ipcRenderer.invoke('file-read', p),
  fileWrite: (p, text) => ipcRenderer.invoke('file-write', { path: p, text }),

  getSystemTheme: () => ipcRenderer.invoke('get-system-theme'),
  getActiveCli: () => ipcRenderer.invoke('get-active-cli'),
  getCurrentSessionMeta: () => ipcRenderer.invoke('get-current-session-meta'),
  handoffToTerminal: () => ipcRenderer.invoke('session:handoff-to-terminal'),
  setActiveCli: (cli) => ipcRenderer.invoke('set-active-cli', cli),
  copyText: (text) => ipcRenderer.invoke('clipboard-write-text', text),
  getAppConfig: () => ipcRenderer.invoke('get-app-config'),
  saveAppConfig: (config) => ipcRenderer.invoke('save-app-config', config),
  listProfiles: () => ipcRenderer.invoke('profiles:list'),
  createProfile: (profile) => ipcRenderer.invoke('profiles:create', profile),
  updateProfile: (id, patch) => ipcRenderer.invoke('profiles:update', { id, patch }),
  deleteProfile: (id) => ipcRenderer.invoke('profiles:delete', id),
  setActiveProfile: (id) => ipcRenderer.invoke('profiles:set-active', id),
  pickProfileClaudeMd: () => ipcRenderer.invoke('profiles:pick-claude-md'),
  pickProfileCwd: () => ipcRenderer.invoke('profiles:pick-cwd'),
  enterpriseGetConfig: () => ipcRenderer.invoke('enterprise:get-config'),
  enterpriseList: () => ipcRenderer.invoke('enterprise:list'),
  enterpriseSaveConfig: (enterprise) => ipcRenderer.invoke('enterprise:save-config', enterprise || {}),
  enterpriseCreateRole: (role) => ipcRenderer.invoke('enterprise:roles:create', role || {}),
  enterpriseUpdateRole: (id, patch) => ipcRenderer.invoke('enterprise:roles:update', { id, patch: patch || {} }),
  enterpriseDeleteRole: (id) => ipcRenderer.invoke('enterprise:roles:delete', id),
  enterpriseCreateOperator: (operator) => ipcRenderer.invoke('enterprise:operators:create', operator || {}),
  enterpriseUpdateOperator: (id, patch) => ipcRenderer.invoke('enterprise:operators:update', { id, patch: patch || {} }),
  enterpriseDeleteOperator: (id) => ipcRenderer.invoke('enterprise:operators:delete', id),
  getTelegramStatus: () => ipcRenderer.invoke('get-telegram-status'),
  telegramPairingList: () => ipcRenderer.invoke('telegram:pairing-list'),
  decisionsList: () => ipcRenderer.invoke('decisions:list'),
  statusPanelGet: () => ipcRenderer.invoke('status-panel:get'),
  doctorRun: () => ipcRenderer.invoke('doctor:run'),
  decisionsResolveRepeated: (id, status) => ipcRenderer.invoke('decisions:resolve-repeated', { id, status }),
  onDecisionsChanged: (cb) => ipcRenderer.on('decisions-changed', () => cb()),
  telegramPairingApprove: (code) => ipcRenderer.invoke('telegram:pairing-approve', code),
  telegramPairingReject: (code) => ipcRenderer.invoke('telegram:pairing-reject', code),
  onTelegramPairingChanged: (cb) => ipcRenderer.on('telegram-pairing-changed', (_, pending) => cb(pending)),
  getHealth: () => ipcRenderer.invoke('health:get'),
  wsServerStart: (port) => ipcRenderer.invoke('ws-server:start', { port }),
  wsServerStop: () => ipcRenderer.invoke('ws-server:stop'),
  wsServerSessions: () => ipcRenderer.invoke('ws-server:sessions'),
  wsServerCloseSession: (id) => ipcRenderer.invoke('ws-server:close-session', { id }),
  wsServerCreateSessionInvite: (payload) => ipcRenderer.invoke('ws-server:create-session-invite', payload || {}),
  lanTunnelStart: () => ipcRenderer.invoke('lan-tunnel:start'),
  lanTunnelStop: () => ipcRenderer.invoke('lan-tunnel:stop'),
  lanAccessRevokeAll: () => ipcRenderer.invoke('lan-access:revoke-all'),
  getPendingProposal: () => ipcRenderer.invoke('proposal:get-pending'),
  proposalApprove: (id) => ipcRenderer.invoke('proposal:approve', { id }),
  proposalReject: (id) => ipcRenderer.invoke('proposal:reject', { id }),
  onProposalNew: (cb) => {
    const h = (_e, payload) => cb(payload)
    ipcRenderer.on('proposal:new', h)
    return () => ipcRenderer.removeListener('proposal:new', h)
  },
  onProposalCleared: (cb) => {
    const h = (_e, payload) => cb(payload)
    ipcRenderer.on('proposal:cleared', h)
    return () => ipcRenderer.removeListener('proposal:cleared', h)
  },
  onUpdateAvailable: (cb) => {
    const h = () => cb()
    ipcRenderer.on('update:available', h)
    return () => ipcRenderer.removeListener('update:available', h)
  },
  onUpdateDownloaded: (cb) => {
    const h = () => cb()
    ipcRenderer.on('update:downloaded', h)
    return () => ipcRenderer.removeListener('update:downloaded', h)
  },
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onTelegramStatus: (cb) => ipcRenderer.on('telegram-status', (_, status) => cb(status)),
  canSendSessionToTelegram: () => ipcRenderer.invoke('app:can-send-to-telegram'),
  sendSessionToTelegram: () => ipcRenderer.invoke('app:send-session-to-telegram'),
  disconnectSessionFromTelegram: () => ipcRenderer.invoke('app:disconnect-session-from-telegram'),
  onPtyTransferredToTelegram: (cb) => ipcRenderer.on('pty-transferred-to-telegram', (_, p) => cb(p)),

  closeWindow: () => ipcRenderer.send('window-close'),
  minimizeWindow: () => ipcRenderer.send('window-minimize'),
  toggleMaximize: () => ipcRenderer.send('window-toggle-maximize'),
  togglePin: () => ipcRenderer.send('window-toggle-pin'),
  isPinned: () => ipcRenderer.invoke('is-pinned'),
  newWindow: () => ipcRenderer.send('window-new'),

  openViewerWindow: (path, hint) => ipcRenderer.invoke('viewer-open', { path, hint }),
  onInjectPath: (cb) => ipcRenderer.on('inject-path', (_, p) => cb(p)),
  onGraphFileActive: (cb) => ipcRenderer.on('graph:file-active', (_, p) => cb(p)),

  openTasksManager: () => ipcRenderer.invoke('tasks-manager:open'),
  tasksCreateFromPrompt: (payload) => ipcRenderer.invoke('tasks:create-from-prompt', payload || {}),
  tasksInbox: {
    get: (opts) => ipcRenderer.invoke('tasks:get-inbox', opts || {}),
    markRead: (runId) => ipcRenderer.invoke('tasks:mark-inbox-read', { runId }),
    markAllRead: () => ipcRenderer.invoke('tasks:mark-all-read'),
    openTaskSession: (payload) => ipcRenderer.invoke('app:open-task-session', payload || {}),
    onUpdated: (cb) => {
      const h = (_e, payload) => cb(payload)
      ipcRenderer.on('tasks:inbox-updated', h)
      return () => ipcRenderer.removeListener('tasks:inbox-updated', h)
    }
  },
  tasksSessionLinks: (sessionId) => ipcRenderer.invoke('tasks:session-links', { sessionId }),
  delegations: {
    list: () => ipcRenderer.invoke('delegations:list'),
    get: (id) => ipcRenderer.invoke('delegations:get', { id }),
    start: (payload) => ipcRenderer.invoke('delegations:start', payload || {}),
    cancel: (id) => ipcRenderer.invoke('delegations:cancel', { id }),
    onUpdated: (cb) => {
      const h = (_e, payload) => cb(payload)
      ipcRenderer.on('delegation:updated', h)
      return () => ipcRenderer.removeListener('delegation:updated', h)
    },
    onProgress: (cb) => {
      const h = (_e, payload) => cb(payload)
      ipcRenderer.on('delegation:progress', h)
      return () => ipcRenderer.removeListener('delegation:progress', h)
    }
  },
  taskSession: {
    open: ({ sessionId, cwd, cli, taskName } = {}) =>
      ipcRenderer.invoke('app:open-task-session', { sessionId, cwd, cli, taskName })
  },
  subchat: {
    canStart: () => ipcRenderer.invoke('subchat:can-start'),
    start: (cols, rows) => ipcRenderer.invoke('subchat:start', { cols, rows }),
    write: (data) => ipcRenderer.send('subchat:write', data),
    resize: (cols, rows) => ipcRenderer.send('subchat:resize', { cols, rows }),
    close: () => ipcRenderer.invoke('subchat:close'),
    onData: (cb) => {
      const h = (_e, d) => cb(d)
      ipcRenderer.on('subchat:data', h)
      return () => ipcRenderer.removeListener('subchat:data', h)
    },
    onExit: (cb) => {
      const h = (_e, p) => cb(p)
      ipcRenderer.on('subchat:exit', h)
      return () => ipcRenderer.removeListener('subchat:exit', h)
    }
  },
  voice: {
    enable: () => ipcRenderer.invoke('voice:enable'),
    disable: () => ipcRenderer.invoke('voice:disable'),
    setMode: (mode) => ipcRenderer.invoke('voice:set-mode', { mode }),
    state: () => ipcRenderer.invoke('voice:state'),
    voices: () => ipcRenderer.invoke('voice:voices'),
    onEvent: (cb) => {
      const h = (_e, payload) => cb(payload)
      ipcRenderer.on('voice:event', h)
      return () => ipcRenderer.removeListener('voice:event', h)
    }
  },
  openBitacoraWindow: () => ipcRenderer.invoke('bitacora:open'),
  onTaskRunStarted: (cb) => {
    const h = (_e, p) => cb(p)
    ipcRenderer.on('tasks:run-started', h)
    return () => ipcRenderer.removeListener('tasks:run-started', h)
  },
  onTaskRunFinished: (cb) => {
    const h = (_e, p) => cb(p)
    ipcRenderer.on('tasks:run-finished', h)
    return () => ipcRenderer.removeListener('tasks:run-finished', h)
  },

  sidebarGetGraph: (rootPath) => ipcRenderer.invoke('sidebar:get-graph', rootPath),
  openGraphWindow: (nodes, edges, dirs, mode, activeTypes, forces, ui, structureActiveTypes) => ipcRenderer.invoke('graph-window:open', { nodes, edges, dirs, mode, activeTypes, forces, ui, structureActiveTypes }),
  openGraphWindowStandalone: (rootPath) => ipcRenderer.invoke('graph-window:open', { selfFetch: true, rootPath: rootPath || null }),
  openWhatsappWindow: () => ipcRenderer.invoke('whatsapp-window:open'),

  kb: {
    list: (cwd) => ipcRenderer.invoke('kb:list', { cwd }),
    toggle: (cwd, relPath, active) => ipcRenderer.invoke('kb:toggle', { cwd, relPath, active }),
    addFile: (cwd, filePath) => ipcRenderer.invoke('kb:add-file', { cwd, filePath }),
    distill: (cwd, source) => ipcRenderer.invoke('kb:distill', { cwd, source }),
    applyToSession: (cwd, relPaths) => ipcRenderer.invoke('kb:apply-to-session', { cwd, relPaths }),
    addShortcut: (cwd, entry) => ipcRenderer.invoke('kb:add-shortcut', { cwd, ...entry }),
    updateShortcut: (cwd, id, entry) => ipcRenderer.invoke('kb:update-shortcut', { cwd, id, ...entry }),
    deleteShortcut: (cwd, id) => ipcRenderer.invoke('kb:delete-shortcut', { cwd, id }),
    reveal: (cwd, relPath) => ipcRenderer.invoke('kb:reveal', { cwd, relPath }),
    remove: (cwd, relPath, deleteFile) => ipcRenderer.invoke('kb:remove', { cwd, relPath, deleteFile }),
    readFicha: (cwd, relPath) => ipcRenderer.invoke('kb:read-ficha', { cwd, relPath }),
    writeFicha: (cwd, relPath, text) => ipcRenderer.invoke('kb:write-ficha', { cwd, relPath, text }),
    onProgress: (cb) => {
      const h = (_e, payload) => cb(payload)
      ipcRenderer.on('kb:progress', h)
      return () => ipcRenderer.removeListener('kb:progress', h)
    }
  },
  whatsapp: {
    status: () => ipcRenderer.invoke('whatsapp:status'),
    getStatus: () => ipcRenderer.invoke('whatsapp:status'),
    bridgeStatus: () => ipcRenderer.invoke('whatsapp:bridge-status'),
    bridgeControl: (action) => ipcRenderer.invoke('whatsapp:bridge-control', action),
    getQr: () => ipcRenderer.invoke('whatsapp:get-qr'),
    getQR: () => ipcRenderer.invoke('whatsapp:get-qr'),
    kbList: () => ipcRenderer.invoke('whatsapp:kb-list'),
    kbGet: (id) => ipcRenderer.invoke('whatsapp:kb-get', id),
    kbSave: (payload) => ipcRenderer.invoke('whatsapp:kb-save', payload),
    kbDelete: (id) => ipcRenderer.invoke('whatsapp:kb-delete', id),
    getChats: () => ipcRenderer.invoke('whatsapp:get-chats'),
    getHistory: (jid, opts) => ipcRenderer.invoke('whatsapp:get-history', jid, opts || {}),
    sendText: (jid, text, opts) => ipcRenderer.invoke('whatsapp:send-text', jid, text, opts),
    sendImage: (jid, filePath, caption) => ipcRenderer.invoke('whatsapp:send-image', jid, filePath, caption || ''),
    sendAudio: (jid, filePath, ptt) => ipcRenderer.invoke('whatsapp:send-audio', jid, filePath, ptt !== false),
    sendDocument: (jid, filePath, caption) => ipcRenderer.invoke('whatsapp:send-document', jid, filePath, caption || ''),
    saveMediaAs: (mediaUrl, suggestedName) => ipcRenderer.invoke('whatsapp:save-media-as', mediaUrl, suggestedName || ''),
    requestPhone: (jid) => ipcRenderer.invoke('whatsapp:request-phone', jid),
    setMode: (jid, mode) => ipcRenderer.invoke('whatsapp:set-mode', jid, mode),
    setAllAuto: () => ipcRenderer.invoke('whatsapp:set-mode-all-auto'),
    markRead: (jid) => ipcRenderer.invoke('whatsapp:mark-read', jid),
    getConfig: () => ipcRenderer.invoke('whatsapp:get-config'),
    saveConfig: (cfg) => ipcRenderer.invoke('whatsapp:save-config', cfg || {}),
    transcribeAudio: (mediaPath) => ipcRenderer.invoke('whatsapp:transcribe-audio', mediaPath),
    getPersona: () => ipcRenderer.invoke('whatsapp:get-persona'),
    savePersona: (text) => ipcRenderer.invoke('whatsapp:save-persona', text),
    onNewMessage: (cb) => {
      const h = (_e, payload) => cb(payload)
      ipcRenderer.on('whatsapp:new-message', h)
      return () => ipcRenderer.removeListener('whatsapp:new-message', h)
    },
    onChatUpdated: (cb) => {
      const h = (_e, payload) => cb(payload)
      ipcRenderer.on('whatsapp:chat-updated', h)
      return () => ipcRenderer.removeListener('whatsapp:chat-updated', h)
    },
    onStatusChanged: (cb) => {
      const h = (_e, status) => cb(status)
      ipcRenderer.on('whatsapp:status-changed', h)
      return () => ipcRenderer.removeListener('whatsapp:status-changed', h)
    },
    onAutoReplyTyping: (cb) => {
      const h = (_e, payload) => cb(payload)
      ipcRenderer.on('whatsapp:auto-reply-typing', h)
      return () => ipcRenderer.removeListener('whatsapp:auto-reply-typing', h)
    }
  }
})
