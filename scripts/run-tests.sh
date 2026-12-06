#!/usr/bin/env bash
# Corre la suite con el Node QUE LLEVA ELECTRON (ELECTRON_RUN_AS_NODE), no con el
# del sistema: es el runtime real de la app. La CI estuvo meses en rojo probando
# con Node 20 una app que corre en Node 24 — los tests no fallaban por el código,
# fallaban por el runtime equivocado, y el rojo dejó de significar nada.
#
# Uso: bash scripts/run-tests.sh [opciones de node --test] [ficheros]
#      sin ficheros → tests/*.test.js
# TEST_RUNTIME=system fuerza el node del sistema (solo para comparar).
set -euo pipefail
cd "$(dirname "$0")/.."

ARGS=("$@")
HAS_FILES=0
for a in "${ARGS[@]+"${ARGS[@]}"}"; do
  case "$a" in -*) ;; *) HAS_FILES=1 ;; esac
done
if [ "$HAS_FILES" -eq 0 ]; then
  for f in tests/*.test.js; do ARGS+=("$f"); done
fi

ELECTRON_BIN="./node_modules/.bin/electron"
if [ "${TEST_RUNTIME:-electron}" = "electron" ] && [ -x "$ELECTRON_BIN" ]; then
  exec env ELECTRON_RUN_AS_NODE=1 "$ELECTRON_BIN" --test "${ARGS[@]}"
fi

echo "[tests] sin Electron en node_modules: uso el node del sistema ($(node -v))" >&2
exec node --test "${ARGS[@]}"
