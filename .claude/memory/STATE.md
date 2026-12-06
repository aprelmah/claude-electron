# STATE — claude-electron (POWER-AGENT)

> Estado vivo. Lo lee el arranque de Claude y Codex y se actualiza al cierre.

Última actualización: 2026-12-06 noche (verificado contra git, suite completa y `npm run verify` en el mismo turno).

## Estado de entrega (verificado)

- Rama **`mejora/repaso-2026-12`**, PR **#7** abierta contra `main` (sin mergear). Lleva 28+ commits por delante de `origin/main` (`a2e5ffb`). CI verde en cada push de la PR.
- Tests: **2139 pass, 0 fail, 5 skipped** (suite completa con el Node de Electron, `bash scripts/run-tests.sh`, 27 s).
- **Deploy PENDIENTE**: `/Applications/POWER-AGENT.app` v1.3.0 sigue con el asar del **2026-08-23 19:10** (`npm run verify` → KO de deploy: 43/170 ficheros distintos de HEAD, esperado). La empaquetada lleva viva desde agosto (pid 24896, lock legítimo).
- Electron del repo: **43.9.1** — aún SIN probar en dev con la app real (la empaquetada es la de agosto).
- Bridge de WhatsApp: deshabilitado, no cargado, 3031 libre. Sus cambios (validación de destinos) están en el repo pero NO en `~/.claude/whatsapp-bridge/`.

## Última sesión (2026-12-06 — repaso general, 5 tandas)

- Encargo de Luismi: «repaso general y mejora lo que consideres». Auditoría con agentes + arreglo por tandas con TDD; mapa completo en `tech/tech_repaso_2026_12.md`.
- **T0**: la CI estuvo roja meses (Node 20 vs Node 24 de Electron + puertos pisados) → runner con el Node de Electron y bandas por fichero; `verify` compara el deploy por CONTENIDO.
- **T1**: invitado de cliente limitado a su carpeta + `--restricted`; espejo sin fs y con topes; escribir settings/hooks de agentes pide confirmación.
- **T2**: vigía y relay ya no adoptan transcripts ajenos ni guardan ids adivinados; un worktree por ventana; delegaciones que no se auto-mergean; aviso de lo que la recuperación no integra.
- **T3**: tareas perdidas por reposo (hoy se recupera, días anteriores = `missed` + aviso — **decisión de Luismi**) y reintento ante red; Telegram con plazos, reconexión y un bucle; WhatsApp falla cerrado y no adivina destinos; prompt tras `--`.
- **T4**: guardar Configuración retoma la sesión; renombrar añade `custom-title` (no reescribe); borrar comprueba; Adjuntar de WhatsApp; binarios grandes; panel de conocimiento y grafo.
- De paso: el helper de puertos de tests se salta puertos ocupados por otras apps (Adobe en 127.0.0.1:15292 colgaba la suite).

## Riesgos abiertos

- **Nada de esto está probado en la app real**: hay que desplegar (cerrando la empaquetada de agosto) y probar primero en dev con Electron 43.9.1.
- `!cmd` del TUI del invitado de cliente sigue SIN sandbox: invitar solo a gente de confianza (`decisions/sandbox_cliente_invitado_pendiente_2026_12_06.md`).
- `scripts/deploy-wa-bridge.sh` hace `kickstart`, que ARRANCARÍA el bridge: revisarlo antes de desplegar el bridge («siempre parado salvo que yo lo pulse»).
- Las ramas `poweragent/delegation-*` se acumulan hasta revisarlas a mano.
- Tareas perdidas con la app CERRADA no se recuperan (fuera de alcance a propósito).

## Próximo paso

- Con OK de Luismi: probar en dev → deploy a `/Applications` verificado por contenido → probar en real (Telegram tras dormir el Mac, una tarea a una hora de reposo, Adjuntar en WhatsApp, guardar Configuración con una conversación abierta).
- Después: mergear la PR #7.
- Pendientes menores: revisar las 2 ramas de sesión de agosto y `git worktree prune` (con OK).

## Notas operativas

- **Al editar `lan-mirror.html`: subir `PAGE_VERSION`** (va por v11).
- Tests: `bash scripts/run-tests.sh` (Node de Electron). Puertos SIEMPRE por `tests/helpers/test-ports.js`.
- Para pruebas de varios días, desplegar a `/Applications`; verificar por CONTENIDO (`npm run verify`), no por el «✅» del script.
- Node del sistema v24.13.0; la CI usa el Node de Electron (24.23), ya no Node 20.
