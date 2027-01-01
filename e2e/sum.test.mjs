import assert from 'node:assert/strict'
import { test } from 'node:test'
import { double, half } from './sum.mjs'

test('half', () => assert.equal(half(4), 2))
test('double', () => assert.equal(double(4), 8))
