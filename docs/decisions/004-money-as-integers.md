# ADR 4: Money is computed as integers

## Context

A JavaScript `number` cannot hold most decimal amounts exactly: `0.1 + 0.2` is not `0.3`. This app compares totals and tells a person
that an invoice is wrong, so a rounding error in the app would look like an error in the invoice.

## Decision

An amount is a **decimal string** wherever it is stored or sent, and a **`BigInt` of minor units** (such as cents) wherever it is
computed. It never becomes a `number`.

- The schema accepts [one form](../../server/src/money.ts#L10), such as `1234.56`. JSON numbers, separators and exponents
  are [refused](../../server/test/unit/schema.test.ts#L39).
- [`toMinor`](../../server/src/money.ts#L26) converts exactly, or returns `null` if the value has more decimals than the
  currency allows. Extra zeros are fine: `1.5000` is 1.50 USD. The [test](../../server/test/unit/money.test.ts#L5) includes `0.1 + 0.2` and a value
  above 2^53.
- [`multiply`](../../server/src/money.ts#L34) computes quantity x unit price exactly and rounds once, at the end. Half a unit
  goes [away from zero](../../server/test/unit/money.test.ts#L38).
- Sums must match [exactly](../../server/test/unit/checks.test.ts#L130). Only quantity x price may differ
  by [one minor unit](../../server/test/unit/checks.test.ts#L106), because suppliers round in different ways.

All of this is in [money.ts](../../server/src/money.ts), a file of about 50 lines without dependencies. The web app imports it to show
amounts.

## Consequences

- **We own the arithmetic.** There is no library to update, but a mistake in rounding is ours to find.
- **Only six currencies work.** Each one needs its number of decimals in a [table](../../server/src/money.ts#L1). An invoice in any
  other currency cannot be approved.
- **The type system helps only a little.** An amount is a plain `string` in TypeScript, so each boundary must validate it.
- **The database cannot add amounts directly.** They are text inside `jsonb`. A report by month would need casts, and no database constraint
  checks an amount.
- **Tax-inclusive prices fail the total check.** The formula is subtotal - discount + shipping + tax. A person can approve with a reason.

**Alternative.** A decimal library would also work. It costs one more dependency, and this app needs only a few operations.

**Choose otherwise when** the app needs exchange rates, percentages or splitting an amount: use a decimal library with explicit rounding.
If reports in SQL become important, store the amounts in `numeric` columns and keep them as strings in JavaScript.
