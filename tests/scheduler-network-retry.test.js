'use strict'

// isNetworkError decide qué fallos de una tarea se reintentan (2, 5 y 10 min).
// Los mensajes de abajo son los REALES del histórico de runs (dic-2026): 27 de
// 52 errores eran de red justo en el segundo del disparo (el Mac recién
// despierto, sin red todavía). Límites de uso, autenticación o fallos de la
// propia tarea NO se reintentan: repetirlos no arregla nada y gasta.

const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const { isNetworkError, RETRY_DELAYS_MS } = require('../scheduler/network-retry')

describe('isNetworkError: errores de red → se reintenta', () => {
  const reales = [
    "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
    'API Error: Can’t reach the API server — check your internet or DNS (ENOTFOUND)',
    'API Error: Unable to connect to API (ConnectionRefused)',
    'API Error: Unable to connect to API: SSL certificate verification failed. Check your proxy or corporate SSL certificates'
  ]
  for (const msg of reales) {
    test(`real: ${msg.slice(0, 60)}`, () => assert.equal(isNetworkError(msg), true))
  }

  const codigos = [
    'getaddrinfo ENOTFOUND api.anthropic.com',
    'getaddrinfo EAI_AGAIN api.openai.com',
    'connect ECONNREFUSED 127.0.0.1:443',
    'read ECONNRESET',
    'connect ETIMEDOUT 1.2.3.4:443',
    'connect ENETUNREACH',
    'connect EHOSTUNREACH',
    'socket hang up',
    'claude exit 1: TypeError: fetch failed',
    'API Error: Connection error.',
    'write EPROTO 0080:error:0A000126:SSL routines::unexpected eof while reading',
    'Client network socket disconnected before secure TLS connection was established'
  ]
  for (const msg of codigos) {
    test(`código: ${msg.slice(0, 60)}`, () => assert.equal(isNetworkError(msg), true))
  }

  test('acepta Error con code (y code en cause)', () => {
    const e = new Error('falló')
    e.code = 'ECONNRESET'
    assert.equal(isNetworkError(e), true)
    const f = new Error('fetch failed')
    f.cause = { code: 'ENOTFOUND' }
    assert.equal(isNetworkError(f), true)
  })
})

describe('isNetworkError: lo que NO se reintenta', () => {
  const no = [
    "You've hit your session limit · resets 10:10pm (Europe/Madrid)",
    "You've hit your 5-hour limit · resets 9:50am (Europe/Madrid)",
    'Failed to authenticate: OAuth session expired and could not be refreshed',
    'Invalid API key · Please run /login',
    'API Error: 401 {"type":"error","error":{"type":"authentication_error"}}',
    'API Error: 429 rate_limit_error',
    'CLI devolvió error',
    'claude timeout tras 300000 ms',
    'claude exit 1: sin stderr',
    'codex exit 2: error: unexpected argument',
    // Un límite que además menciona la red sigue siendo un límite.
    'usage limit reached (ECONNRESET while reporting)',
    '',
    null,
    undefined
  ]
  for (const msg of no) {
    test(`no: ${String(msg).slice(0, 60)}`, () => assert.equal(isNetworkError(msg), false))
  }
})

test('calendario de reintentos: 2, 5 y 10 minutos', () => {
  assert.deepEqual(RETRY_DELAYS_MS, [2 * 60_000, 5 * 60_000, 10 * 60_000])
})
