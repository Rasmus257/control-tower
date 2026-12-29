#!/usr/bin/env node
// Runs src/cli.ts. Node reads TypeScript by itself from 22.18 on, 22.6 to 22.17 need a flag for it.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cli = new URL('./src/cli.ts', import.meta.url)
const [major, minor] = process.versions.node.split('.').map(Number)

if (process.features.typescript) {
  await import(cli.href)
} else if (major > 22 || (major === 22 && minor >= 6)) {
  const flags = ['--experimental-strip-types', '--disable-warning=ExperimentalWarning']
  const { status } = spawnSync(process.execPath, [...flags, fileURLToPath(cli), ...process.argv.slice(2)], {
    stdio: 'inherit',
    windowsHide: true,
  })
  process.exitCode = status ?? 1
} else {
  console.error(`tower: needs Node 22.6 or newer, this is ${process.versions.node}`)
  process.exitCode = 1
}
