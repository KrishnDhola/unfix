import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { blockEnd } from '../src/unfix.js'
import { classify } from '../src/classify.js'
import { repo } from './helpers.js'

const PKG = JSON.stringify({ type: 'module', devDependencies: { vitest: '*' } })
const NEW = 'export const wait = 0\nexport const mine = "keep me"\n'

/** A repository where the tests hang with the old code. */
function hanging(t) {
  const r = repo(t, { 'package.json': PKG, 'wait.js': 'export const wait = 60000\n' })
  r.write({
    'wait.js': NEW, 'added.js': '// untracked\n',
    'wait.test.js': "import { it } from 'vitest'\nimport { wait } from './wait.js'\nit('ends', async () => {\n  await new Promise(done => setTimeout(done, wait))\n}, 90000)\n"
  })
  return r
}

async function startAndWait(r, ...args) {
  const child = r.start(...args)
  const closed = new Promise(done => child.on('close', done))
  for (let i = 0; i < 300 && r.read('wait.js') === NEW; i++) await sleep(100)
  assert.notEqual(r.read('wait.js'), NEW)
  assert.equal(r.exists('added.js'), false)
  await sleep(300)
  return { child, closed }
}

test('the next run puts back what a killed run left', async t => {
  const r = hanging(t)
  const { child, closed } = await startAndWait(r, '--timeout', '0.3')
  const second = r.run()
  assert.equal(second.status, 2)
  assert.match(second.stderr, /another unfix/)
  child.kill('SIGKILL')
  await closed
  assert.match(r.run('--base', 'nope').stderr, /put back 2 files[^]*no commit or branch "nope"/)
  assert.equal(r.read('wait.js'), NEW)
  assert.equal(r.read('added.js'), '// untracked\n')
})

test('a timeout', t => {
  const r = hanging(t)
  const { tests, result } = r.verdicts('--timeout', '0.15')
  assert.deepEqual(tests, { ends: 'unclear' })
  assert.match(result.tests[0].reason, /did not finish/)
  assert.equal(r.read('wait.js'), NEW)
})

test('an edit during the run is not lost', async t => {
  const r = hanging(t)
  const { child, closed } = await startAndWait(r, '--timeout', '0.15')
  let errors = ''
  child.stderr.on('data', data => { errors += data })
  writeFileSync(join(r.dir, 'wait.js'), 'edited meanwhile')
  assert.equal(await closed, 2)
  assert.equal(r.read('wait.js'), 'edited meanwhile')
  const backup = /your version: (.+)\)/.exec(errors)[1]
  assert.match(errors, /wait\.js/)
  assert.equal(r.read(backup.slice(backup.indexOf('.git'))), NEW)
  assert.equal(r.read('added.js'), '// untracked\n')
})

test('Ctrl+C puts the files back', { skip: process.platform === 'win32' && 'Windows can not send it to one process' }, async t => {
  const r = hanging(t)
  const { child, closed } = await startAndWait(r)
  child.kill('SIGINT')
  assert.equal(await closed, 130)
  assert.equal(r.read('wait.js'), NEW)
  assert.equal(r.exists('added.js'), true)
})

test('wrong use', t => {
  const r = repo(t, { 'a.txt': 'x' })
  for (const args of [['--nope'], ['--timeout', 'x'], ['--base', '--all']]) assert.equal(r.run(...args).status, 2)
})

test('the end of a block', () => {
  const lines = ["it('a', () => {", '  x()', '})', '', 'it.each([', '  1', '])("b", () => {', '  y()', '})', 'const z = 1']
  assert.equal(blockEnd(lines, 1), 3)
  assert.equal(blockEnd(lines, 5), 9)
})

test('kinds of files', () => {
  const kinds = {
    'src/a.ts': 'source', 'src/a.test.ts': 'js', 'pkg/test_a.py': 'py', 'a/__tests__/b.js': 'js', 'tests/helpers.py': 'support',
    'tests/test_a.py': 'py', 'conftest.py': 'support', 'package.json': 'config', 'vite.config.ts': 'config', '.eslintrc.json': 'config',
    'README.md': 'docs', '.github/workflows/a.yml': 'config', 'src/contest.py': 'source', 'src/data.json': 'source', 'src/latest.js': 'source'
  }
  for (const [path, kind] of Object.entries(kinds)) assert.equal(classify(path), kind, path)
})
