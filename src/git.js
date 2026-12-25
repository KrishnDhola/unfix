import { spawnSync } from 'node:child_process'

export class UserError extends Error {}

export function git(cwd, args, { allowFail = false } = {}) {
  const run = spawnSync('git', args, { cwd, maxBuffer: 1024 ** 3, windowsHide: true })
  if (run.error) throw new UserError(`could not run git: ${run.error.message}`)
  if (run.status !== 0) {
    if (allowFail) return null
    throw new UserError(`git ${args[0]} failed: ${run.stderr.toString().trim()}`)
  }
  return run.stdout
}

const text = (cwd, args) => git(cwd, args, { allowFail: true })?.toString().trim() || null

export function findRoot(cwd) {
  const root = text(cwd, ['rev-parse', '--show-toplevel'])
  if (!root) throw new UserError('this is not a git repository')
  return root
}

export const gitDir = root => text(root, ['rev-parse', '--absolute-git-dir'])

/** The commit the change started from. */
export function findBase(root, wanted) {
  const candidates = wanted
    ? [wanted, `origin/${wanted}`]
    : [
        process.env.GITHUB_BASE_REF && `origin/${process.env.GITHUB_BASE_REF}`,
        text(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']),
        'origin/main', 'origin/master', 'main', 'master'
      ].filter(Boolean)
  const ref = candidates.find(name => !name.startsWith('-') && text(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]))
  if (!ref) {
    throw new UserError(wanted
      ? `there is no commit or branch "${wanted}" here`
      : 'could not find the main branch, name the branch you started from with --base')
  }
  const base = text(root, ['merge-base', ref, 'HEAD'])
  if (!base) {
    throw new UserError(`"${ref}" and your branch have no commit in common here. In a shallow clone, fetch the full history (fetch-depth: 0)`)
  }
  return { ref, base }
}

/**
 * The files that differ between the base and the working tree, untracked ones
 * included. A rename counts as one removed and one added file.
 */
export function changedFiles(root, base) {
  const fields = git(root, ['diff', '--raw', '-z', '--no-renames', '--no-abbrev', base, '--']).toString().split('\0')
  const files = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode, newMode, , , status] = fields[i].slice(1).split(' ')
    const regular = [oldMode, newMode].every(mode => mode === '000000' || mode.startsWith('100'))
    files.push({ path: fields[i + 1], before: status !== 'A', after: status !== 'D', regular })
  }
  const known = new Map(files.map(file => [file.path, file]))
  for (const path of git(root, ['ls-files', '-z', '--others', '--exclude-standard']).toString().split('\0')) {
    if (!path || path.endsWith('/')) continue
    // Removed from the index but still there
    if (known.has(path)) known.get(path).after = true
    else files.push({ path, before: false, after: true, regular: true })
  }
  return files
}

/** A file as it was at the base, with the line ends of a checkout. */
export const fileAt = (root, base, path) => git(root, ['cat-file', '--filters', `${base}:${path}`])
