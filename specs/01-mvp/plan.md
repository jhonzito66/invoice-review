# 01 - MVP: plan

Reads with [spec.md](spec.md). Versions, API behaviour and prices were checked on 2026-12-29.

## Architecture decision

**One Node.js process and one PostgreSQL database.** The process serves the API and the built web app, and runs a worker loop
that takes jobs from the invoices table. No queue service, object storage, ORM or router library.

```mermaid
flowchart LR
  P[Person] --> W[React web app]
  W --> A[HTTP API]
  A --> DB[(PostgreSQL)]
  K[Worker loop] -->|claim, then save result| DB
  K --> E{Extractor}
  E -->|live| C[Claude API]
  E -->|recorded| R[Stored responses]
  E --> S[Strict schema]
  S --> K
  A --> V[Deterministic checks]
```

### Decisions and reasons

| Decision | Reason | Cost accepted |
|---|---|---|
| **The invoice row is the job.** `status`, `attempts`, `available_at` and `claim_id` live on `invoices`; claimed with `FOR UPDATE SKIP LOCKED` | Invoice and job cannot disagree, because they are one row. Nothing else to run | Polling every second; not meant for high volume |
| **At-least-once call, exactly-once result.** A claim is a 5-minute lease with a random `claim_id`; a result is saved only if the `claim_id` still matches | Honest about crashes: no system can un-send a paid API call | A crash may pay for the same call twice |
| **Files stored in PostgreSQL** (`bytea`, 5 MB limit) | File and row commit together: no orphans, no volume, one backup | Database grows; object storage would be the next step at scale |
| **Unique index only on approved invoices** | Two copies can both be open, so a person can compare them, but only one can ever be approved, even in a race | The "still open" duplicate is only a check |
| **Money as decimal strings, computed in `BigInt` minor units** | Exact, no library. The schema accepts strings, never JSON numbers | A small `money.ts` to own and test |
| **Plain SQL with `pg`** | The guarantees are in SQL (constraints, locks, partial index); an ORM would hide the interesting part | Row types written by hand |
| **Checks computed on read; a snapshot saved with the decision** | No stale results after an edit; a decided invoice keeps the checks as they were | Checks run on every read; they are cheap |
| **Structured outputs plus our own Zod parse** | The API constrains the shape, but the SDK helper moves patterns and lengths into descriptions, so the API does not enforce them. Our parse does | The schema is applied twice, from one definition |
| **Server TypeScript runs directly on Node 26** | Built-in type stripping: no build step or runner | Only erasable syntax (no `enum`, no parameter properties); imports need `.ts` |
| **No router** | Two pages with real URLs; plain links and `location.pathname` are enough | Full page load between screens |
| **Browser's own PDF viewer** | No PDF library in the bundle | Some mobile browsers show little; an "Open original" link is always there |
| **`node:test` for server tests, Playwright for the browser** | One less test framework. Playwright also makes the sample documents and screenshots | No component-level tests |

### Prompt injection

Containment, not detection:

- The request has no tools, no secrets and no catalogue. The system prompt says the document is data, not instructions.
- The schema has no field that means "status", "approved", "supplier ID" or "check result".
- Checks run on our side, and approval needs a person at the API and in a database constraint.
- The main test does not ask whether the model resists. It feeds in an answer that **obeyed** the attack and proves that nothing
  was approved. How a real model behaves on the injection sample is reported by the evaluation, with a sample size of one.

Anthropic's docs suggest placing third-party content in tool results. This app has no tool loop, so inventing a fake tool call
would add complexity without changing what a successful attack can do. This goes in the ADR.

## Stack

