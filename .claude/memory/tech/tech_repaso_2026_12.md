# Repaso general de diciembre 2026 (PR #7, rama `mejora/repaso-2026-12`)

Auditoría completa con agentes y arreglo por tandas. Cada tanda: TDD, suite completa en verde y CI verde. Lo que sigue es el mapa de QUÉ cambió y POR QUÉ; el estado vivo está en `STATE.md`.

## Tanda 0 — CI y base
- La CI estuvo roja de agosto a diciembre: testeaba con Node 20 una app que corre en el Node 24 de Electron, y cinco ficheros se pisaban los puertos. Ahora `scripts/run-tests.sh` corre con el Node de Electron (`ELECTRON_RUN_AS_NODE`) en local, hook y CI, y cada fichero tiene banda propia en `tests/helpers/test-ports.js` (lo hace cumplir `tests/test-ports.test.js`).
- `npm run verify` compara el deploy por CONTENIDO (hash de blob de git de HEAD contra el asar), no por reloj.
- Electron 43.9.1, `ws` 8.23.1.

## Tanda 1 — LAN, espejo y configuración de agentes
- Invitado de cliente: `fs:*` solo su carpeta (`resolveLanAllowedRoots`, `main/lan-helpers.js`) y su claude con `--restricted`. **El `!cmd` del TUI sigue sin sandbox** (medido): `decisions/sandbox_cliente_invitado_pendiente_2026_12_06.md`.
- Espejo: sin fs ni visor, solo `session:*` de su PTY; topes de input (8192), payload (32 MiB), latido 30 s, contrapresión 8 MiB, audio 8 MiB/3 en cola, adjuntos purgados a 24 h. «Cortar acceso» revoca invitaciones y conexiones. El QR no toca el portapapeles; el renewal vive en `sessionStorage` y sale de la URL (`PAGE_VERSION` v11).
- Escribir `settings*.json`/`hooks/` de claude o `.codex/config.toml` desde cualquier ventana pide confirmación nativa (`isAgentExecConfigPath`, `main/path-sandbox.js`).

## Tanda 2 — Integridad de sesiones
- Vigía de `startPty`: `pickForkedSessionId` (solo ficheros NUEVOS, excluye ids conocidos, null si ambiguo). Fuera `findUpdatedOrNewClaudeSessionId`, que adoptaba el transcript que más creciera aunque fuera de otra ventana.
- Relay: `findRelayTranscript({ exact: true })` — o el fichero de ESE id o nada. Sin id, el del turno se descubre por el TEXTO del prompt (`detectForkedRelayTranscript`) y solo entonces se aprende el id.
- `killPty` suelta el espejo (`releaseMirrorWatchers`): antes el móvil seguía enganchado al PTY nuevo.
- Doble clic: un worktree por ventana (`main/session-workspace-gate.js`) + guarda `spawning` y número de petición en el picker.
- Pool oculto de Telegram: llamadas en vuelo por chat, `destroy()` a media apertura y `maxSize` recomprobado.
- Delegaciones con rama `poweragent/delegation-*`: el arranque no las integra (antes las mergeaba y pusheaba solo). La recuperación al arrancar avisa de lo que no integró (`main/session-git-recovery-report.js`).

## Tanda 3 — Canales y tareas
- **Tareas**: node-cron 4 descartaba todo disparo >1 s tarde y los timers de Node NO cuentan el tiempo dormido (reloj monótono): ~50 de 120 días sin run. Ahora tolerancia 5 min, `execution:missed` y barrido con el reloj de pared en `onSystemResume()` (`powerMonitor` resume/unlock-screen). **Regla de Luismi**: lo de HOY se recupera una vez (a los 60 s, respaldo a los 3 min); lo de días anteriores queda como run `missed` y se avisa. Con la app cerrada no se recupera (fuera de alcance). Reintento 2/5/10 min solo ante errores de red (`scheduler/network-retry.js`). Config viva (`getConfig`) y suelo de `--model`.
- **Headless**: el prompt va al final tras `--` (claude y codex; también el auto-reply de WhatsApp). Un «-» inicial moría con «unknown option».
- **Telegram**: sin red al arrancar reintenta con backoff (401/404 no); plazos en todas las peticiones; un bucle por generación; troceado que sigue desde el bloque fallido con `retry_after`; bot de avisos no bloqueante con `AbortController`; su «Continuar» va por `runInChatQueue` (misma cola que el bot principal).
- **WhatsApp**: falla CERRADO. Fallback solo si `canAutoReplyNow`; apagar el bot mata el claude en curso (`createAutoReplyGate`); `autoReply` solo con `true`; destinos solo `+`/`00`/JID (`whatsapp/wa-destination.js`, copia entre marcadores en el bridge y `wa-send.cjs`). Los cambios del bridge requieren `scripts/deploy-wa-bridge.sh`, cuyo `kickstart` lo ARRANCA: revisar antes de usarlo («siempre parado salvo que yo lo pulse»).
- Plazos en ffmpeg/whisper (60 s/120 s/10 min) y en git de `kb-git` (15 s).

## Tanda 4 — UI
- Guardar Configuración solo reinicia el terminal si cambia el CLI, su binario o su modelo, y entonces RETOMA la sesión (`main/config-save-pty.js`).
- Renombrar AÑADE `{"type":"custom-title",…}` (formato del `/rename` de Claude Code, gana la última; `main/session-custom-title.js`). Jamás reescribir un transcript vivo.
- Borrar sesión: por la ruta del listado validada (`main/session-delete.js`), nunca una conversación abierta, y la fila solo se quita si se borró.
- Dictado: `micStarting` antes del `await` y `e.repeat` ignorado.
- Adjuntar en WhatsApp: la ruta recién elegida en el diálogo nativo vale una vez, 10 min, para esa ventana (`main/dialog-picked-paths.js`). Binarios: solo metadatos; imágenes hasta 20 MB. El cajón oculto ya no pita ni sondea.
- Panel de conocimiento: `currentCwd` se resetea al cambiar de proyecto; editores que no pierden lo escrito; dictado sin doble arranque. Grafo: «Abrir» por el visor y con la carpeta de la ventana.
- Escapes pendientes en la lista de roles/operadores de empresa.
