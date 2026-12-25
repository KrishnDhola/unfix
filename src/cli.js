#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { parseArgs, styleText } from 'node:util'
import { UserError } from './git.js'
import { killAll } from './runners.js'
import { unfix } from './unfix.js'

const HELP = `Takes your change out, runs your new tests again, and shows which ones still pass.

USAGE
  unfix [options] [test files or folders] [-- options for the test runner]

OPTIONS
  -b, --base <ref>       The branch or commit you started from (default: the main branch)
      --build <command>  Run this before the tests, when they use built files
      --python <path>    The Python to run pytest with
      --timeout <min>    Minutes that one run of the tests may take (default: 10)
      --strict           Fail on every hollow test, also when another test is real
      --warn             Never fail on hollow tests
      --json             Print the result as JSON
  -v, --version          Print the version
  -h, --help             Print this help

RESULTS
  real      fails without your change, so it tests your change
  hollow    passes with and without your change: it proves nothing about the change,
            but it can still be useful, to hold old behavior in place
  unused    does not load any file you changed
  unclear   can not run without your change, for example because of a new import
  broken    fails with your change too

EXIT CODES
  0  fine
  1  a test is broken, or there are hollow tests and not one real test
  2  something went wrong`

const STYLES = { real: ['✓', 'green'], hollow: ['✗', 'red'], broken: ['!', 'red'], unused: ['?', 'yellow'], unclear: ['?', 'yellow'] }

const paint = (style, text) => styleText(style, text, { stream: process.stdout })

// Names and messages come from the tests: keep them on one line
const plain = text => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')

function print({ base, tests, notes }) {
  let last
  for (const { file, line, name, cases, verdict, reason } of tests) {
    if (file !== last) console.log(`\n${paint('bold', file)}`)
    last = file
    const [mark, color] = STYLES[verdict]
    console.log(`  ${paint(color, `${mark} ${verdict.padEnd(7)}`)} ${plain(name)}${cases > 1 ? ` (${cases} cases)` : ''}${line ? paint('dim', `  :${line}`) : ''}`)
    if (reason) console.log(paint('dim', `            ${plain(reason)}`))
  }
  if (tests.length > 0) console.log()
  for (const note of notes) console.log(paint('dim', `note: ${note}`))
  if (tests.length === 0) return
  const count = verdict => tests.filter(test => test.verdict === verdict).length
  const hollow = count('hollow')
  const total = `${tests.length} new or changed ${tests.length === 1 ? 'test' : 'tests'}`
  if (count('broken') > 0) console.log(paint('red', `${count('broken')} of ${total} can not be judged, because ${count('broken') === 1 ? 'it fails' : 'they fail'} with your change too.`))
  if (hollow > 0) {
    console.log(paint(count('real') > 0 ? 'yellow' : 'red', `${hollow} of ${total} would pass without your change${count('real') > 0 ? `, ${count('real')} would not` : ''}.`))
  }
  else if (count('real') === tests.length) {
    console.log(paint('green', tests.length === 1 ? 'The new or changed test fails without your change. Good.' : `All ${total} fail without your change. Good.`))
  }
  else if (count('broken') === 0) console.log(`${count('real')} of ${total} ${count('real') === 1 ? 'fails' : 'fail'} without your change, none is hollow.`)
  if (count('unused') > 0) console.log('If your tests run built files, name the build command with --build.')
}

function annotate(tests) {
  const escape = text => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
  const property = text => escape(text).replace(/:/g, '%3A').replace(/,/g, '%2C')
  for (const { file, line, name, verdict } of tests) {
    if (verdict === 'hollow') {
      console.log(`::warning file=${property(file)},line=${line ?? 1},title=Hollow test::${escape(`"${name}" passes without the change`)}`)
    }
  }
}

async function main() {
  const args = process.argv.slice(2)
  const split = args.indexOf('--')
  let parsed
  try {
    parsed = parseArgs({
      args: split < 0 ? args : args.slice(0, split),
      allowPositionals: true,
      options: {
        base: { type: 'string', short: 'b' }, build: { type: 'string' }, python: { type: 'string' },
        timeout: { type: 'string', default: '10' }, strict: { type: 'boolean' }, warn: { type: 'boolean' }, json: { type: 'boolean' },
        version: { type: 'boolean', short: 'v' }, help: { type: 'boolean', short: 'h' }
      }
    })
  } catch (error) {
    throw new UserError(`${error.message}\nSee unfix --help`)
  }
  const { values, positionals } = parsed
  if (values.help) return console.log(HELP)
  if (values.version) return console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
  const minutes = Number(values.timeout)
  if (!(minutes > 0)) throw new UserError('--timeout needs a number of minutes')

  let swap
  const stop = code => {
    killAll()
    try {
      swap?.restore()
    } catch (error) {
      console.error(error.message)
    }
    process.exit(code)
  }
  process.on('SIGINT', () => stop(130))
  process.on('SIGTERM', () => stop(143))
  process.on('SIGHUP', () => stop(129))

  const result = await unfix({
    cwd: process.cwd(), base: values.base, paths: positionals, build: values.build, python: values.python,
    extra: split < 0 ? [] : args.slice(split + 1), timeout: minutes * 60000,
    onStep: text => console.error(`unfix: ${text}`), onSwap: value => { swap = value }
  })
  if (values.json) console.log(JSON.stringify(result, null, 2))
  else {
    print(result)
    if (process.env.GITHUB_ACTIONS === 'true') annotate(result.tests)
  }
  const has = verdict => result.tests.some(test => test.verdict === verdict)
  const unproven = has('hollow') && !values.warn && (values.strict || !has('real'))
  process.exitCode = has('broken') || unproven ? 1 : 0
}

main().catch(error => {
  console.error(`unfix: ${error instanceof UserError ? error.message : error.stack}`)
  process.exitCode = 2
})
