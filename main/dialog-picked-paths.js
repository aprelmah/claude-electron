'use strict'

// Rutas que el usuario ACABA de elegir en el diálogo nativo de abrir fichero.
//
// Por qué existe: el envío de media de WhatsApp solo aceptaba rutas dentro de
// las raíces permitidas (defensa SEC-H6: un XSS no puede mandar ~/.ssh/id_rsa).
// Pero "Adjuntar" abre un diálogo nativo y el usuario elige lo que quiere,
// normalmente en ~/Documents o ~/Desktop: fuera de raíces → rechazado siempre.
// La elección en un diálogo NATIVO es intención del usuario que un script
// inyectado no puede fabricar, así que la registramos aquí y el chequeo de
// media la acepta además de las raíces. Acotado para que no sea una puerta:
//   - por webContents: lo que elige una ventana no lo usa otra;
//   - de un solo uso: se consume al pasar el chequeo;
//   - caduca a los 10 min: una elección vieja no sirve de llave mañana;
//   - las raíces prohibidas (~/.ssh, llavero, cookies) siguen mandando.

const path = require('path')
const { isPathSafe } = require('./path-sandbox')

const DIALOG_PICK_TTL_MS = 10 * 60 * 1000

function normalizePickedPath(p) {
  // Solo absolutas y sin NUL: el diálogo nativo siempre devuelve absolutas,
  // así que cualquier otra cosa no puede haber salido de él.
  if (typeof p !== 'string' || !p || p.includes('\0') || !path.isAbsolute(p)) return null
  return path.resolve(p)
}

function isValidOwner(ownerId) {
  return ownerId !== null && ownerId !== undefined
}

function createDialogPickRegistry({ now = Date.now, ttlMs = DIALOG_PICK_TTL_MS } = {}) {
  const byOwner = new Map() // ownerId → Map(rutaNormalizada → caducaEn)

  function prune(t) {
    for (const [owner, picks] of byOwner) {
      for (const [p, expiresAt] of picks) if (expiresAt <= t) picks.delete(p)
      if (picks.size === 0) byOwner.delete(owner)
    }
  }

  function record(ownerId, filePaths) {
    if (!isValidOwner(ownerId) || !Array.isArray(filePaths)) return
    const t = now()
    prune(t)
    for (const raw of filePaths) {
      const p = normalizePickedPath(raw)
      if (!p) continue
      if (!byOwner.has(ownerId)) byOwner.set(ownerId, new Map())
      byOwner.get(ownerId).set(p, t + ttlMs)
    }
  }

  function consume(ownerId, filePath) {
    if (!isValidOwner(ownerId)) return false
    const p = normalizePickedPath(filePath)
    if (!p) return false
    const t = now()
    prune(t)
    const picks = byOwner.get(ownerId)
    if (!picks || !picks.has(p)) return false
    picks.delete(p)
    if (picks.size === 0) byOwner.delete(ownerId)
    return true
  }

  function size() {
    let n = 0
    for (const picks of byOwner.values()) n += picks.size
    return n
  }

  return { record, consume, size }
}

// Decisión del chequeo de media de WhatsApp. data: inline y raíces permitidas,
// como siempre; además, una ruta recién elegida en el diálogo por ESA ventana.
function isMediaInputAllowed(input, { allowedRoots, ownerId, registry } = {}) {
  if (typeof input !== 'string' || !input) return false
  if (input.startsWith('data:')) return true
  if (isPathSafe(input, allowedRoots)) return true
  // isPathSafe con la propia ruta como única raíz se reduce al veto de
  // DENY_ROOTS: ni eligiéndolo en el diálogo sale ~/.ssh por WhatsApp.
  if (!isPathSafe(input, [input])) return false
  return !!(registry && registry.consume(ownerId, input))
}

// Instancia única del proceso main: la llena filesystem-ipc (pick-file /
// pick-image) y la consulta whatsapp-ipc (send-image/audio/document).
const sharedDialogPicks = createDialogPickRegistry()

module.exports = {
  createDialogPickRegistry,
  isMediaInputAllowed,
  sharedDialogPicks,
  DIALOG_PICK_TTL_MS
}
