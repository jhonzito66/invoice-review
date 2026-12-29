import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatMinor, isCurrency, multiply, sameDecimal, toMinor } from '../../src/money.ts'

test('decimal strings become exact minor units', () => {
  assert.equal(toMinor('0.1', 'USD')! + toMinor('0.2', 'USD')!, toMinor('0.3', 'USD'))
  assert.equal(toMinor('1234.56', 'EUR'), 123456n)
  assert.equal(toMinor('7', 'USD'), 700n)
  assert.equal(toMinor('-0.05', 'USD'), -5n)
  assert.equal(toMinor('-0.00', 'USD'), 0n)
  // 2^53 + 1 is the first integer that a JavaScript number cannot hold.
  assert.equal(toMinor('90071992547409.93', 'USD'), 9007199254740993n)
})

test('decimals beyond the currency are refused, unless they are zeros', () => {
  assert.equal(toMinor('1.005', 'USD'), null)
  assert.equal(toMinor('-1.001', 'USD'), null)
  assert.equal(toMinor('1.5000', 'USD'), 150n)
  assert.equal(toMinor('1500', 'JPY'), 1500n)
  assert.equal(toMinor('1500.00', 'JPY'), 1500n)
  assert.equal(toMinor('1500.5', 'JPY'), null)
})

test('decimals are the same by value, not by spelling', () => {
  for (const [a, b] of [['4.2', '4.20'], ['60', '60.000'], ['007', '7'], ['-0', '0.00']] as const) assert.ok(sameDecimal(a, b), `${a} ${b}`)
  for (const [a, b] of [['4.2', '4.21'], ['42', '4.2'], ['-1', '1'], ['90071992547409.93', '90071992547409.92']] as const) {
    assert.ok(!sameDecimal(a, b), `${a} ${b}`)
  }
})

test('a malformed decimal throws instead of becoming an amount', () => {
  for (const value of ['', ' ', 'abc', '1e3', '0x10', '1,234.56', '1.234,56', '1 234', ' 1', '1\n', '+1', '--1', '.5', '5.', '1.2.3', 'NaN', '١']) {
    assert.throws(() => toMinor(value, 'USD'), /Not a decimal/, JSON.stringify(value))
    assert.throws(() => multiply('1', value, 'USD'), /Not a decimal/, JSON.stringify(value))
  }
})

test('multiplication is exact and rounds half a minor unit away from zero', () => {
  assert.equal(multiply('5', '8.90', 'USD'), 4450n)
  assert.equal(multiply('1', '1.005', 'USD'), 101n) // 1.005 * 100 is 100.49999999999999 in floating point
  assert.equal(multiply('1', '1.00499', 'USD'), 100n)
  assert.equal(multiply('-1', '1.005', 'USD'), -101n)
  assert.equal(multiply('-1', '1.00499', 'USD'), -100n)
  assert.equal(multiply('-1', '-1.005', 'USD'), 101n)
  assert.equal(multiply('0.5', '3', 'JPY'), 2n)
  assert.equal(multiply('2', '3', 'JPY'), 6n)
  assert.equal(multiply('3', '30023997515803.31', 'USD'), 9007199254740993n)
})

test('formatting groups thousands and shows the decimals of the currency', () => {
  assert.equal(formatMinor(128400n, 'USD'), '1,284.00')
  assert.equal(formatMinor(99999n, 'USD'), '999.99')
  assert.equal(formatMinor(5n, 'USD'), '0.05')
  assert.equal(formatMinor(-5n, 'USD'), '-0.05')
  assert.equal(formatMinor(-100000n, 'USD'), '-1,000.00')
  assert.equal(formatMinor(0n, 'USD'), '0.00')
  assert.equal(formatMinor(1284000n, 'JPY'), '1,284,000')
  assert.equal(formatMinor(0n, 'JPY'), '0')
  assert.equal(formatMinor(9007199254740993n, 'USD'), '90,071,992,547,409.93')
})

test('only the six supported currencies are recognised', () => {
  for (const code of ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY']) assert.ok(isCurrency(code), code)
  for (const code of ['BRL', 'KWD', 'usd', '', 'toString']) assert.ok(!isCurrency(code), code)
})
