# POWER-AGENT — Runbook

App Electron de escritorio (Mac Intel, macOS 12) con terminal `node-pty` para los CLI `claude`/`codex`, dictado y modo voz, bridge Telegram/WhatsApp, tareas programadas y sesiones LAN. Path: `/Users/isabel/Desktop/LUISMI/claude-electron`. Este fichero es el runbook único para CUALQUIER agente (Claude Code lo lee como `CLAUDE.md`, que es un symlink a este fichero; Codex lo lee como `AGENTS.md`).

## Orden de lectura (siempre)

1. `.claude/memory/STATE.md` — estado vivo verificado (rama, último commit, tests, deploy, próximo paso). La ÚNICA foto fiable de hoy: si cualquier otro documento la contradice, manda STATE.md.
2. Este runbook — reglas vigentes y protocolo operativo.
3. Bajo demanda, el detalle por subsistema en `.claude/memory/` (índice: `.claude/memory/INDEX.md`). Los `docs/archive/handoffs/` son arqueología de mayo 2026 — no los leas por defecto.

## Contrato de capas de la memoria (dónde vive cada cosa)

- **Estado** → `.claude/memory/STATE.md`. Se SOBRESCRIBE al cierre. Nada de historia.
- **Reglas operativas vigentes y protocolos** → este runbook. Se PODA: al añadir una regla nueva, una línea con el porqué y enlace a su ficha; si una sección crece o caduca, se muda a ficha.
- **Detalle por subsistema** → `.claude/memory/tech/runbook_*.md` (operativo vivo movido del runbook) y `tech/tech_*.md`, `bugs/`, `decisions/` (fichas de sesión). Se AÑADE, no se reescribe-resume; lo caduco se archiva.
- **Índice de fichas** → `.claude/memory/INDEX.md`, una línea por ficha. Toda ficha nueva se registra ahí.
- **Crónica de sesiones** → memoria auto de Claude Code (`~/.claude/projects/<slug>/memory/`), fuera del repo, con respaldo git propio.
- Cada hecho vive en UN sitio; el resto son enlaces. Al cerrar sesión, `/wrap` aplica este contrato.

## Reglas duras vigentes (el detalle, en su ficha)

### Relay, sesiones y forks — `tech/runbook_relay_telegram.md`
- Fuente de verdad = transcript JSONL; jamás el TUI raspado. Fin de turno = último `assistant` no-sidechain con `stop_reason: 'end_turn'`.
- Todo write de prompt a un PTY de claude pasa por `writePromptThenEnter` (`main/pty-prompt-write.js`): el ENTER va en escritura APARTE o el turno queda escrito sin enviar.
- Lectura de transcripts SIEMPRE parcial (offset + stat), jamás entera. El offset tiene dos trampas medidas que cierran el turno con la respuesta ANTERIOR: antes de tocarlo, leer la ficha.
- El `--resume` (interactivo o spawn) FORKEA el sessionId: el `.jsonl` viejo no crece jamás, y todo fork nuevo registra el suyo o alguien lo adoptará.
- Un sessionId ADIVINADO no se persiste jamás en la sesión (bug `6956fd5`): "latest por mtime" vale para PINTAR, nunca para asignar.
- El relay busca con `findRelayTranscript({ exact: true })`: sin id (o sin su fichero) el turno se descubre por el TEXTO del prompt; el vigía de `startPty` decide con `pickForkedSessionId` (solo ficheros nuevos, null si ambiguo). Renombrar AÑADE una línea `custom-title` (formato del `/rename` de Claude Code): **jamás reescribir un transcript** — bajo una sesión viva perdía turnos y movía los offsets (`tech/tech_repaso_2026_12.md`).
- El transcript NO vive donde corre el proceso: localizar por sessionId, jamás derivar del cwd.
- La compactación "últimos 20 turnos" está RETIRADA (huérfanaba la conversación real) — NO reintroducirla; el headless resume SIEMPRE la sesión real.
- Chat con `binding.bound` cuyo relay PTY falla → error claro; PROHIBIDO fallback headless.
- Todo texto que entra por un canal (Telegram/WhatsApp/notify) pasa por `sanitizeChannelText` (`main/untrusted-input.js`) antes de tocar un PTY; canal nuevo = pasarlo por ahí y documentar su política.
- Avisos de automatizaciones → SIEMPRE por el notify bot si está configurado, sin tocar el pool como efecto colateral (`tech/runbook_telegram_bridge.md`).

