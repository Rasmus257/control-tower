// Plays ssh in the tests. Git asks it to run git's own program on a server, and it runs that on a folder of this computer, so a
// project with a remote on GitHub fetches and pushes like the real thing and reaches no network.
// Started as: ssh.mjs <folder of the servers> <user@host> <command>.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const [servers, host, command] = process.argv.slice(2)
const [, program, repo] = command?.match(/^git-(upload-pack|receive-pack) '\/?(.+)'$/) ?? []
if (!program) process.exit(1)
const there = join(servers, host.replace(/^.*@/, ''), repo)
process.exit(spawnSync('git', [program, there], { stdio: 'inherit' }).status ?? 1)
