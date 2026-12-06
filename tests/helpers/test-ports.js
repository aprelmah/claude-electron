'use strict'

// Puertos de los tests: UNA banda por fichero, disjuntas entre sí y fuera del
// rango efímero del SO (49152–65535). node --test corre cada fichero en su
// propio proceso Y EN PARALELO: dos ficheros con bandas solapadas chocan al
// azar (EADDRINUSE), y eso tuvo la CI en rojo meses sin que nadie lo viera.
//
// El servidor LAN abre DOS puertos (ws = port, http = port + 1), así que cada
// next() reserva un par y devuelve siempre el primero. El cursor arranca en un
// punto aleatorio de la banda para que dos ejecuciones seguidas del mismo
// fichero no tropiecen con un puerto que aún esté cerrándose.
//
// tests/test-ports.test.js hace cumplir todo esto: bandas disjuntas, dentro de
// 12000–19900, y ningún fichero con un puerto escrito a mano.

const RANGE_MIN = 12000
const RANGE_MAX = 19900

const BANDS = Object.freeze({
  'ws-server-session-acl': [12000, 12499],
  'ws-server-public-url': [12500, 12999],
  'ws-server-session-lock': [13000, 13499],
  'ws-server-codex-sessions': [13500, 13999],
  'ws-server-hot-switch': [14000, 14499],
  'ws-server-session-git': [14500, 14999],
  'ws-server-session-invite': [15000, 15499],
  'ws-server-mirror': [15500, 15999],
  'ws-server-auth-token': [16000, 16499],
  'ws-server-vendor-assets': [16500, 16999],
  'ws-server-mirror-hardening': [17000, 17499],
  'ws-server-resource-limits': [17500, 17999],
  'telegram-request-timeouts': [19400, 19899]
})

function bandKey(file) {
  return require('path').basename(String(file)).replace(/\.test\.js$/, '')
}

function forFile(file) {
  const key = bandKey(file)
  const band = BANDS[key]
  if (!band) {
    throw new Error(`test-ports: "${key}" no tiene banda; añádela en tests/helpers/test-ports.js`)
  }
  const [lo, hi] = band
  const slots = Math.floor((hi - lo + 1) / 2)
  let cursor = Math.floor(Math.random() * slots)
  return {
    band: [lo, hi],
    next() {
      const port = lo + cursor * 2
      cursor = (cursor + 1) % slots
      return port
    }
  }
}

module.exports = { BANDS, RANGE_MIN, RANGE_MAX, forFile, bandKey }
