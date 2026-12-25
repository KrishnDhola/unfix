import assert from 'node:assert/strict'
import { test } from 'node:test'
import { repo } from './helpers.js'

test('Jest in a folder of a monorepo', t => {
  const r = repo(t, {
    'package.json': '{}',
    'packages/a/package.json': JSON.stringify({ scripts: { test: 'jest --silent' } }),
    'packages/a/src/clamp.js': 'exports.clamp = (n, max) => n\n'
  })
  r.write({
    'packages/a/src/clamp.js': 'exports.clamp = (n, max) => Math.min(n, max)\n',
    'packages/a/__tests__/clamp.js': `const { clamp } = require('../src/clamp')
describe('clamp', () => {
  test('limits', () => {
    expect(clamp(9, 5)).toBe(5)
  })
  test('keeps', () => {
    expect(clamp(3, 5)).toBe(3)
  })
})
`
  })
  const { status, tests } = r.verdicts()
  assert.deepEqual(tests, { 'clamp limits': 'real', 'clamp keeps': 'hollow' })
  assert.equal(status, 0)
  assert.match(r.read('packages/a/src/clamp.js'), /Math\.min/)
  const only = "const { clamp } = require('../src/clamp')\ntest('keeps', () => {\n  expect(clamp(3, 5)).toBe(3)\n})\n"
  r.write({ 'packages/a/__tests__/clamp.js': only })
  assert.equal(r.run().status, 1)
  assert.equal(r.run('--warn').status, 0)
})
