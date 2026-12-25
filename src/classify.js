import { posix } from 'node:path'

const TEST_DIRS = new Set([
  'test', 'tests', '__tests__', 'spec', 'specs', 'e2e', '__mocks__', '__snapshots__',
  '__fixtures__', 'fixtures', 'testdata', 'test-utils'
])

const JS_TEST = /\.(test|spec)\.[cm]?[jt]sx?$/
const PY_TEST = /^(test_.*|.*_test)\.py$/

// These decide how the tests run. With the old ones the tests could fail for
// another reason than the old code.
const CONFIG = new RegExp([
  '^package\\.json$', '^(npm-shrinkwrap|package-lock)\\.json$', '\\.lock$', '^(pnpm-lock|pnpm-workspace)\\.yaml$', '^bun\\.lockb$',
  '\\.config\\.[cm]?[jt]s$', '\\.workspace\\.[cm]?[jt]s$', '^[tj]sconfig.*\\.json$', '^\\..*rc(\\.[a-z]+)?$', '^\\.(env|npmrc|swcrc).*$',
  '^pyproject\\.toml$', '^setup\\.(cfg|py)$', '^(tox|pytest)\\.ini$', '^requirements.*\\.(txt|in)$', '^Pipfile$'
].join('|'))

const DOCS = /\.(md|mdx|rst|txt|adoc)$|^(LICENSE|CHANGELOG|README)/i

/** 'js' or 'py' for a file with tests, 'support' for what tests need, 'config', 'docs' or 'source'. */
export function classify(path) {
  const name = posix.basename(path)
  const dirs = posix.dirname(path).split('/')
  if (JS_TEST.test(name)) return 'js'
  if (PY_TEST.test(name)) return 'py'
  if (dirs.includes('__tests__') && /\.[cm]?[jt]sx?$/.test(name)) return 'js'
  if (name === 'conftest.py' || dirs.some(dir => TEST_DIRS.has(dir))) return 'support'
  if (CONFIG.test(name) || dirs.includes('.github')) return 'config'
  if (DOCS.test(name)) return 'docs'
  return 'source'
}