### LAN, túnel y espejo — `tech/tech_lan_tunel_espejo_2026_08_15.md`
- **Ningún enlace que pueda salir a internet lleva credencial persistente: solo invites.** El invariante se garantiza por ESTRUCTURA, no por un `if` que alguien pueda relajar; y al verificar, enmascarar antes de imprimir (`bugs/bug_lan_token_enlace_publico_2026_08_15.md`).
- Guardar la config solo reinicia el servidor LAN al arrancar o cambiar de puerto: reiniciar de más corta las sesiones remotas vivas y anula los invites.
- Binario externo que la app spawnee → ruta absoluta vía `main/cli-resolver.js`: la empaquetada no hereda `/usr/local/bin`.
- El espejo escribe RAW al PTY del host solo las TECLAS de control; el TEXTO del móvil llega por `mirror:send` y sí se sanea (`bugs/bug_espejo_teclado_movil_duplicado_2026_08_21.md`).
- Su facade DESENGANCHA en `kill()`, jamás mata el PTY del host; la puerta es la invitación temporal: QR de 1 uso/90 s y renewal no encadenable con techo de 4 h que NO es deslizante.
- **El scroll del espejo lo decide `term.buffer.active.type`**: normal → scrollback local; **alternativa (claude) → rueda SGR al host** — en alt-screen el scrollback NO existe y deslizarlo es un no-op (`bugs/bug_espejo_scroll_pantalla_alternativa_2026_08_23.md`). El tamaño del PTY lo gobierna `main/mirror-size-governor.js` (rejilla del móvil estilo tmux, gracia 8 s).
- Invitado de cliente: `fs:*` solo su carpeta y su claude con `--restricted`; el espejo no tiene fs. **El `!cmd` del TUI NO queda en sandbox** (medido): invitar solo a gente de confianza hasta cerrar el Seatbelt (`decisions/sandbox_cliente_invitado_pendiente_2026_12_06.md`).
- Tras editar `lan-mirror.html`, **subir `PAGE_VERSION`**: el renewal reconecta pestañas viejas SIN recargar la página. El HUD del móvil (3 toques en la barra) da el diagnóstico.

### Git por sesión y spawns — `tech/runbook_git_por_sesion.md`
- Todo spawn de PTY nuevo decide EXPLÍCITAMENTE si pasa por `ensureSessionWorkspace` (aislado en worktree) o queda excluido — y se documenta en esa ficha. `session.cwd` muestra siempre el path real.
- Conflicto en el finalize → la rama `poweragent/session-<key>` queda viva y se avisa; revisar y mergear a mano.
- `.gitignore`: patrones sin barra final para lo que pueda aparecer como symlink; jamás symlinkar `node_modules` dentro de un worktree.
- Todo spawn claude nuevo pasa `--model` o reaparece el gate 1M (`bug_claude_1m_credits`).
- Delegaciones con rama propia `poweragent/delegation-*`: el arranque NO las integra jamás (antes las mergeaba y pusheaba sin revisión). Un worktree por ventana aunque lleguen dos prepare (`main/session-workspace-gate.js`).

### Modo voz — `tech/runbook_modo_voz.md`
- Motor Apple Speech en SERVIDOR; no "optimizar" a on-device (medido: RTF>1 en este i7). Sin `setVoiceProcessingEnabled` (4 canales rompen SFSpeech + ducking global).
- El micro se cierra mientras habla Y mientras piensa (se auto-interrumpía con su propia voz). El helper maneja UNA frase a la vez: encolar desde Node (`voice-speech-queue`).
- Synth a fichero: el fin lo marca `didFinish` del delegate (el buffer frameLength 0 no llega en macOS 12); el callback de `write()` se ejecuta en línea en MAIN thread.
- Solo `claude` (codex no delimita fin de turno). El helper se firma y empaqueta en `scripts/deploy.sh` — no tocar a mano.

### Sesiones codex — `tech/runbook_codex_sesiones.md`
- `session_id` es UUIDv7 (la fecha va dentro); atribución por `ptyStartedAt`, sin él no se adivina. El id adivinado no se persiste (también en codex).
- El TUI de codex sin ANSI queda SIN ESPACIOS (comparar normalizado) y un chunk puede cortar una secuencia ANSI a la mitad (guardar cola).
- Índices con datos derivados validan `INDEX_VERSION` al cargar. Codex no admite dos escritores en la misma conversación (`already has an active writer`).

