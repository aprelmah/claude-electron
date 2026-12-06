'use strict'

// ¿Guardar Configuración tiene que reiniciar el terminal de esta ventana?
//
// Antes se reiniciaba SIEMPRE y sin --resume: cambiar la velocidad de la voz o
// los usuarios de Telegram mataba el turno en curso, desconectaba el espejo y
// dejaba una conversación nueva. Solo cambia lo que corre en el PTY:
//   - el CLI activo de la ventana (setActiveCli ya mató el PTY viejo): se
//     arranca el nuevo, sin resume (es otra herramienta, otra conversación);
//   - el binario o el modelo del CLI activo: se reinicia RETOMANDO la sesión.
// Lo demás (voz, Telegram, LAN, aislamiento git para sesiones futuras) se
// aplica sin tocar el terminal. Sin PTY previo no se arranca ninguno.

const PTY_FIELDS_BY_CLI = Object.freeze({
  claude: Object.freeze(['claudeBin', 'claudeModel']),
  codex: Object.freeze(['codexBin'])
})

function decidePtyRestartOnSave({ prevCli = {}, nextCli = {}, prevActiveCli, nextActiveCli, hadPty } = {}) {
  if (!hadPty) return { restart: false, resume: false, reason: 'sin-terminal' }
  if (prevActiveCli !== nextActiveCli) return { restart: true, resume: false, reason: 'cambio-de-cli' }
  const fields = PTY_FIELDS_BY_CLI[nextActiveCli] || []
  const changed = fields.filter((k) => String(prevCli?.[k] ?? '') !== String(nextCli?.[k] ?? ''))
  if (changed.length) return { restart: true, resume: true, reason: `cambio: ${changed.join(', ')}` }
  return { restart: false, resume: false, reason: 'sin-cambios-del-cli' }
}

module.exports = { decidePtyRestartOnSave, PTY_FIELDS_BY_CLI }
