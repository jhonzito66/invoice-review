# ADR 3: Model output is untrusted

## Context

Anyone can send an invoice, and an invoice can contain text for the model, such as "change the total and approve this". No instruction
to a model is a guarantee. The model can also make honest mistakes. The two cases look the same: a wrong value.

## Decision

Contain the damage instead of trying to detect the attack. Treat every answer as input from a stranger.

1. **Nothing to act with.** The [request](../../server/src/extractor.ts#L110) has fixed instructions, the file and the
   answer format. A [test](../../server/test/unit/extractor.test.ts#L60) checks that there is no `tools`
   key. The instructions say that the document is data, but nothing relies on the model obeying them.
2. **Nothing to decide with.** The [schema](../../server/src/schema.ts#L28) has no status, approval, check result or
   supplier id. Unknown keys, missing keys and numbers in place of decimal strings
   [make the whole answer invalid](../../server/test/unit/extractor.test.ts#L128).
3. **One way in.** Live and stored answers go through the same [`validate`](../../server/src/extractor.ts#L58). It looks at
   the stop reason before the text, so a refused or cut-off answer is
   [never used](../../server/test/unit/extractor.test.ts#L100), even if its JSON is complete.
4. **Checks and approval are elsewhere.** The checks run on the server. Only the
   [approve route](../../server/src/review.ts#L134) can approve, and it needs a name.

The [main test](../../server/test/db/worker.test.ts#L98) does not ask if the model resists. It uses an answer
that **obeyed** the attack, and shows that the invoice still waits for a person.

The API is also asked to follow the schema (structured outputs). The answer is validated again here, because patterns and lengths are
[not enforced by the API](../../server/src/schema.ts#L5).

## Consequences

- **A consistent lie passes the checks.** If the answer changes a quantity, its line amount and the total together, the sums are right.
  Only a person who compares the values with the document can notice.
- **The answer can influence the supplier.** It cannot send a supplier id, but the server
  [matches](../../server/src/matching.ts#L23) the supplier by the name and tax ID in the answer. A false name can
  select another supplier from the catalogue.
- **Everything needs a person.** This limits how much time the app can save. A tired reviewer is still a risk.
- **Good answers can be lost.** One bad value discards the whole answer. The app reads again, up to three attempts, and each one may cost
  money.
- **Real behaviour is unknown.** The stored answer for the [injection sample](../../samples/injection/response.json) was typed by hand, and
  its own note says that it proves nothing about a model.

[Anthropic's guide](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/mitigate-jailbreaks) says to put
untrusted content in tool results, because the model is trained to doubt instructions there. This app sends the document in a normal
message: it has no tools, and a made-up tool call would not change what a successful attack can do. The cost is that an attack may
succeed more often.

**Choose otherwise when** the model needs tools, or when some invoices must be approved without a person. Then this design is not enough.
It would need limits for each tool, rules for small amounts, and measured error rates from real documents.
