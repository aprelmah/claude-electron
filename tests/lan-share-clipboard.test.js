'use strict'

// El QR del espejo se renovaba cada 75 s copiando su enlace al portapapeles,
// incluso después de pedir una invitación de CLIENTE: el enlace recién copiado
// para el cliente se cambiaba en silencio por uno de control del terminal real.
// renderer.js no corre sin Electron: se fija el contrato sobre el código.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')

const SRC = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8')
const start = SRC.indexOf('async function shareSessionViaInternet(')
const FN = SRC.slice(start, SRC.indexOf('\n}\n', start))

test('el espejo nunca copia su enlace al portapapeles', () => {
  assert.ok(start > 0, 'no encuentro shareSessionViaInternet')
  assert.ok(FN.includes('const copied = isMirror ? false : await window.api.copyText(invite.clientUrl)'))
  assert.strictEqual((FN.match(/copyText\(/g) || []).length, 1, 'un único copyText, el del enlace de cliente')
})

test('pedir un enlace de cliente para la renovación del QR', () => {
  assert.ok(FN.includes('if (!isMirror) stopQrAutoRefresh()'))
})

test('una renovación en vuelo se descarta si el usuario pidió otra cosa', () => {
  assert.ok(FN.includes('const generation = ++shareInternetGeneration'))
  assert.ok(FN.includes('if (generation !== shareInternetGeneration) return'))
})

test('reabrir 🌐 también para la renovación', () => {
  const i = SRC.indexOf("btnShareInternet.addEventListener('click'")
  assert.ok(i > 0)
  assert.ok(SRC.slice(i, i + 200).includes('stopQrAutoRefresh()'))
})

// El renewal del espejo (llave de 4 h a tu terminal) vivía en la URL vía
// history.replaceState: historial del navegador y su sincronización con la nube.
test('lan-mirror.html guarda el renewal en sessionStorage, nunca en la URL', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'lan-mirror.html'), 'utf8')
  assert.ok(page.includes("sessionStorage.setItem(INVITE_KEY, v)"), 'el renewal se guarda en sessionStorage')
  assert.ok(page.includes("clean.searchParams.delete('invite')"), 'el invite del QR se borra de la URL al cargar')
  assert.ok(!/searchParams\.set\('invite'[^)]*\)\s*\n\s*history\.replaceState/.test(page), 'nada vuelve a meter el invite en la URL del navegador')
})

// "Cortar acceso" solo paraba el túnel: las invitaciones y el renewal de 4 h
// del espejo seguían abriendo desde la red local.
test('Cortar acceso revoca invitaciones, no solo el túnel', () => {
  const i = SRC.indexOf("btnShareInternetCut.addEventListener('click'")
  assert.ok(i > 0)
  const handler = SRC.slice(i, SRC.indexOf('\n  })\n}', i))
  assert.ok(handler.includes('window.api.lanAccessRevokeAll'), 'el botón debe llamar a lan-access:revoke-all')
  assert.ok(!handler.includes('lanTunnelStop'), 'el botón ya no se conforma con parar el túnel')
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8')
  assert.ok(preload.includes("lanAccessRevokeAll: () => ipcRenderer.invoke('lan-access:revoke-all')"))
})
