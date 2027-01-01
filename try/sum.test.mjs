import assert from 'node:assert'
import { sum } from './sum.mjs'
console.log('adding up 1, 2, 3')
assert.equal(sum([1, 2, 3]), 6)
console.log('ok')
