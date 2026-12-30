# ADR 2: Duplicates are blocked by the database

## Context

Approving the same invoice twice can mean paying it twice. A check in the code is not enough: two people can approve two copies at the
same moment, and both checks run before either approval is saved. But two copies must be able to exist, because a person may need to
compare them before choosing one.

## Decision

A [unique index](../../server/db/001_init.sql#L61) covers the supplier and the invoice number, **only
for approved invoices**. Two copies can be open, but PostgreSQL refuses the second approval.

- The number is compared by a [generated column](../../server/db/001_init.sql#L43): upper case, without spaces
  and invisible characters. A no-break space cannot hide a duplicate
  ([test](../../server/test/db/constraints.test.ts#L87)).
- An approved invoice [must have a supplier and a number](../../server/db/001_init.sql#L56). A unique index
  does not compare empty (`NULL`) values, so without this rule they would pass.
- Two [checks](../../server/src/checks.ts#L171) tell the person early. An approved copy blocks approval. An open copy
  needs a written reason.
- If two approvals race, the code [turns the database error into a 409](../../server/src/review.ts#L108) with the id of the
  approved invoice. The [test](../../server/test/db/review.test.ts#L369) holds both approvals after their
  checks, then releases them together: one is approved, and the other still needs review.

A second index does the same for files. The same bytes cannot be uploaded again
[unless the first copy was rejected](../../server/test/db/constraints.test.ts#L115).

## Consequences

- **The rule is only as good as the values.** A misread number, or the wrong supplier, is a different invoice for the index. Punctuation
  counts as well: `AB-12` and `AB12` can both be approved. If the app ignored
  punctuation, two different numbers could look the same, and a valid invoice could never be approved.
- **A reused number is blocked forever.** If a supplier starts its numbers again each year, the second invoice cannot be approved. The
  app has no exception and cannot reopen the first one.
- **One rule lives in two languages.** SQL builds the key, and [`key`](../../server/src/matching.ts#L11) in TypeScript decides what
  counts as empty. A [test](../../server/test/db/constraints.test.ts#L87) compares them for every Unicode character
  they should remove.
- **An open copy is only a warning.** The warning names one copy, the oldest. Approval is refused if it now names a different copy than
  the person saw. If one more copy arrives while the first is still open, or a copy arrives between the checks and the approval,
  nobody is told. Once this invoice is approved, the other copies cannot be.

**Alternative.** A unique index on all invoices would be simpler. It lost because two copies could then never be open together, and a
person could not compare them.

**Choose otherwise when** the business has a better identity for an invoice, such as supplier, number and year: change the index. If an
exception must be possible, store it as a decision of its own, with a name and a reason. Do not remove the index.
