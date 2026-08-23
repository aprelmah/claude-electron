# STATE — claude-electron (POWER-AGENT)

> Estado vivo. Lo lee el arranque de Claude y Codex y se actualiza al cierre.

Última actualización: 2026-08-23 tarde (verificado contra git, filesystem, hash del asar y `npm run verify` en el mismo turno).

## Estado de entrega (verificado)

- Rama `main`, **sincronizada con `origin/main`** (`git status -sb` → `## main...origin/main`, sin ahead/behind). Working tree limpio salvo la memoria de este cierre.
- Últimos commits: `8d2d447 test: el detector de colisiones de ámbito vigila también la página del espejo`, `bf2db5d feat(lan): espejo v10 — el móvil trabaja como en la terminal`.
- Tests: **1747 pass, 0 fail, 6 skipped** (1690 + view-fit, size-governor, transcript-history, globe-state, wheel, mirror:fit e2e). Suite completa en los pre-commit de ambos commits, Node del sistema v24.13.0.
- Deploy: `/Applications/POWER-AGENT.app` v1.3.0, asar del **2026-08-23 19:10**, verificado por CONTENIDO (v10 en `lan-mirror.html`, `buildWheelReports` en `mirror-view-fit.js`, canarios 3/3 idénticos a HEAD por sha256).
- **`npm run verify` da 1 KO de RELOJ, no de contenido** (asar 19:10 anterior al commit 19:56, byte-idéntico a HEAD — el falso positivo documentado). El próximo deploy lo limpia.
- App corriendo con ventana (pid 24896), lock legítimo, sin dev suelta.
- Dependencia nueva: `@xterm/addon-serialize@0.13.0` (oficial, para el snapshot del espejo).
- Bridge de WhatsApp: APAGADO y deshabilitado (sin cambios).

## Última sesión (2026-08-23 — el espejo del móvil por fin desliza; PROBADO por Luismi)

- **El descubrimiento que cerró el día**: el TUI de claude corre en **pantalla ALTERNATIVA** (`?1049h`, medido con sonda PTY en directorio confiado — la primera sonda murió en el diálogo de confianza y dio `false`, sosteniendo 3 builds equivocadas). En pantalla alternativa el scrollback NO EXISTE: deslizar el buffer era mover la nada. Claude escucha la **rueda como ratón SGR** (`?1006h`): v10 traduce el dedo a informes de rueda (`mirror-view-fit.buildWheelReports`, 64=arriba 65=abajo, cap 80/ráfaga) y es el TUI quien desliza su transcripción — lo mismo que hace el trackpad del Mac. En buffer normal (codex, shell) el deslizamiento sigue siendo `scrollLines` local. **Regla de oro nueva: el camino del scroll lo decide `term.buffer.active.type`.**
- **Rejilla estilo tmux `window-size latest`**: el móvil fija letra legible (14, bug `Number(null)`→8px arreglado con `parseSavedFontSize` + clave `-v2`), calcula SU rejilla y la pide con `mirror:fit` (clamp en servidor); el PTY se adapta, el TUI refluye, y el xterm del Mac SIGUE esa rejilla (columna limpia). Todo lo decide `main/mirror-size-governor.js` (gracia anti-flapping 8 s, restore al soltar, aviso humano una vez) — la versión inline previa salió FATAL en prueba real.
- **La conversación viaja desde el transcript JSONL** (`main/mirror-transcript-history.js`: últimos 60 turnos saneados, TÚ/CLAUDE) + pantalla serializada del xterm del Mac (`@xterm/addon-serialize`, scrollback 0 si hay historial para no duplicar; fallback al ring). Sobrevive a reinicios de la app — útil en buffer normal; en alternativa manda la rueda.
- **Página del móvil**: pinza/A±/⤢ = letra con rejilla renegociada; inercia al soltar; reintento PERPETUO con botón «Reintentar ahora» (antes se rendía a los 45 s con el acceso vivo); caducidad del acceso a la vista; **HUD de diagnóstico (3 toques en la barra)** que convirtió «no funciona» en datos; **sello de versión** en la barra — una pestaña vieja reconectada por el renewal ejecuta código viejo y sin sello es indistinguible.
- **🌐 con estado real** (`main/mirror-globe-state.js`): azul = acceso abierto o espejo dentro; **rojo = se PERDIÓ algo** (espejo caído / túnel muerto); QR nuevo limpia el rojo. Decisión de Luismi: rojo solo al perderse, no por «nadie ha entrado aún».
- El detector de colisiones de ámbito **cazó en preventivo** un `const API` duplicado entre módulos inyectados y ahora vigila también `lan-mirror.html` reconstruida como la sirve el servidor (`8d2d447`).
- Detalle completo: `bugs/bug_espejo_scroll_pantalla_alternativa_2026_08_23.md` y `tech/tech_lan_tunel_espejo_2026_08_15.md` § 2026-08-23.

## Riesgos abiertos

- Sin probar en real: pinza y A± (renegocian rejilla), techo 4 h con el reintento perpetuo, historial de transcript en codex (camino buffer normal).
- HUD y toggle ⌨ visibles en producto — ¿ocultarlos? Decisión de Luismi pendiente.
- `npm run verify` sigue midiendo el deploy por reloj (mejora por hash pendiente de sesiones previas) y sin detectar página muerta (heredado).
- El techo de 4 h del renewal sigue intacto a propósito (decisión de Luismi, reconfirmada hoy).

## Próximo paso

- Uso real del espejo v10 unos días. Si el deslizamiento falla otra vez: HUD (3 toques) y mirar `rueda:` vs `scroll:` — distingue el camino que está usando.
- Si Luismi quiere pulir: ocultar HUD/⌨ tras un flag, y el «subir hasta el principio de la conversación» en codex/buffer normal ya funciona vía transcript.

## Notas operativas

- **Al editar `lan-mirror.html`: subir `PAGE_VERSION`** y decirle a Luismi que compruebe el sello — su pestaña vieja reconecta con código viejo.
- El JS inline de `lan-mirror.html` sigue sin test: tras tocarlo, extraer los `<script>` y `node --check` desde el scratchpad (hecho en cada edición de hoy); el detector de colisiones sí cubre ya sus ámbitos.
- Para pruebas de varios días, desplegar a `/Applications`; verificar por CONTENIDO del asar (sha256), no por el «✅» del script ni por reloj.
- Un dato medido a medias es peor que no medir: la sonda del TUI solo vale en un directorio CONFIADO (si no, mide el diálogo de confianza, no el TUI).
- Node del sistema v24.13.0; el CI usa 20.18.0.
