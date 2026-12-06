# Sandbox del SO para el cliente invitado — PENDIENTE (decidido 2026-12-06)

**Decisión de Luismi:** apuntado como tanda aparte, para después del repaso general de diciembre.

## Qué está cerrado y qué no

Desde `1444f5e` una invitación de cliente:
- ve por `fs:*` SOLO su carpeta (`resolveLanAllowedRoots`, `main/lan-helpers.js`), nunca `$HOME`;
- arranca su claude con `--restricted`: el MODELO no ejecuta comandos ni sale del cwd, y no hereda los settings/hooks del dueño (que llevan `bypassPermissions`).

**Lo que sigue abierto (medido con sonda PTY el 2026-12-06, Claude Code 2.1.337):** el `!cmd` del TUI lo ejecuta el propio usuario sin pasar por permisos ni por `--restricted`. Con `--restricted` y con `--tools Read,Edit,Write,Glob,Grep`, `! cat /etc/hosts` se ejecutó igual. La documentación oficial lo confirma: el shell mode "doesn't require Claude to interpret or approve the command" y corre "unsandboxed in most sessions" (code.claude.com/docs/en/interactive-mode, /sandboxing). No hay flag ni setting documentado que lo desactive.

Consecuencia: **un cliente invitado puede leer cualquier fichero del Mac** (incluido el `config.json` con el Bearer) tecleando `!cat ...`. Regla práctica hasta cerrarlo: invitar solo a gente de confianza.

## Cómo cerrarlo (estimación 1–2 días con pruebas)

Lanzar el claude del invitado dentro de un perfil Seatbelt (`sandbox-exec`, sigue funcionando en macOS 12; es lo que usa el propio sandbox de Claude Code): lectura/escritura solo en el cwd invitado + lo que el binario necesita (runtime, `~/.claude` mínimo para credenciales — ojo: `~/.claude/projects` tiene transcripts de OTROS proyectos y no debe ser legible), red solo hacia la API. Alternativa más fuerte: un usuario macOS dedicado. Probar con la misma sonda (`! cat /etc/hosts`, `! cat ~/.ssh/...`, `! touch ../x`) que distinga el caso bueno del malo.

Trampa de la sonda: en un directorio NO confiado la opción por defecto del diálogo de confianza es "No, exit" — hay que bajar con la flecha antes del Enter, o se mide el diálogo y no el TUI.
