import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { UserError } from './git.js'

const SRC = dirname(fileURLToPath(import.meta.url))
const WINDOWS = process.platform === 'win32'

/** The directory and its parents, up to the root of the repository. */
function* upwards(root, dir) {
  for (;;) {
    yield dir
    if (dir === root || dirname(dir) === dir) return
    dir = dirname(dir)
  }
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function findPackage(cwd, name) {
  try {
    return createRequire(join(cwd, 'noop.js')).resolve(`${name}/package.json`)
  } catch {
    return null
  }
}

function findJsRunner(root, file) {
  for (const cwd of upwards(root, dirname(file))) {
    const names = existsSync(cwd) ? readdirSync(cwd) : []
    const pkg = names.includes('package.json') ? readJson(join(cwd, 'package.json')) : null
    const mentions = tool =>
      names.some(name => name.startsWith(`${tool}.config.`)) ||
      Boolean(pkg?.[tool] || pkg?.dependencies?.[tool] || pkg?.devDependencies?.[tool]) ||
      Object.values(pkg?.scripts ?? {}).some(script => new RegExp(`(^|[\\s/])${tool}(\\s|$)`).test(script))
    const kind = ['vitest', 'jest'].find(mentions)
    if (kind) return { kind, cwd }
  }
  // Some projects get their test tool from another package
  for (const cwd of upwards(root, dirname(file))) {
    if (!existsSync(join(cwd, 'package.json'))) continue
    const kind = ['vitest', 'jest'].find(tool => findPackage(cwd, tool))
    return kind ? { kind, cwd } : null
  }
  return null
}

function findPytest(root, file) {
  for (const cwd of upwards(root, dirname(file))) {
    if (['pytest.ini', 'pyproject.toml', 'tox.ini', 'setup.cfg', 'setup.py'].some(name => existsSync(join(cwd, name)))) {
      return { kind: 'pytest', cwd }
    }
  }
  return { kind: 'pytest', cwd: root }
}

/** Sorts the test files by the tool and the directory to run them in. */
export function groupByRunner(root, files) {
  const groups = new Map()
  const unknown = []
  for (const { path, kind } of files) {
    const file = join(root, path)
    const runner = kind === 'py' ? findPytest(root, file) : findJsRunner(root, file)
    if (!runner) {
      unknown.push(path)
      continue
    }
    const key = `${runner.kind} ${runner.cwd}`
    if (!groups.has(key)) groups.set(key, { ...runner, root, files: [] })
    groups.get(key).files.push(file)
  }
  return { groups: [...groups.values()], unknown }
}

function jsBin({ kind, cwd }) {
  const path = findPackage(cwd, kind)
  if (!path) throw new UserError(`${kind} is not installed in ${cwd}`)
  const { bin } = readJson(path)
  return join(dirname(path), typeof bin === 'string' ? bin : bin[kind])
}

function findPython({ root, cwd }, wanted) {
  const inVenv = dir => join(dir, WINDOWS ? 'Scripts/python.exe' : 'bin/python')
  const candidates = wanted
    ? [wanted]
    : [
        process.env.VIRTUAL_ENV && inVenv(process.env.VIRTUAL_ENV),
        ...[...upwards(root, cwd)].flatMap(dir => [inVenv(join(dir, '.venv')), inVenv(join(dir, 'venv'))]).filter(existsSync),
        'python3', 'python'
      ].filter(Boolean)
  const python = candidates.find(name => spawnSync(name, ['-c', 'import pytest'], { cwd, windowsHide: true }).status === 0)
  if (!python) throw new UserError(`could not find a Python with pytest (tried ${candidates.join(', ')}), name one with --python`)
  return python
}

function command(group, report, { python, extra }) {
  const files = group.files.map(file => relative(group.cwd, file).replaceAll('\\', '/'))
  if (group.kind === 'vitest') {
    return [process.execPath, [
      jsBin(group), 'run', ...files, '--reporter=json', `--outputFile=${report}`, '--includeTaskLocation',
      '--coverage.enabled=false', '--bail=0', ...extra
    ]]
  }
  if (group.kind === 'jest') {
    return [process.execPath, [
      jsBin(group), '--json', `--outputFile=${report}`, '--testLocationInResults', '--ci', '--coverage=false', '--bail=0',
      '--watchAll=false', ...extra, '--runTestsByPath', ...files
    ]]
  }
  group.python ??= findPython(group, python)
  return [group.python, [
    '-m', 'pytest', '-p', 'unfix_pytest', '--maxfail=0', '--continue-on-collection-errors', '-o', `cache_dir=${join(dirname(report), 'cache')}`, ...extra, ...files
  ]]
}

const running = new Set()

function kill(child) {
  if (WINDOWS) spawnSync('taskkill', ['/pid', child.pid, '/t', '/f'], { windowsHide: true })
  else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      // Already gone
    }
  }
}

export function killAll() {
  for (const child of running) kill(child)
}

/** Runs a program to its end, together with everything it starts. */
export function execute(file, args, { cwd, env, timeout, shell = false }) {
  return new Promise((done, fail) => {
    // A group of its own, so that all of it can be stopped
    const child = spawn(file, args, { cwd, env, shell, detached: !WINDOWS, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      kill(child)
    }, timeout)
    const add = data => { output = (output + data).slice(-20000) }
    running.add(child)
    child.stdout.on('data', add)
    child.stderr.on('data', add)
    const finish = () => {
      clearTimeout(timer)
      running.delete(child)
    }
    child.on('error', error => {
      finish()
      fail(new UserError(`could not run ${file}: ${error.message}`))
    })
    child.on('close', code => {
      finish()
      done({ code, output, timedOut })
    })
  })
}

/** One spelling for a path that can be written in several ways: links, or short names on Windows. */
export const real = path => {
  try {
    return realpathSync.native(path)
  } catch {
    return resolve(path)
  }
}

/**
 * The results in one form: {file, name, line, end, status, message}, with status
 * passed, failed or skipped. A file that could not be loaded has the name null.
 */
function parse(kind, report) {
  const data = readJson(report)
  if (!data) return null
  if (kind === 'pytest') return data
  return data.testResults.flatMap(({ name: file, status, message, assertionResults }) => assertionResults.length === 0 && status === 'failed'
    ? [{ file, name: null, status, message }]
    : assertionResults.map(result => ({
    file,
    name: result.fullName.trim(),
    line: result.location?.line ?? null,
    end: null,
    status: ['passed', 'failed'].includes(result.status) ? result.status : 'skipped',
    message: result.failureMessages?.[0] ?? ''
  })))
}

/** Runs the test files of a group. `tests` is null when the runner did not get to a result. */
export async function runTests(group, options) {
  const dir = mkdtempSync(join(tmpdir(), 'unfix-'))
  try {
    const report = join(dir, 'report.json')
    const [file, args] = command(group, report, options)
    const env = { ...process.env, CI: 'true', UNFIX_REPORT: report }
    if (group.kind === 'pytest') {
      env.PYTHONPATH = [SRC, process.env.PYTHONPATH].filter(Boolean).join(delimiter)
      // Leave no compiled files of the old code behind
      env.PYTHONDONTWRITEBYTECODE = '1'
    }
    const { output, timedOut } = await execute(file, args, { cwd: group.cwd, env, timeout: options.timeout })
    const wanted = new Map(group.files.map(path => [real(path), path]))
    const tests = timedOut ? null : parse(group.kind, report)
      ?.map(test => ({ ...test, file: wanted.get(real(test.file ?? '')) }))
      .filter(test => test.file) ?? null
    return { tests, output, timedOut }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}
