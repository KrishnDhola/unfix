import { readFileSync } from 'node:fs'
import { extname, relative, resolve } from 'node:path'
import { classify } from './classify.js'
import { UserError, changedFiles, fileAt, findBase, findRoot, git, gitDir } from './git.js'
import { execute, groupByRunner, real, runTests } from './runners.js'
import { Swap } from './swap.js'

const CODE = /^\.([cm]?[jt]sx?|vue|svelte|astro|py)$/

/** The numbers of the added and changed lines that have more than brackets or a comment. */
function changedLines(root, base, path) {
  const lines = new Set()
  let line = 0
  for (const text of git(root, ['diff', '--no-color', '--no-ext-diff', '--no-renames', '--unified=0', base, '--', path]).toString().split('\n')) {
    const hunk = /^@@ -\S+ \+(\d+)/.exec(text)
    if (hunk) line = Number(hunk[1])
    else if (line && text.startsWith('+')) {
      if (/\w/.test(text) && !/^\+\s*(\/\/|\/?\*|#)/.test(text)) lines.add(line)
      line++
    }
  }
  return lines
}

/** The last line of the block that starts at `start`, going by the indentation. */
export function blockEnd(lines, start) {
  const indent = text => text.length - text.trimStart().length
  const first = indent(lines[start - 1] ?? '')
  for (let i = start; i < lines.length; i++) {
    if (lines[i].trim() === '' || indent(lines[i]) > first) continue
    // "], (a, b) => {" goes on
    if (/^\s*[)\]}]/.test(lines[i])) {
      if (/[({[]\s*$/.test(lines[i])) continue
      return i + 1
    }
    return i
  }
  return lines.length
}

/** Puts the cases of one test (a table of inputs) together, and leaves out tests that the change does not touch. */
function pickTests(root, base, tests, isNew) {
  const files = new Map()
  const groups = new Map()
  let unplaced = 0
  for (const test of tests) {
    const path = relative(root, test.file).replaceAll('\\', '/')
    if (!files.has(path)) {
      files.set(path, isNew(path)
        ? { all: true, lines: [] }
        : { changed: changedLines(root, base, path), lines: readFileSync(test.file, 'utf8').split(/\r?\n/) })
    }
    const file = files.get(path)
    if (!file.all) {
      if (!test.line) {
        unplaced++
        continue
      }
      const end = test.end ?? blockEnd(file.lines, test.line)
      if (![...file.changed].some(line => line >= test.line && line <= end)) continue
    }
    const key = test.line ? `${path}:${test.line}` : `${path} ${test.name}`
    if (!groups.has(key)) groups.set(key, { path, line: test.line, name: test.name, cases: [] })
    groups.get(key).cases.push(test)
  }
  const picked = [...groups.values()].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
  return { picked, unplaced }
}

const lastLines = text => text.trim().split('\n').slice(-15).join('\n')

const firstLine = text => text?.replace(/\u001b\[[0-9;]*m/g, '').split('\n')
  .map(line => line.replace(/^E\s+/, '').trim()).find(Boolean)?.slice(0, 200) ?? ''

/** What pytest found wrong is in the lines that start with an E. The last one has the cause of a failed import. */
function failure(message, last = false) {
  const lines = [...(message ?? '').matchAll(/^E\s+(.+)$/gm)]
  return firstLine(lines.at(last ? -1 : 0)?.[1] ?? message)
}

/**
 * Compares the runs. A case is matched by file and name; a name that occurs
 * more than once counts as passed only when all of them passed.
 */
function statusOf(tests, test) {
  const found = (tests ?? []).filter(other => other.file === test.file && other.name === test.name)
  if (found.length === 0) return { status: 'missing' }
  return found.find(other => other.status === 'failed') ?? found.find(other => other.status !== 'passed') ?? found[0]
}

function judge(group, without) {
  if (group.cases.some(test => test.status === 'failed')) {
    return { verdict: 'broken', reason: 'fails with your change too' }
  }
  const cases = group.cases.filter(test => test.status === 'passed')
  if (cases.length === 0) return { verdict: 'unclear', reason: 'is skipped' }
  const old = cases.map(test => statusOf(without.tests, test))
  const failed = old.find(test => test.status === 'failed')
  if (failed) return { verdict: 'real', reason: failure(failed.message) }
  if (old.every(test => test.status === 'passed')) return { verdict: 'hollow', reason: 'passes without your change' }
  return {
    verdict: 'unclear',
    reason: without.timedOut ? 'the tests did not finish without your change' : 'can not run without your change'
  }
}

export async function unfix({ cwd, base: wantedBase, paths = [], build, python, extra = [], timeout, onStep = () => {}, onSwap = () => {} }) {
  const root = findRoot(cwd)
  const swap = new Swap(root, gitDir(root))
  onSwap(swap)
  const recovered = swap.recover()
  if (recovered) onStep(`put back ${recovered} files that an interrupted run had left behind`)

  const { ref, base } = findBase(root, wantedBase)
  const changes = changedFiles(root, base).map(file => ({ ...file, kind: classify(file.path) }))
  const only = paths.map(path => relative(real(root), real(resolve(cwd, path))).replaceAll('\\', '/'))
  const selected = path => only.length === 0 || only.some(name => name === '' || path === name || path.startsWith(`${name}/`))
  const testFiles = changes.filter(file => ['js', 'py'].includes(file.kind) && file.after && selected(file.path))
  const sources = changes.filter(file => file.kind === 'source' && file.regular)
  const result = { base: ref, sources: sources.map(file => file.path), tests: [], notes: [] }

  const kept = changes.filter(file => file.kind === 'config' || (file.kind === 'source' && !file.regular))
  if (kept.length > 0) result.notes.push(`left as they are: ${kept.map(file => file.path).join(', ')}`)
  if (testFiles.length === 0) {
    result.notes.unshift('no new or changed tests')
    return result
  }
  if (sources.length === 0) {
    result.notes.unshift('only tests changed, there is no code to take out')
    return result
  }

  const { groups, unknown } = groupByRunner(root, testFiles)
  if (unknown.length > 0) result.notes.push(`found no Vitest or Jest for: ${unknown.join(', ')}`)
  const options = { python, extra, timeout }
  const runAll = async () => {
    if (build) {
      const { code, output, timedOut } = await execute(build, [], { cwd, env: process.env, timeout, shell: true })
      if (code !== 0 || timedOut) return { failed: output }
    }
    const runs = []
    for (const group of groups) runs.push(await runTests(group, options))
    return { runs }
  }

  onStep('running the tests with your change')
  const now = await runAll()
  if (now.failed !== undefined) throw new UserError(`the build failed:\n${lastLines(now.failed)}`)
  const isNew = path => !testFiles.find(file => file.path === path).before
  const picked = groups.map((group, i) => {
    const { tests, output, timedOut } = now.runs[i]
    if (!tests) throw new UserError(`${group.kind} ${timedOut ? 'did not finish in time' : 'gave no result'}:\n${lastLines(output)}`)
    for (const file of group.files) {
      const path = relative(root, file).replaceAll('\\', '/')
      const own = tests.filter(test => test.file === file)
      if (own.length === 0) result.notes.push(`${group.kind} ran no tests in ${path}`)
      for (const test of own.filter(test => test.name === null)) {
        result.tests.push({ file: path, line: null, name: '(the whole file)', cases: 0, verdict: 'broken', reason: `can not be loaded: ${failure(test.message, true)}` })
      }
    }
    const { picked, unplaced } = pickTests(root, base, tests.filter(test => test.name !== null), isNew)
    if (unplaced > 0) result.notes.push(`${group.kind} did not say where ${unplaced} tests are, so they were left out`)
    return picked
  })
  if (picked.flat().every(group => group.cases.every(test => test.status !== 'passed'))) {
    result.tests.push(...picked.flat().map(group => finish(group, judge(group, { tests: [] }))))
    return result
  }

  swap.save(sources.map(file => file.path))
  try {
    onStep(`running them without it (${sources.length} ${sources.length === 1 ? 'file' : 'files'} taken out)`)
    swap.apply(new Map(sources.map(file => [file.path, file.before ? fileAt(root, base, file.path) : null])))
    const old = await runAll()
    const without = old.runs ?? groups.map(() => ({ tests: null }))
    if (old.failed !== undefined) result.notes.push('the build fails without your change')
    const verdicts = picked.map((list, i) => list.map(group => ({ group, ...judge(group, without[i]) })))

    // Do the tests that passed use the changed files at all? They may run a build of the old code
    const broken = sources.filter(file => file.after && CODE.test(extname(file.path)))
    if (broken.length > 0 && !build && verdicts.flat().some(({ verdict }) => verdict === 'hollow')) {
      onStep('checking that the tests use the changed files')
      swap.apply(new Map(broken.map(file => [file.path, Buffer.from('unfix: this file is broken on purpose )]}\n')])))
      const { runs } = await runAll()
      verdicts.forEach((list, i) => list.forEach(entry => {
        if (entry.verdict !== 'hollow') return
        if (entry.group.cases.every(test => test.status !== 'passed' || statusOf(runs[i].tests, test).status === 'passed')) {
          entry.verdict = 'unused'
          entry.reason = 'does not load any file you changed'
        }
      }))
    }
    result.tests.push(...verdicts.flat().map(({ group, verdict, reason }) => finish(group, { verdict, reason })))
  } finally {
    swap.restore()
    // The build has to match the code again
    if (build) await execute(build, [], { cwd, env: process.env, timeout, shell: true })
  }
  return result
}

function finish({ path, line, name, cases }, { verdict, reason }) {
  return { file: path, line, name, cases: cases.length, verdict, reason }
}
