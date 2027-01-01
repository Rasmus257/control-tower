import assert from 'node:assert/strict'
import { test } from 'node:test'
import { half } from './sum.mjs'

test('half', () => assert.equal(half(4), 2))