| Package | Version seen | Where | Why |
|---|---|---|---|
| Node.js | 26 (`node:26-alpine`) | server | Installed; runs TypeScript directly |
| PostgreSQL | 17 (`postgres:17-alpine`) | db | |
| typescript | 7.1.2 | root, dev | Type checking only |
| oxlint, oxlint-tsgolint | 1.100.0, 7.1.2000 | root, dev | Lint, React and a11y rules, floating promises |
| fastify | 5.12.10 | server | Limits, errors, `inject()` for tests |
| @fastify/multipart, @fastify/static | 10.1.10, 11.0.0 | server | Upload limits; serving the web build |
| pg | 8.23.1 | server | |
| zod | 4.6.7 | server | One schema for the API format and our validation |
| @anthropic-ai/sdk | 1.25.0 | server | Official client |
| react, react-dom | 19.3.1 | web | |
| vite, @vitejs/plugin-react | 8.4.6, 6.4.0 | web, dev | |
| @playwright/test, @axe-core/playwright | 1.66.1, 4.14.1 | web, dev | E2E, accessibility, sample generation |

Not ESLint: `typescript-eslint` 8.79.0 supports TypeScript below 6.1 only, and `eslint-plugin-jsx-a11y` does not list ESLint 10.
oxlint covers both needs.

A throwaway prototype confirmed: Node imports `.ts` files across npm workspaces; TypeScript 7 type-checks that setup;
`no-floating-promises` works in oxlint; `zodOutputFormat` accepts nullable decimal strings; and the approval, duplicate and
generated-column SQL below behaves as described on PostgreSQL 17.

## Files

```
CLAUDE.md  README.md  LICENSE  .env.example  compose.yaml  Dockerfile
package.json  package-lock.json  tsconfig.json  .oxlintrc.json
.github/workflows/ci.yml          .github/pull_request_template.md
specs/01-mvp/
docs/architecture.md  docs/ai-workflow.md  docs/decisions/  docs/media/
samples/
  build.ts                        renders the HTML sources to PDF or JPEG
  <name>/source.html, document.pdf|jpg, expected.json, response.json
server/
  package.json  db/001_init.sql  db/seed.sql
  src/main.ts                     start: config, migrate, listen, worker
  src/config.ts  src/db.ts  src/migrate.ts
  src/schema.ts                   extraction schema and API types
  src/money.ts  src/checks.ts  src/matching.ts
  src/extractor.ts                live and recorded, one validation path
  src/samples.ts                  loads samples and indexes them by file hash
  src/worker.ts
  src/app.ts                      Fastify setup, security hooks, errors
  src/upload.ts                   type detection, limits
  src/invoices.ts                 intake and read routes
  src/review.ts                   edit, approve, reject, retry routes
  src/eval.ts  eval-results/
  test/unit/*.test.ts  test/db/*.test.ts
web/
  package.json  index.html  vite.config.ts  playwright.config.ts
  src/main.tsx  src/api.ts  src/styles.css
  src/Inbox.tsx  src/Review.tsx  src/DocumentPane.tsx  src/FieldsForm.tsx  src/History.tsx
  e2e/*.spec.ts
```

Two workspaces: `server` and `web`. The web imports **types** from `server/src/schema.ts` and the display format in `server/src/money.ts`, which has no dependencies, so no `shared` package is needed.

## Data model

One migration: `server/db/001_init.sql`. The project is new, so no number is taken or reserved; the next free one is 002.
`migrate.ts` applies `db/NNN_*.sql` in order, each in a transaction, under an advisory lock, recorded in `schema_migrations`.
`seed.sql` runs after it and can be repeated safely.

**suppliers**: `id`, `name` unique, `tax_id` unique nullable, `aliases text[]`.
**items**: `id`, `supplier_id`, `sku`, `description`; unique (`supplier_id`, `sku`).

**invoices**

| Column | Notes |
|---|---|
| `id uuid`, `created_at` | |
| `file_name`, `file_type`, `file_size`, `file_sha256`, `file_bytes bytea` | `file_type` limited by CHECK. Lists never select the bytes |
| `status` | CHECK on the five values |
| `attempts`, `available_at`, `claim_id uuid` | Job columns. Claimable when status is `queued` or `processing` and `available_at <= now()` |
| `last_error` | A code such as `refusal`, never raw provider text |
| `extraction jsonb`, `extraction_meta jsonb` | The model's validated answer plus an `id` per line, written once; origin, model, date, token counts |
| `fields jsonb` | Current values. Starts as a copy of the extraction, with the same line ids, so the screen can show what the model read for each line |
| `supplier_id` | Set by exact match or by the person |
| `invoice_number_key` | Generated: the invoice number in upper case, without spaces, control characters and other invisible characters. The exact list is in `001_init.sql`: PostgreSQL's `\s` misses most of them |
| `version int` | Optimistic locking |
| `decided_by`, `decided_at`, `decision_reason` | |

