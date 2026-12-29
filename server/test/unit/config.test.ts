import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractorConfig } from '../../src/config.ts'

test('recorded is the default, and a key alone does not change that', () => {
  for (const EXTRACTOR of [undefined, '', 'recorded']) {
    assert.deepEqual(extractorConfig({ EXTRACTOR, ANTHROPIC_API_KEY: 'test-key' }), { mode: 'recorded' })
  }
})

test('live needs both the setting and a key', () => {
  assert.deepEqual(extractorConfig({ EXTRACTOR: 'live', ANTHROPIC_API_KEY: ' test-key\n' }), { mode: 'live', apiKey: 'test-key' })
  for (const ANTHROPIC_API_KEY of [undefined, '', ' ']) {
    assert.throws(() => extractorConfig({ EXTRACTOR: 'live', ANTHROPIC_API_KEY }), /EXTRACTOR=live needs ANTHROPIC_API_KEY/)
  }
})

test('any other mode stops the start, without printing a value', () => {
  for (const EXTRACTOR of ['Live', 'true', 'test-key']) {
    assert.throws(() => extractorConfig({ EXTRACTOR, ANTHROPIC_API_KEY: 'test-key' }),
      { message: 'EXTRACTOR must be "recorded" or "live"' })
  }
})
