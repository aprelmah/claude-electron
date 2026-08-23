# BUG — El espejo no deslizaba: claude vive en pantalla alternativa (2026-08-23)

**Síntoma**: en el móvil, el dedo no movía la conversación del espejo. Un día entero y ~12 despliegues: encaje de rejilla, ejes del gesto, scroll táctil propio con inercia, historial serializado, historial desde el transcript — el gesto siempre perfecto (el HUD lo probaba: `toques:39/781 scroll:138`) y la pantalla siempre quieta, con `buf == rows, vp:0, base:0`.

**Causa raíz (medida, no teorizada)**: el TUI de claude entra en **pantalla alternativa** (`?1049h`) y activa **ratón SGR** (`?1000h/1002h/1003h/1006h`) — sonda PTY del 2026-08-23:

```
alt-screen ?1049h   : true
mouse-sgr  ?1006h   : true
altScroll  ?1007h   : false
```

En pantalla alternativa **el scrollback no existe estructuralmente**: `term.scrollLines()` es un no-op silencioso, `buffer.length == rows` siempre. Ningún gesto, snapshot ni historial inyectado puede hacer scrollable el buffer alternativo. En el Mac «funcionaba» porque xterm traduce la rueda del trackpad a **informes de rueda SGR** y es el TUI quien desliza su transcripción interna.

**La medición trampa que costó 3 builds**: la primera sonda corrió en un directorio NO confiado — capturó solo el diálogo de confianza (1.1 KB) y dio `alt-screen: false`. Ese dato a medias sostuvo el enfoque «scrollback» tres builds más. **Una sonda del TUI solo vale en directorio confiado.**

**Arreglo (v10, `bf2db5d`)**: el camino del scroll lo decide `term.buffer.active.type`:
- `normal` (codex, shell) → `term.scrollLines()` local sobre el scrollback.
- `alternate` (claude) → el deslizamiento se traduce a informes de rueda SGR (`buildWheelReports` en `main/mirror-view-fit.js`: 64=arriba, 65=abajo, coords 1-based de la celda tocada, cap 80 por ráfaga) y viaja por `input` RAW (es una TECLA de control, no texto — la excepción RAW del espejo aplica).

**Cazadores que quedaron instalados**:
- **HUD de diagnóstico** en `lan-mirror.html` (3 toques en la barra de estado): V, letra, rejilla, toques, scroll, rueda, buf/vp/base y **alt:SÍ/no**. Convirtió «no funciona» en datos.
- **Sello `PAGE_VERSION`** visible en la barra: una pestaña vieja del móvil se reconecta por el renewal SIN recargar la página y ejecuta código viejo — sin sello, indistinguible de un fallo real. Subirlo en cada edición de la página.

**Bugs satélite del mismo día**: letra inicial a 8px (`Number(null)`=0 → clamp al mínimo; arreglo `parseSavedFontSize` + clave localStorage `-v2`), restore instantáneo del tamaño que provocaba tormentas de redibujado al reconectar (arreglo: `main/mirror-size-governor.js`, gracia 8 s), y contador de historial medido a los 700 ms cuando el snapshot tarda más (arreglo: contador vivo por output).

Tests: `tests/mirror-view-fit.test.js` (rueda), `tests/mirror-size-governor.test.js`, `tests/ws-server-mirror.test.js` (mirror:fit e2e). Probado en real por Luismi: «ahora sí va».
