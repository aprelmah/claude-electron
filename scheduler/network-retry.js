'use strict'

// ¿Este fallo de una tarea merece reintento? Solo los de RED. En el histórico
// real (dic-2026) 27 de 52 errores eran de red justo en el segundo del disparo:
// el Mac recién despierto y la red aún sin levantar. Un límite de uso, un
// problema de autenticación o un fallo de la propia tarea no se arreglan
// repitiendo — solo gastan.

const RETRY_DELAYS_MS = Object.freeze([2 * 60_000, 5 * 60_000, 10 * 60_000])

// Manda sobre lo de red: "usage limit (ECONNRESET…)" sigue siendo un límite.
const NOT_RETRYABLE = [
  /\blimit\b/i,
  /rate.?limit/i,
  /\b429\b/,
  /authenticat/i,
  /\boauth\b/i,
  /\b40[13]\b/,
  /unauthori[sz]ed/i,
  /forbidden/i,
  /api key/i,
  /\/login\b/i,
  /not logged in/i
]

const NETWORK = [
  /\bENOTFOUND\b/,
  /\bEAI_AGAIN\b/,
  /\bECONNREFUSED\b/,
  /\bECONNRESET\b/,
  /\bECONNABORTED\b/,
  /\bETIMEDOUT\b/,
  /\bENETUNREACH\b/,
  /\bENETDOWN\b/,
  /\bEHOSTUNREACH\b/,
  /\bEPROTO\b/,
  /Connection(Refused|Reset|Closed|Timeout)/,
  /can.t reach the api/i,
  /unable to connect to (the )?api/i,
  /check your internet/i,
  /getaddrinfo/i,
  /socket hang up/i,
  /fetch failed/i,
  /\bconnection error\b/i,
  /network (error|is unreachable)/i,
  /secure TLS connection/i,
  /\b(ssl|tls)\b.*\b(handshake|certificate|connect)/i,
  /ERR_(SSL|TLS)_/
]

function errorText(e) {
  if (e == null) return ''
  if (typeof e === 'string') return e
  const parts = [e.message, e.code]
  if (e.cause && typeof e.cause === 'object') parts.push(e.cause.message, e.cause.code)
  return parts.filter((x) => typeof x === 'string' && x).join(' ')
}

function isNetworkError(e) {
  const text = errorText(e)
  if (!text) return false
  if (NOT_RETRYABLE.some((re) => re.test(text))) return false
  return NETWORK.some((re) => re.test(text))
}

module.exports = { RETRY_DELAYS_MS, isNetworkError }
