import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { script } from '../src/programs.ts'
import { computer, makeFolder } from './helpers.ts'

const WINDOWS = process.platform === 'win32'
const START = fileURLToPath(new URL('../tower', import.meta.url)).replace(/\\/g, '/')
const HERE = START.replace(/\/tower$/, '')
const SH = WINDOWS
  ? process.env
      .PATH!.split(delimiter)
      .map(dir => join(dir, 'sh.exe'))
      .find(existsSync)
  : '/bin/sh'

test('Tower starts with Bun, with Node where there is no Bun, and says what it needs without both', t => {
  if (!SH) return t.skip('needs the sh that comes with Git')
  const pc = computer()
  const startWith = (...programs: string[]) => {
    const bin = makeFolder(pc.root, `with ${programs.join(' and ')}`)
    for (const name of programs) {
      writeFileSync(join(bin, name), `#!/bin/sh\necho ${name}\nfor one in "$@"; do echo "$one"; done\n`)
      chmodSync(join(bin, name), 0o755)
    }
    const { status, stdout, stderr } = spawnSync(SH, [START, 'status', 'my project'], {
      cwd: pc.project,
      env: { SystemRoot: process.env.SystemRoot, PATH: bin },
      encoding: 'utf8',
    })
    return { status, said: stdout.trim().split(/\r?\n/), err: stderr.trim() }
  }
  const flags = ['--env-file=', `--config=${HERE}/bunfig.toml`]
  assert.deepEqual(startWith('bun', 'node').said, ['bun', ...flags, `${HERE}/tower.mjs`, 'status', 'my project'])
  assert.deepEqual(startWith('node').said, ['node', `${HERE}/tower.mjs`, 'status', 'my project'])
  const neither = startWith()
  assert.deepEqual(
    [neither.status, neither.err],
    [127, 'tower: needs Bun, and it was not found. Get it at https://bun.sh'],
  )
})

test('a project cannot make Tower run its code or use its keys', () => {
  const pc = computer()
  writeFileSync(join(pc.project, 'bunfig.toml'), 'preload = ["./theirs.ts"]\n')
  writeFileSync(join(pc.project, 'theirs.ts'), `console.log('ran the project')`)
  writeFileSync(join(pc.project, '.env'), 'FROM_PROJECT=key\n')
  const probe = join(pc.root, 'probe.mjs')
  writeFileSync(probe, `console.log(process.env.FROM_PROJECT ?? 'nothing')`)
  const [file, ...before] = script(probe)
  assert.equal(execFileSync(file, before, { cwd: pc.project, env: pc.env, encoding: 'utf8' }).trim(), 'nothing')
})

test('the start script keeps what it needs to run on a Mac', { skip: WINDOWS }, () => {
  assert.ok(!readFileSync(START, 'utf8').includes('\r'))
  assert.equal(statSync(START).mode & 0o111, 0o111)
})

test('an error nobody expected says what went wrong in its first line, which is all the panel shows', async () => {
  const pc = computer()
  const file = join(pc.root, 'a file')
  writeFileSync(file, '')
  const { code, err } = await pc.tower(['row', 'needs', 'x'], '', { TOWER_HOME: file })
  assert.equal(code, 1)
  assert.match(err, /^Error: E[A-Z]+: /)
})
