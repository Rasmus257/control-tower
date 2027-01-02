// Loaded before Tower in the tests, so a service can have started long ago even on a freshly booted runner.
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'

os.uptime = () => Number(process.env.UP_FOR)
syncBuiltinESMExports()