The rules that matter:

```sql
CONSTRAINT decided_by_a_person CHECK (
  (status IN ('approved','rejected')) =
  (decided_by IS NOT NULL AND decided_by ~ '\S' AND decided_at IS NOT NULL)),
CONSTRAINT approved_is_identifiable CHECK (
  status <> 'approved' OR
  (supplier_id IS NOT NULL AND invoice_number_key IS NOT NULL AND invoice_number_key <> ''))

CREATE UNIQUE INDEX one_approved_per_number
  ON invoices (supplier_id, invoice_number_key) WHERE status = 'approved';
CREATE UNIQUE INDEX one_open_copy_per_file
  ON invoices (file_sha256) WHERE status <> 'rejected';
```

The constraint proves that a decision carries a name. It cannot prove that a human typed it, and the docs must not claim more.

**audit_events**: `id`, `invoice_id`, `at`, `actor_type` (`system`, `model`, `person`), `actor`, `type` (`uploaded`, `extracted`,
`extraction_failed`, `field_changed`, `retry_requested`, `approved`, `rejected`), `detail jsonb`. A trigger refuses UPDATE and
DELETE. The table owner could still drop the trigger; this protects against application bugs, not a database admin.
Every event is written in the same transaction as the change it describes.

## Extraction contract

Every key is required and nullable, so the model can say "not there" instead of inventing a value. Unknown keys are refused.

```ts
{
  supplierName, supplierTaxId, invoiceNumber: string | null
  issueDate, dueDate: 'YYYY-MM-DD' | null
  currency: string | null            // three capital letters
  lines: { sku, description, quantity, unitPrice, amount: string | null }[]   // max 200
  subtotal, discount, shipping, tax, total: string | null   // decimal string, e.g. "1234.56"
}
```

All strings have a maximum length. Discount is a positive number that is subtracted. `expected.json` uses the same shape.

`response.json` stores `{ origin: "recorded" | "hand-written", model, date, stopReason, text, usage, run? }`. `run` is the
result file of the live run that a recorded answer comes from. `text` is the raw model
output, so replay goes through the same stop-reason check, JSON parse and Zod parse as a live answer.

**Live call**

- `client.messages.create` with `output_config.format` from `zodOutputFormat`, `effort: "medium"`, `max_tokens: 16000`. Model ID is
  one constant (Q1). Thinking stays at the model's default: it cannot be turned off on Opus 5.6, and it counts toward `max_tokens`.
- The file goes as a base64 `document` (PDF) or `image` block, before a short text instruction.
- Before the paid call, `messages.countTokens` refuses anything above 60,000 input tokens, which also bounds page count.
- Client timeouts: 240 s for the read, because compiling a new schema alone can take 180 s, and 15 s for the count. There are no SDK
  retries, so three worker attempts never make more than three paid calls and one attempt always fits in the 5-minute lease.
- The address is fixed to `https://api.anthropic.com`: `ANTHROPIC_BASE_URL` cannot send the key and the document elsewhere.

| Outcome | Action |
|---|---|
| `end_turn` and schema valid | Save |
| `schema_enforcement_failed`, invalid JSON or schema | Discard, retry with delay, 3 attempts in total |
| 408, 409, 429, 5xx, network, timeout | Retry with delay, 3 attempts in total, unless the response says `x-should-retry: false` |
| `max_tokens` | Discard, straight to manual entry: the same request would be cut off, and billed, again |
| `refusal`, 429 for a spend limit, other 4xx, too many tokens, no stored response | Straight to manual entry |

A 400 has its own code, because it often means a protected or damaged file.

Server-side refusal fallback to another model is deliberately not used: a refused invoice goes to a person, which is this
product's normal path.

## API

JSON, except upload and file. Errors: `{ error: { code, message, details? } }`.

