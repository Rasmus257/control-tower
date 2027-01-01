import assert from 'node:assert/strict'
import { test } from 'node:test'
import { double, halve, triple } from './sum.mjs'

test('halve', () => assert.equal(halve(4), 2))
test('triple', () => assert.equal(triple(2), 6))
test('double', () => assert.equal(double(4), 8))
