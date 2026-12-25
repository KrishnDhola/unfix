import assert from 'node:assert/strict'
import { rmSync, statSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { repo } from './helpers.js'

const PKG = JSON.stringify({ type: 'module', devDependencies: { vitest: '*' } })
const SUM = 'export const sum = list => list.reduce((a, b) => a + b)\n'
const FIXED = 'export const sum = list => list.reduce((a, b) => a + b, 0)\n'
const HEAD = "import { expect, it, describe } from 'vitest'\nimport { sum } from './sum.js'\n"
const OLD_TEST = `${HEAD}
describe('sum', () => {
  it('adds', () => {
    expect(sum([1, 2])).toBe(3)
  })
})
`

test('tells real, hollow and untouched tests apart, and puts everything back', t => {
  const r = repo(t, { 'package.json': PKG, 'sum.js': SUM, 'sum.test.js': OLD_TEST })
  r.write({
    'sum.js': FIXED,
    'sum.test.js': `${HEAD}
const helper = 1

describe('sum', () => {
  it('adds', () => {
    expect(sum([1, 2])).toBe(3)
  })

  // new
  it('takes an empty list', () => {
    expect(sum([])).toBe(0)
  })

  it('does not crash', () => {
    expect(sum).toBeDefined()
  })

  it.each([
    [[], 0],
    [[5], 5]
  ])('table %j', (list, total) => {
    expect(sum(list)).toBe(total)
  })
})
`
  })
  const before = [r.git('status', '--porcelain'), r.read('sum.js'), statSync(join(r.dir, 'sum.js')).mtimeMs]
  const { status, tests, result } = r.verdicts()
  assert.deepEqual(tests, { 'sum takes an empty list': 'real', 'sum does not crash': 'hollow', 'sum table []': 'real' })
  assert.equal(result.tests[2].cases, 2)
  assert.match(result.tests[0].reason, /Reduce of empty array/)
  assert.equal(status, 0)
  const after = [r.git('status', '--porcelain'), r.read('sum.js'), statSync(join(r.dir, 'sum.js')).mtimeMs]
  assert.deepEqual(after.slice(0, 2), before.slice(0, 2))
  assert.ok(Math.abs(after[2] - before[2]) < 5)
  assert.equal(r.exists('.git/unfix'), false)
  const strict = r.run('--strict')
  assert.equal(strict.status, 1)
  assert.match(strict.stdout, /1 of 3 new or changed tests would pass without your change, 2 would not\./)
})

test('committed changes, new files, removed files', t => {
  const r = repo(t, {
    'package.json': PKG, 'gone.js': 'export const x = 1\n',
    'a.js': "import { x } from './gone.js'\nexport const a = () => x\n"
  })
  r.write({
    'gone.js': null, 'lib/new.js': 'export const n = 2\n', 'a.js': "import { n } from './lib/new.js'\nexport const a = () => n\n",
    'a.test.js': "import { expect, it } from 'vitest'\nimport { a } from './a.js'\nit('two', () => {\n  expect(a()).toBe(2)\n})\n",
    'new.test.js': "import { expect, it } from 'vitest'\nimport { n } from './lib/new.js'\nit('new', () => {\n  expect(n).toBe(2)\n})\n"
  })
  r.commit()
  const { status, tests } = r.verdicts()
  assert.deepEqual(tests, { two: 'real', new: 'unclear' })
  assert.equal(status, 0)
  assert.equal(r.git('status', '--porcelain'), '')
  assert.equal(r.exists('gone.js'), false)
  assert.equal(r.exists('lib/new.js'), true)
})

test('tests that do not load the change, and failing tests', t => {
  const r = repo(t, { 'package.json': PKG, 'sum.js': SUM })
  r.write({
    'sum.js': FIXED,
    'other.test.js': "import { expect, it } from 'vitest'\nit('nothing', () => {\n  expect(1).toBe(1)\n})\n",
    'sum.test.js': `${HEAD}it('wrong', () => {\n  expect(sum([])).toBe(7)\n})\nit.skip('later', () => {\n  expect(sum([])).toBe(0)\n})\n`
  })
  const { status, tests } = r.verdicts()
  assert.deepEqual(tests, { nothing: 'unused', wrong: 'broken', later: 'unclear' })
  assert.equal(status, 1)
  assert.deepEqual(r.verdicts('other.test.js').tests, { nothing: 'unused' })
  // The same folder by another name
  r.cwd = `${r.dir}-link`
  symlinkSync(r.dir, r.cwd, 'junction')
  t.after(() => rmSync(r.cwd))
  assert.deepEqual(r.verdicts('other.test.js').tests, { nothing: 'unused' })
  assert.deepEqual(r.verdicts(join(r.cwd, 'other.test.js')).tests, { nothing: 'unused' })
})

test('a build', t => {
  const r = repo(t, {
    'package.json': PKG, 'src/sum.js': SUM,
    'build.js': "import { cpSync } from 'node:fs'\ncpSync('src', 'dist', { recursive: true })\n"
  })
  r.write({
    'src/sum.js': FIXED,
    'sum.test.js': "import { expect, it } from 'vitest'\nimport { sum } from './dist/sum.js'\nit('empty', () => {\n  expect(sum([])).toBe(0)\n})\n"
  })
  assert.deepEqual(r.verdicts('--build', 'node build.js').tests, { empty: 'real' })
  assert.equal(r.read('dist/sum.js'), FIXED)
  assert.deepEqual(r.verdicts().tests, { empty: 'unused' })
})

test('a file that can not be loaded, and tests of another tool', t => {
  const r = repo(t, { 'package.json': PKG, 'sum.js': SUM, 'vitest.config.js': "export default { test: { exclude: ['e2e/**'] } }\n" })
  r.write({ 'sum.js': FIXED, 'e2e/a.spec.js': 'other()\n', 'sum.test.js': `${HEAD}it('empty', () => {\n  expect(sum([])).toBe(0)\n})\n` })
  const { status, tests, result } = r.verdicts()
  assert.deepEqual(tests, { empty: 'real' })
  assert.match(result.notes[0], /ran no tests in e2e\/a\.spec\.js/)
  assert.equal(status, 0)
  r.write({ 'bad.test.js': "import './nowhere.js'\n" })
  const bad = r.verdicts()
  assert.deepEqual(bad.tests, { '(the whole file)': 'broken', empty: 'real' })
  assert.equal(bad.status, 1)
})

test('nothing to do', t => {
  const r = repo(t, { 'package.json': PKG, 'sum.js': SUM, 'sum.test.js': OLD_TEST })
  assert.match(r.run().stdout, /no new or changed tests/)
  assert.equal(r.run('--help').status, 0)
  r.write({ 'sum.test.js': OLD_TEST.replace('[1, 2]', '[2, 1]') })
  const { status, stdout } = r.run()
  assert.match(stdout, /no code to take out/)
  assert.equal(status, 0)
})
