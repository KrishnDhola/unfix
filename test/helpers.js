import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const CLI = join(HERE, '../src/cli.js')

/** A throwaway repository. A file with the content null is removed. */
export function repo(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'unfix-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))
  const git = (...args) => {
    const run = spawnSync('git', args, { cwd: dir })
    if (run.status !== 0) throw new Error(run.stderr.toString())
    return run.stdout.toString()
  }
  const write = changes => {
    for (const [path, content] of Object.entries(changes)) {
      if (content === null) {
        rmSync(join(dir, path))
        continue
      }
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), content)
    }
  }
  const commit = () => {
    git('add', '-A')
    git('commit', '-q', '-m', 'x')
  }
  git('init', '-q', '-b', 'main')
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) {
    git('config', key, value)
  }
  symlinkSync(join(HERE, '../node_modules'), join(dir, 'node_modules'), 'junction')
  write({ '.gitignore': 'node_modules\n__pycache__\n.pytest_cache\ndist\n', ...files })
  commit()
  git('switch', '-q', '-c', 'change')
  const env = { ...process.env, GITHUB_ACTIONS: '', GITHUB_BASE_REF: '', NODE_TEST_CONTEXT: undefined }
  return {
    dir, git, write, commit,
    read: path => readFileSync(join(dir, path), 'utf8'),
    exists: path => existsSync(join(dir, path)),
    start: (...args) => spawn(process.execPath, [CLI, ...args], { cwd: dir, env }),
    run(...args) {
      const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { cwd: this.cwd ?? dir, env, encoding: 'utf8' })
      return { status, stdout, stderr }
    },
    /** The verdict of every test, and the whole result. */
    verdicts(...args) {
      const run = this.run('--json', ...args)
      if (!run.stdout) throw new Error(run.stderr)
      const result = JSON.parse(run.stdout)
      return { ...run, result, tests: Object.fromEntries(result.tests.map(test => [test.name, test.verdict])) }
    }
  }
}