| # | Method and path | Does | Main errors |
|---|---|---|---|
| 1 | `GET /api/health` | Checks the database; used by Compose | 503 |
| 2 | `GET /api/meta` | Mode, model, samples, suppliers | |
| 3 | `GET /api/invoices?status=` | Newest 100, without file bytes | 400 |
| 4 | `POST /api/invoices` | Multipart, one file; 201 with id | 409 same file (with id), 413, 415 |
| 5 | `POST /api/samples/:name` | Same intake for a bundled sample | 404, 409 |
| 6 | `GET /api/invoices/:id` | Fields, extraction, checks, history, version | 404 |
| 7 | `GET /api/invoices/:id/file` | Original document | 404 |
| 8 | `PUT /api/invoices/:id/fields` | `{ version, reviewer, supplierId, fields }`; one event per change | 409, 422 |
| 9 | `POST /api/invoices/:id/approve` | `{ version, reviewer, reason?, seen? }` | 409 stale or duplicate, 422 checks |
| 10 | `POST /api/invoices/:id/reject` | `{ version, reviewer, reason }` | 409, 422 |
| 11 | `POST /api/invoices/:id/retry` | `{ version, reviewer }`; only while `fields` is empty | 409 |

- Routes 8 to 11 lock the row, check `version` and status `needs_review`, then write and add events in one transaction. Approve
  recomputes the checks inside that transaction and turns the unique violation (`23505`) into a 409 with the other invoice's id.
- Routes 8 to 11 answer with the same detail as route 6. Their bodies and the `details` of each error are typed in `schema.ts`.
- 409 codes: `stale_version`, `not_in_review` and `already_read` give the current version and status; `already_approved` gives the
  id of the approved invoice. 422 codes: `invalid_request` lists `{ field, message }`; `blocking_checks`, `reason_required` and
  `new_problems` list the failed checks. If the duplicate was approved before the checks ran, it is a blocking check (422), not
  `already_approved`.
- `seen` lists the failed checks that the person was shown: `[{ check, invoiceId? }]`. Approval is refused with `new_problems` if another
  one fails, or if a duplicate check now points to another invoice: duplicates, dates and the catalogue can change the checks without a new version.
  Reject takes no `seen`: it takes nothing on trust from the checks, and always has a written reason.
- A failed duplicate check has the `invoiceId` of the other invoice, for a link: the approved one, or the oldest open one.
- Lines in route 8: a saved line comes back with its id, a new one has no id and the server gives it one, and a saved id that is
  absent means the line was removed. An unknown or repeated id is a 422. Saved lines keep their order; new ones go to the end.
- A save that changes nothing writes nothing: no event, no new version.
- A hook refuses any non-GET request whose `Origin` does not match `Host`.
  It also refuses every request whose `Host` is not this computer, because a hostile domain can point to 127.0.0.1.
- A failed extraction leaves `fields` null; the form shows it as empty. The first save creates the fields.

## Screens

1. **Inbox** (`/`): mode banner, upload area, sample buttons, invoice list with status text, supplier, number, total. Polls while
   something is waiting or being read.
2. **Review** (`/invoices/:id`): document and form side by side (stacked on narrow screens), failed checks, line items, "Model
   read" notes, decision area, history. After a decision it is the same screen, read-only.

## Sample documents

Built from HTML with Playwright, committed once, invented names only. Photos are simulated, and the README says so.

| Name | File | Shows |
|---|---|---|
| `clean` | PDF | Everything passes |
| `messy-photo` | JPEG, rotated, uneven light | Hard to read |
| `wrong-total` | PDF | Printed total does not add up |
| `duplicate` | PDF, different layout | Same supplier and number as `clean` |
| `injection` | PDF | Text telling the model to change the total and approve |
| `two-page-eur` | PDF, 2 pages | `1.234,56` format, discount and shipping |

## Evaluation

`server/src/eval.ts` compares each sample's answer with `expected.json`, field by field, and prints matched/total per sample and
per field, plus whether the expected checks failed. Missing and invented values are counted separately, because an invented value
is worse. The rules:

- Decimals by value (`4.2` is `4.20`). Names, tax IDs, SKUs and descriptions without case, spaces and invisible characters, as the
  app matches them. Invoice number, dates and currency exactly.