### Tests y calidad — `tech/runbook_hermes_robos.md` (§ profesionalización)
- Puertos de tests JAMÁS en el rango efímero del SO (49152–65535); banda propia por fichero en 12000–19900, pedida a `tests/helpers/test-ports.js`. Lo hace cumplir `tests/test-ports.test.js` (cinco ficheros se pisaban y la CI fallaba al azar).
- Regex de saneado: clases Unicode con escapes `\uXXXX` (nunca invisibles literales); nada de `.test()` sobre regex `/g`.
- Batching IPC solo en `main/pty-data-batcher.js`. Índices con `flush()` en before-quit. `atomicWriteJsonSync` 0o600 para secretos. Allowlists `SAFE_CLI`/`SAFE_TELEGRAM`/`SAFE_LAN` en save-app-config. LAN con Bearer. `looksRemotePath` antes de statSync.
- `package.json` `build.files` es WHITELIST — todo `.js`/`.html` nuevo en raíz se añade a mano.
- Las allowlists `SAFE_*` de `save-app-config` viven en `main/app-config-allowlists.js` y **descartan en silencio**: campo de config nuevo que envíe el renderer → añadirlo ahí, o desaparece al guardar sin error (`bugs/bug_lan_allowlist_urls_publicas_2026_08_13.md`). `authToken` y `enterprise.*` siguen fuera a propósito.
- La suite corre con el Node de Electron pero **sin sus APIs** (no hay `ipcMain` ni ventanas): lo que decide dentro de un `ipcMain.handle` no lo cubre nadie. Decisión con consecuencias en un handler → extraerla a función pura y testearla (`tech/tech_logica_en_ipc_handle_sin_cobertura.md`). Extraer una lista a su módulo NO arregla el mecanismo que la hacía fallar.
- Los `<script>` sueltos del renderer comparten ámbito global: un `const` duplicado —o un `const { x } = ...` contra la `function x` de otro fichero— mata la página entera. Lo caza `tests/renderer-global-scope-collisions.test.js`; el historial, en `bugs/bug_scripts_renderer_ambito_global.md`. **Y `npm run verify` da OK con la página muerta: mide que el proceso vive, no que el JS se ejecutara — arrancar ≠ funcionar.**
- Tras Write/Edit, verificar en el filesystem antes de afirmar que está guardado. Los deploys se verifican por CONTENIDO del asar (`npm run verify` compara todos los ficheros empaquetados contra HEAD), no por reloj ni por haber lanzado el script. El extract del asar SIEMPRE desde el scratchpad: extrae al cwd (2026-08-09 borró `main.js` en la raíz; recuperado de git).

### Conocimiento por proyecto, panel 📚 — `tech/runbook_kb_conocimiento.md`
- Estado = imports `@` del CLAUDE.md del proyecto (backticks = ficha desactivada); no hay almacén propio. El cwd del panel sale del PROYECTO del picker, jamás de `ptyCwd()` (sin sesión da el home; en worktree, la copia).
- El destilado headless corre en cwd NEUTRO (`userData/kb-distill`); texto de web/YouTube pasa por `sanitizeChannelText` y va delimitado anti-inyección. La Papelera solo para `kb/fichas/`.
- El worktree de sesión nace de HEAD, así que el conocimiento sin commitear miente en las dos direcciones: una ficha nueva es invisible y **un borrado es inmortal** (`bugs/bug_kb_conocimiento_zombi_2026_08_13.md`). El invariante se garantiza donde NACE el worktree (`prepareSessionWorkspace` comitea CLAUDE.md+`kb/`, nunca `-A`), no parcheando cada ruta de escritura; si ese commit no es posible, la sesión arranca SIN aislar y avisa. Nunca dejar mudo un fallo de `commitKbChanges`.
- "Aplicar a sesión" usa rutas ABSOLUTAS y `writePromptThenEnter`.
- **El conocimiento es OPCIONAL por carpeta** (`main/kb-prefs.js` → `userData/kb-prefs.json`, **default OFF desde 2026-08-16**: se enciende carpeta a carpeta): con la casilla CONOCIMIENTO apagada (picker o popover AGENTE) no hay pestañas Casos/Fichas. Nada puede asumir que existen; qué se ve lo decide `kb-tabs-state.js`, fuera del renderer, porque la suite corre sin Electron. La barra PERSONALIDAD+CONOCIMIENTO del picker solo se ve en el paso de PROYECTO (vale para el proyecto entero; dentro se cambia en AGENTE) — detalle en `tech/runbook_kb_conocimiento.md` § 2026-08-16.
- Una pref de proyecto se ESCRIBE solo con el cwd de la barra (`cwdValue.title`): `resolveProjectCwd()` cae a `ptyCwd()` y sin sesión guarda contra el HOME. **Adivinar vale para pintar, nunca para persistir** (`bugs/bug_pref_proyecto_cwd_home_2026_08_15.md`, que trae también el `<label for>` con el input dentro = doble toggle).

