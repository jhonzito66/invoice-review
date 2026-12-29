const decimals = { USD: 2, EUR: 2, GBP: 2, CAD: 2, AUD: 2, JPY: 0 }

export type Currency = keyof typeof decimals

export function isCurrency(code: string): code is Currency {
  return Object.hasOwn(decimals, code)
}

/** The only accepted form: no exponent, separators, plus sign or spaces. The limits are far above any real invoice. */
export const decimalPattern = /^-?\d{1,15}(\.\d{1,10})?$/

function parse(value: string) {
  if (!decimalPattern.test(value)) throw new Error('Not a decimal string')
  const [whole, fraction = ''] = value.split('.')
  return { digits: BigInt(whole + fraction), scale: fraction.length }
}

/** Compares by value: "4.2" is "4.20". For quantities and unit prices too, which may be finer than a cent. */
export function sameDecimal(a: string, b: string): boolean {
  const x = parse(a)
  const y = parse(b)
  return x.digits * 10n ** BigInt(y.scale) === y.digits * 10n ** BigInt(x.scale)
}

/** Exact minor units (cents), or null if the value has more decimals than the currency. Trailing zeros are fine. */
export function toMinor(value: string, currency: Currency): bigint | null {
  const { digits, scale } = parse(value)
  const units = digits * 10n ** BigInt(decimals[currency])
  const divisor = 10n ** BigInt(scale)
  return units % divisor === 0n ? units / divisor : null
}

/** a x b in minor units. Half a unit rounds away from zero, so a credit mirrors the charge it cancels. */
export function multiply(a: string, b: string, currency: Currency): bigint {
  const x = parse(a)
  const y = parse(b)
  const units = x.digits * y.digits * 10n ** BigInt(decimals[currency])
  const divisor = 10n ** BigInt(x.scale + y.scale)
  const half = units < 0n ? -divisor : divisor
  return (2n * units + half) / (2n * divisor) // BigInt division drops the remainder
}

/** For messages: 128400n USD is "1,284.00". Not a decimal string: it cannot be parsed back. */
export function formatMinor(minor: bigint, currency: Currency): string {
  const places = decimals[currency]
  const digits = String(minor < 0n ? -minor : minor).padStart(places + 1, '0')
  const point = digits.length - places
  const whole = digits.slice(0, point).replace(/\B(?=(\d{3})+$)/g, ',')
  return (minor < 0n ? '-' : '') + whole + (places ? '.' + digits.slice(point) : '')
}
