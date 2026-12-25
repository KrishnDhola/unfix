import { createHash } from 'node:crypto'
import {
  chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, renameSync, rmSync, rmdirSync, utimesSync, writeFileSync, writeSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { UserError } from './git.js'

const hash = data => createHash('sha256').update(data).digest('hex')

function read(path) {
  try {
    return readFileSync(path)
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null
    throw error
  }
}

function writeSafely(path, data) {
  const file = openSync(`${path}.new`, 'w')
  writeSync(file, data)
  fsyncSync(file)
  closeSync(file)
  renameSync(`${path}.new`, path)
}

function isRunning(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/**
 * Puts old versions of files into the working tree for a moment.
 *
 * The files are copied into the .git directory first, together with a list of
 * them, so that the next run can put them back when this one gets killed.
 */
export class Swap {
  constructor(root, dir) {
    this.root = root
    this.dir = join(dir, 'unfix')
    this.list = join(this.dir, 'list.json')
    this.entries = null
  }

  /** Puts back what a killed run left behind. Returns how many files that were. */
  recover() {
    if (!existsSync(this.list)) {
      return 0
    }
    const { pid, entries } = JSON.parse(readFileSync(this.list, 'utf8'))
    if (pid !== process.pid && isRunning(pid)) {
      throw new UserError(`another unfix (process ${pid}) is running in this repository`)
    }
    this.entries = entries
    const count = entries.filter(entry => entry.written !== undefined).length
    this.restore()
    return count
  }

  save(paths) {
    mkdirSync(this.dir, { recursive: true })
    this.entries = paths.map((path, i) => {
      const data = read(join(this.root, path))
      if (data === null) return { path, original: null }
      const { mode, atimeMs, mtimeMs } = lstatSync(join(this.root, path))
      const backup = `${i}.bak`
      writeSafely(join(this.dir, backup), data)
      return { path, original: hash(data), backup, mode, atimeMs, mtimeMs }
    })
    this.#writeList()
  }

  #writeList() {
    writeSafely(this.list, JSON.stringify({ pid: process.pid, entries: this.entries }))
  }

  /** Makes the saved files look like `versions`: a Map of path to content, null for no file. Others get their own content. */
  apply(versions) {
    const next = this.entries.map(entry => {
      const data = versions.has(entry.path)
        ? versions.get(entry.path)
        : entry.original === null ? null : readFileSync(join(this.dir, entry.backup))
      return { entry, data }
    })
    this.#check()
    // Written down first: after a crash in between, either content is ours
    for (const { entry, data } of next) {
      entry.previous = entry.written
      entry.written = data === null ? null : hash(data)
    }
    this.#writeList()
    for (const { entry, data } of next) this.#put(entry, data)
  }

  #current(entry) {
    const data = read(join(this.root, entry.path))
    return data === null ? null : hash(data)
  }

  #isOurs(entry) {
    const current = this.#current(entry)
    return [entry.original, entry.written, entry.previous].some(known => known !== undefined && known === current)
  }

  #check() {
    const edited = this.entries.find(entry => !this.#isOurs(entry))
    if (edited) throw new UserError(`${edited.path} was changed while unfix was running`)
  }

  #put(entry, data) {
    const path = join(this.root, entry.path)
    if (data === null) {
      rmSync(path, { force: true })
      return
    }
    const isOriginal = hash(data) === entry.original
    if (this.#current(entry) !== hash(data)) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, data)
    }
    if (isOriginal) {
      chmodSync(path, entry.mode)
      // Caches and build tools go by the time
      utimesSync(path, entry.atimeMs / 1000, entry.mtimeMs / 1000)
    }
  }

  /** Puts every file back. Files that someone else changed meanwhile are left alone. */
  restore() {
    if (!this.entries) return
    const kept = []
    for (const entry of this.entries) {
      if (!this.#isOurs(entry)) {
        kept.push(entry)
        continue
      }
      this.#put(entry, entry.original === null ? null : readFileSync(join(this.dir, entry.backup)))
      if (entry.original === null) this.#removeEmptyDirs(dirname(entry.path))
    }
    this.entries = null
    if (kept.length === 0) {
      rmSync(this.dir, { recursive: true, force: true })
      return
    }
    const saved = `${this.dir}-kept-${Date.now()}`
    renameSync(this.dir, saved)
    throw new UserError(
      `these files were changed while unfix was running, so they were not put back:\n` +
      kept.map(({ path, backup }) => `  ${path}${backup ? ` (your version: ${join(saved, backup)})` : ' (it did not exist before)'}`).join('\n'))
  }

  #removeEmptyDirs(dir) {
    while (dir !== '.' && dir !== '') {
      const path = join(this.root, dir)
      if (!existsSync(path) || readdirSync(path).length > 0) return
      rmdirSync(path)
      dir = dirname(dir)
    }
  }
}
