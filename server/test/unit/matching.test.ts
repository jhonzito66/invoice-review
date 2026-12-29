import assert from 'node:assert/strict'
import { test } from 'node:test'
import { key, matchesItem, matchSupplier, type Supplier } from '../../src/matching.ts'

const north: Supplier = { id: 1, name: 'Northlight Paper Inc.', taxId: '00-0000011', aliases: ['Northlight'] }
const south: Supplier = { id: 2, name: 'Southmoor Tea Ltd', taxId: null, aliases: [] }
const match = (supplierName: string | null, supplierTaxId: string | null, suppliers = [north, south]) =>
  matchSupplier({ supplierName, supplierTaxId }, suppliers)?.id ?? null

test('keys ignore case and invisible characters, and keep punctuation', () => {
  assert.equal(key(' Tea-1\t2\n'), 'TEA-12')
  // The no-break spaces listed in 001_init.sql, U+0085 (a space only for PostgreSQL) and a zero-width space.
  assert.equal(key('a\u00a0b\u2007c\u202fd\ufeffe\u0085f\u200b'), 'ABCDEF')
  assert.equal(key(null), '')
})

test('a supplier is found by exact name, alias or tax ID', () => {
  assert.equal(match('northlight  PAPER\u00a0inc.', null), 1)
  assert.equal(match('NORTHLIGHT', null), 1)
  assert.equal(match(null, '00-00000 11'), 1)
  assert.equal(match('Unknown trading name', '00-0000011'), 1)
  assert.equal(match('Southmoor Tea Ltd', '99-9999999'), 2)
})

test('a similar or missing supplier is not a match', () => {
  assert.equal(match('Northlight Paper', null), null)
  assert.equal(match('Northlight Paper Inc', '000000011'), null)
  assert.equal(match(null, null), null)
  assert.equal(match('', ' ', [{ ...south, taxId: '', aliases: [' '] }]), null)
})

test('two candidates are never decided by software', () => {
  assert.equal(match('Southmoor Tea Ltd', '00-0000011'), null)
  assert.equal(match('Northlight', null, [north, { ...south, aliases: ['northlight'] }]), null)
})

test('an item is found by SKU or exact description', () => {
  const items = [{ sku: 'NP-1', description: 'Blue card, 50 sheets' }]
  assert.ok(matchesItem({ sku: 'np -1', description: null }, items))
  assert.ok(matchesItem({ sku: null, description: 'BLUE card,\u00a050 sheets' }, items))
  assert.ok(matchesItem({ sku: 'OTHER', description: 'Blue card, 50 sheets' }, items))
  assert.ok(!matchesItem({ sku: 'NP-10', description: 'Blue card' }, items))
  assert.ok(!matchesItem({ sku: 'NP-1', description: null }, []))
  assert.ok(!matchesItem({ sku: '', description: null }, [{ sku: '', description: '' }]))
})
