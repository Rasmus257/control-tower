#!/usr/bin/env node
// Runs src/cli.ts. Bun does that by itself, and Node from 22.18 on. Node 22.6 to 22.17 need a flag for it.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const OLDEST_BUN = [1, 4, 0]
const cli = new URL('./src/cli.ts', import.meta.url)
const numbers = version => version.split('.').map(part => parseInt(part))
const [major, minor] = numbers(process.versions.node)
const handOver = (program, ...before) => {
  const { status } = spawnSync(program, [...before, ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true })
  process.exitCode = status ?? 1
}

if (process.versions.bun) {
  const bun = numbers(process.versions.bun)
  const first = OLDEST_BUN.findIndex((number, index) => number !== bun[index])
  if (first < 0 || bun[first] > OLDEST_BUN[first]) await import(cli.href)
  else {
    const node = (await import('./src/programs.ts')).findNode()
    if (node) handOver(...node, fileURLToPath(import.meta.url))
    else {
      console.error(
        `tower: needs Bun ${OLDEST_BUN.join('.')} or newer, this is ${process.versions.bun}. Run: bun upgrade`,
      )
      process.exitCode = 1
    }
  }
} else if (process.features.typescript) {
  await import(cli.href)
} else if (major > 22 || (major === 22 && minor >= 6)) {
  handOver(process.execPath, '--experimental-strip-types', '--disable-warning=ExperimentalWarning', fileURLToPath(cli))
} else {
  console.error(`tower: needs Bun, or Node 22.6 or newer. This is Node ${process.versions.node}`)
  process.exitCode = 1
}
