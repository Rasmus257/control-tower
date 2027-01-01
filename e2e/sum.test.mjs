import assert from 'node:assert/strict'
import { test } from 'node:test'
import { halve, triple } from './sum.mjs'

test('halve', () => assert.equal(halve(4), 2))
test('triple', () => assert.equal(triple(2), 6))
