'use strict'

// Un prompt que empieza por «-» rompía el headless: `claude -p "- primero esto"`
// → `error: unknown option`. El parser lo tomaba por una opción. El prompt va
// el ÚLTIMO y detrás de `--` (fin de opciones), en claude y en codex.
// codex usa clap 4 (clap_builder 4.5.58 en el binario), que reconoce `--`; su
// propio error lo sugiere: "to pass '-x' as a value, use '-- -x'".

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHeadlessRunners } = require('../headless-runners')

async function argsFor(cli, opts, deps = {}) {
  let captured = null
  const runners = createHeadlessRunners({
    cliMeta: () => ({ bin: '/fake/cli', envVar: 'FAKE' }),
    buildRuntimeEnv: () => ({ PATH: '/usr/bin' }),
    commandExists: () => true,
    buildFdLimitCommand: (_bin, args) => { captured = args; throw new Error('stop-before-spawn') },
    getCwdSync: () => '/tmp',
    ...deps
  })
  const run = cli === 'codex' ? runners.runCodexHeadless : runners.runClaudeHeadless
  await run(opts).catch(() => {})
  return captured
}

test('claude: el prompt va al final tras `--`, aunque empiece por guion', async () => {
  const args = await argsFor('claude', { prompt: '- primero esto', model: 'opus', sessionId: 'sid-1', appendSystemPrompt: 'sys' })
  assert.deepEqual(args.slice(-2), ['--', '- primero esto'])
  assert.equal(args.indexOf('--'), args.length - 2, 'un solo `--`, justo antes del prompt')
  assert.ok(args.includes('-p'), 'sigue en modo print')
  assert.ok(args.indexOf('--resume') < args.indexOf('--'))
  assert.ok(args.indexOf('--model') < args.indexOf('--'))
})

test('codex exec: el prompt va al final tras `--`', async () => {
  const args = await argsFor('codex', { prompt: '-x empieza con guion' })
  assert.equal(args[0], 'exec')
  assert.deepEqual(args.slice(-2), ['--', '-x empieza con guion'])
})

test('codex exec resume: el id antes, el prompt tras `--`', async () => {
  const args = await argsFor('codex', { prompt: '- sigue', sessionId: 'abc-123', model: 'gpt-5' })
  assert.deepEqual(args.slice(0, 3), ['exec', 'resume', 'abc-123'])
  assert.deepEqual(args.slice(-2), ['--', '- sigue'])
  assert.ok(args.indexOf('-m') < args.indexOf('--'))
})

test('claude: sin modelo y con getDefaultModel inyectado, el spawn lleva --model (gate 1M)', async () => {
  const args = await argsFor('claude', { prompt: 'hola' }, { getDefaultModel: () => 'opus' })
  assert.equal(args[args.indexOf('--model') + 1], 'opus')
})

test('claude: el modelo explícito manda sobre getDefaultModel', async () => {
  const args = await argsFor('claude', { prompt: 'hola', model: 'sonnet' }, { getDefaultModel: () => 'opus' })
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet')
  assert.equal(args.filter((a) => a === '--model').length, 1)
})

test('claude: sin getDefaultModel ni modelo, comportamiento de siempre (sin --model)', async () => {
  const args = await argsFor('claude', { prompt: 'hola' })
  assert.ok(!args.includes('--model'))
})

test('codex: getDefaultModel (de claude) no se le aplica', async () => {
  const args = await argsFor('codex', { prompt: 'hola' }, { getDefaultModel: () => 'opus' })
  assert.ok(!args.includes('-m'))
})