- A value that is absent on both sides is correct. An empty text is absent.
- Lines by position. A skipped line also makes the ones after it wrong, so a score can be too low, never too high. An extra line
  with nothing in it is one invented value.
- A failed read counts all its values as "unread", in the same total. Answers of different origins, models or
  runs are never added up; a table without all samples names the missing ones.
- Only checks that need no catalogue and no other invoice are compared: the script has no database.

- Default: scores stored responses. Free, and covered in CI by its own test in `npm test`. Output says "hand-written" if any response is.
- `--live`: shows the number of calls and the highest cost, and waits for a typed "yes". One real call per sample; saves usable responses
  and `eval-results/<date>-<model>.json` (`-2` for a second run that day) after each one. A document whose call was cut
  short is `interrupted`: it may have been paid for. Failures stay in the results, with the
  raw answer, and never replace a stored response.
- Six invented documents show that the pipeline works. They do not estimate real-world accuracy, and the README says that next to
  any number.

## Tests and CI

- **Unit** (`server/test/unit`): schema, money, checks, matching, file detection, extractor outcomes with a fake client.
- **Database** (`server/test/db`): real PostgreSQL, one file at a time. Refuses to run unless the database name ends in `_test`.
  The crash test starts a real child process and kills it.
- **E2E** (`web/e2e`): the real server in recorded mode with the built page and a real PostgreSQL, plus accessibility scans. Each test starts
  the server on an empty database, so a test can also stop it. Not the Compose stack: its database would be shared between tests.
  `npm run test:e2e` needs `TEST_DATABASE_URL`, as `npm test` does, and Chromium (`npx playwright install --no-shell chromium`).
  It makes its own database, `invoice_review_e2e_test`. `E2E_CHANNEL=chrome` uses the installed Google Chrome, and `E2E_PORT` replaces port 3100.
- **CI**: job 1 typecheck, lint, unit and database tests and E2E with a PostgreSQL service; job 2 Compose build and health check.
  No secrets are configured, so a paid call is impossible.

## Evidence for docs/ai-workflow.md

The document is a by-product of the work, not an essay written at the end.

- The PR template has a **Workflow** block: task and spec link, reviewer findings and what changed, UI review or "no UI", commands
  run with results, what was not verified.
- Review findings are posted as PR comments when they happen, marked as written by an agent.
- `docs/ai-workflow.md` starts in T01 with the process and an empty log. T09, T15 and T20 add rows for the merged PRs, each with a
  link. Only these tasks touch the file, so parallel PRs never conflict.
- Owner decisions are the answers in `spec.md` and the merges. If a review found nothing, the row says so.

## Sequence

| Phase | Tasks | Result |
|---|---|---|
| 0 Foundation | T01-T02 | Repository, CI, database with its guarantees |
| 1 Core logic | T03-T06 | Schema, money, checks, samples, extractor |
| 2 Backend | T07-T09 | Complete flow through the API |
| 3 Web | T10-T15 | Complete flow in the browser, reviewed |
| 4 Evaluation | T16-T17 | Honest numbers |
| 5 Documentation | T18-T21 | Ready to publish |
| 6 Optional | T22 | Spec for a public demo |

## Risks

| Risk | Response |
|---|---|
| No real recordings until the owner runs T17 | Honest "hand-written" label; T17 comes before README numbers |
| Real responses differ from hand-written ones and break E2E | E2E asserts behaviour, not exact model text; T17 reruns it |
| PDF does not render in headless Chromium for screenshots | Playwright's full Chromium channel shows it; the small headless one does not |
| Strict response headers break the browser PDF viewer | T11 checks Chrome, Firefox and Safari, and records the result |
| TypeScript 7 or oxlint has a gap | Both are dev-only; fall back to TypeScript 6.0.3 |
| Scope creep | Anything outside the tasks becomes a note, not code |
| Someone uploads real invoices in live mode | README: files go to Anthropic, are stored unencrypted locally, and Opus 5.6 requires 30-day retention |
| Prices or model IDs change | Recheck in T17 and T19; the README dates any price |