### Tareas, canales y headless (repaso 2026-12) — `tech/tech_repaso_2026_12.md`
- **Los timers de Node no cuentan el tiempo dormido**: el scheduler barre lo perdido al despertar (`onSystemResume`, cableado a `powerMonitor`). Regla de Luismi: lo de HOY se recupera una vez; lo de días anteriores queda `missed` y se avisa. Reintento 2/5/10 min SOLO ante errores de red.
- Todo spawn headless pone el prompt al final tras `--`: un «-» inicial lo tomaba por opción. Las tareas leen la config VIVA (`getConfig`), nunca el objeto del arranque.
- Toda petición a Telegram lleva plazo; el bridge reintenta conectar sin red y corre un bucle por generación. Un turno de otro bot sobre un chat va por `runInChatQueue` o bifurca la sesión.
- Guardar Configuración solo reinicia el terminal si cambia el CLI, su binario o su modelo, y entonces RETOMA la sesión (`main/config-save-pty.js`).

### Rendimiento y limpieza 2026-08-15 — `tech/tech_auditoria_limpieza_2026_08_15.md`
- El grafo corre en worker_thread (`computeProjectGraphAsync`, con fallback síncrono): JAMÁS llamar `computeProjectGraph` directo desde el hilo main. El poll de fs-watch solo arranca sin watcher nativo (`main/fs-watch-poll.js`). Todo `innerHTML` con datos pasa por `escapeHtml` (global en `renderer.js`; el viewer tiene copia local). `shellQuote` y `stripAnsi` viven en UN sitio cada uno.

## Regla crítica WhatsApp (OBLIGATORIA)

- Nunca enviar mensajes a números locales ambiguos (ej. `653765305`) sin prefijo internacional confirmado. Si el usuario no indica país/código, preguntar SIEMPRE antes de enviar: "¿Qué país/código uso para este número?".
- Solo se permite enviar cuando el número llega en formato internacional (`+...` o `00...`) o el usuario confirma explícitamente el código de país. PROHIBIDO asumir `+34` (o cualquier otro) por defecto. Ante duda de formato/destino: bloquear envío y pedir confirmación.
- Sin orden explícita de Luismi en ese momento, no se envía NADA por WhatsApp: ni pruebas, ni confirmaciones, ni contenido inofensivo. Nunca llamar al bridge (`127.0.0.1:3031`) sin el header `X-Auth-Token` (`whatsapp/whatsapp-auth.js`).
- **Desde 2026-08-20 la regla madre ya no depende de que el agente la lea: hay un guard debajo** (`~/.claude/hooks/whatsapp-send-guard.mjs`, PreToolUse). Tres puertas: el sello de intención solo lo estampa un prompt de Luismi (`whatsapp-intent-stamp.mjs`, UserPromptSubmit) y ninguna herramienta puede escribirlo; la orden caduca a los 15 min; el destino tiene que ser internacional explícito. Falla CERRADO. Desarrollar el bridge, correr los tests o mirar `/status` no se toca — solo el envío real. Si te bloquea, es que Luismi no lo ha pedido: pídeselo, no lo rodees.
- Destinos: solo `+…`, `00…` o un JID completo (`whatsapp/wa-destination.js`; el bridge y `wa-send.cjs` llevan COPIA entre marcadores con test de equivalencia: si tocas una, las tres). `autoReply` solo con `true` explícito; el fallback re-comprueba `canAutoReplyNow`. Cambios del bridge → `scripts/deploy-wa-bridge.sh`, cuyo `kickstart` lo ARRANCA: no usarlo sin mirar el estado de encendido.
- **El bridge lo arranca launchd, no la app**, así que un reboot lo dejaba conectado solo. Por eso STOP es PERSISTENTE y START rehabilita: el estado de encendido vive en el override store de launchd, **no en la config**. Y `autoReply` decide si RESPONDE, que es cosa distinta de estar vivo. Plist, comandos medidos y por qué no se parsea la salida de launchd: `tech/runbook_whatsapp_bridge_ciclo_vida.md`.

