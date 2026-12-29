import assert from 'node:assert/strict'
import { test } from 'node:test'

test('Node runs TypeScript without a build step', () => {
  assert.equal(process.features.typescript, 'strip')
})