## Protocolo de despliegue y prueba — `tech/runbook_deploy_verificacion.md`

**Antes de dar nada por bueno: `npm run verify`** (1,7 s, solo lectura). Dice si el deploy está al día por CONTENIDO del asar, si hay proceso con ventana, si el lock es legítimo y si el bridge está donde debe. No mata, no borra, no despliega: si algo hay que arreglar, lo dice y lo arreglas tú.

- **Regla de oro**: tras cualquier cambio de código, probar SIEMPRE en dev antes de empaquetar.
- `pkill -f "POWER-AGENT.app"` NO mata la empaquetada. Dev y empaquetada **nunca conviven** (mismo `userData` → mismo `SingletonLock`; la segunda se suicida EN SILENCIO, incluso con el script de deploy diciendo "✅ abierto").
- Mac Intel → SIEMPRE `dist/mac/POWER-AGENT.app`; arm64 sería el binario equivocado sin avisar.
- Claude Code no tiene WindowServer: la app se lanza por `osascript`.
- Un comando de verificación copiado de un documento **no verifica hasta que se ejecuta una vez y se comprueba que distingue el caso bueno del malo**. Dos de los de aquí estuvieron meses mintiendo (`bugs/bug_runbook_verificaciones_falsas_2026_08_20.md`).

Los comandos completos (arranque en dev, limpieza del lock, verificación por proceso, deploy) viven en la ficha.

## Comandos estándar

- Dev: `npm run start` · Build: `npm run dist` (DMG+ZIP) / `npm run build:zip` · Diagnóstico: `npm run doctor` · Estado roto al arrancar: `npm run reset:state`
- Tests: `npm test` (= `scripts/run-tests.sh`): la suite corre con el **Node que lleva Electron** (`ELECTRON_RUN_AS_NODE`), el runtime real de la app — hook, `verify --full` y CI usan el mismo script. Deben salir 0 fail.
- Pre-commit hook: `scripts/install-git-hooks.sh` (node --check de staged + suite completa; bypass puntual `--no-verify`). OJO: jamás `git commit | tail &&` — el pipe se come el exit del hook.
- CI: `.github/workflows/test.yml` (push/PR a main, macos-latest, Node de Electron). Estuvo roja de agosto a diciembre de 2026 testeando con Node 20 una app que corre en Node 24 y nadie lo vio: **CI roja = parar y mirar**.
- Rollback de emergencia: `git reset --hard pre-ola2-2026-05-22` (vuelve a 1.2.0/Electron 20).
- Electron **43.9.1** (Chromium 150, Node 24.23) — la última que soporta macOS 12 Monterey; la 44 exige Ventura. Trampas de APIs: `ELECTRON-43-UPGRADE-NOTES.md`. Firma/notarización: `SIGNING-NOTARIZE-SETUP.md`. WhatsApp auth: `HARDENING-WA-AUTH.md`. Checklist manual del modo voz: `CHECKLIST-VOZ-MANUAL.md`.

## Dónde está el resto

- Detalle por subsistema: `.claude/memory/tech/runbook_relay_telegram.md` (relay, forks, badge de modelo, auto-update CLI), `runbook_git_por_sesion.md`, `runbook_modo_voz.md`, `runbook_codex_sesiones.md`, `runbook_telegram_bridge.md` (comandos del bot, notas de voz, bot de avisos, configuración), `runbook_hermes_robos.md` (pairing, saneado, doctor, panel 📈), `runbook_incidentes_2026_05.md` (crash de arranque de mayo y fixes).
- Índice completo de fichas: `.claude/memory/INDEX.md`. Historia de sesiones: memoria auto (`MEMORY.md`). Arqueología: `docs/archive/handoffs/INDICE.md`. Instalación cliente: `INSTALACION_CLIENTE.md`.

_Última revisión: 2026-12-06 (reglas del repaso general de diciembre, PR #7). Si algo de aquí contradice a STATE.md, manda STATE.md._
