# 01 - MVP: tasks

Reads with [spec.md](spec.md) and [plan.md](plan.md). One task is one branch and one PR.

**Every task:** smallest change that meets "Done when"; review by a separate agent before merge; typecheck, lint and tests pass;
the PR's Workflow block is filled in with real results; merged after that review, with the owner approving each phase (see the answers in spec.md). Work found outside the task becomes a note.

**[P]** marks tasks that can run at the same time as the others named. They never share a file. All dependencies are installed
in T01, so later tasks do not touch the lockfile.

## Phase 0: Foundation

### T01 - Repository scaffold
- **Files:** `package.json`, `package-lock.json`, `tsconfig.json`, `.oxlintrc.json`, `.gitignore`, `.env.example`, `LICENSE`, `CLAUDE.md`, `README.md` (stub), `.github/workflows/ci.yml`, `.github/pull_request_template.md`, `docs/ai-workflow.md`, `server/package.json`, `web/package.json`, one trivial test
- **What:** Workspaces and all dependencies from the plan. Scripts `typecheck`, `lint`, `test`. CI job 1 with a PostgreSQL service. `CLAUDE.md`: one page of project rules (English, smallest change, money rules, no paid API in tests, invented data only, nobody but a person approves). `ai-workflow.md`: the process and an empty log.
- **Done when:** `npm ci`, `npm run typecheck`, `npm run lint` and `npm test` pass locally and in CI; an unawaited promise fails lint.
- **Depends on:** spec approved, Q3 and Q8 answered, repository created by or with the OK of the owner

### T02 - Database and its guarantees
- **Files:** `server/db/001_init.sql`, `server/db/seed.sql`, `server/src/db.ts`, `server/src/migrate.ts`, `compose.yaml` (database only), `server/test/db/helpers.ts`, `server/test/db/constraints.test.ts`
- **What:** Tables, constraints, indexes, history trigger, invented catalogue, migration script.
- **Done when:** Migrating twice changes nothing; tests prove AC10, AC13, one approved invoice per supplier and number, and one open copy per file; tests refuse a database whose name does not end in `_test`.
- **Depends on:** T01

## Phase 1: Core logic

### T03 - Money and extraction schema [P with T04]
- **Files:** `server/src/money.ts`, `server/src/schema.ts`, `server/test/unit/money.test.ts`, `server/test/unit/schema.test.ts`
- **What:** Decimal string to `BigInt` minor units, multiply with half-up rounding, format. Zod extraction schema and API types. Cap the invoice number length: a 12,800-character number made approval fail with an index-size error.
- **Done when:** AC6 and the schema part of AC4 are tested.
- **Depends on:** T01

### T04 - Sample invoices [P with T03]
- **Files:** `samples/build.ts`, `samples/*/source.html`, `samples/*/document.*`, `samples/*/expected.json`
- **What:** The six documents in the plan, with expected values typed from the source, not from a model.
- **Done when:** All six open correctly and match `expected.json` by eye; names and addresses are invented (addresses use example domains and clearly fictional places); each file is under 1 MB.
- **Depends on:** T01 (the JSON shape is fixed in plan.md)

### T05 - Checks and matching [P with T06]
- **Files:** `server/src/checks.ts`, `server/src/matching.ts`, `server/test/unit/checks.test.ts`, `server/test/unit/matching.test.ts`
- **What:** The check table in the spec as pure functions. Inputs: fields, supplier, items, other invoices with the same number, today's date. Output: check, level, field, message.
- **Done when:** AC7 is met; nothing here reads the clock, the database or the network.
- **Depends on:** T03
- **Design note:** Follow the check messages in [design.md](design.md#copy). Each result names its exact field, including the line `id` (`lines.<id>.amount`), so the screen can link to it.

### T06 - Extractor, live and recorded [P with T05]
- **Files:** `server/src/extractor.ts`, `server/src/samples.ts`, `server/src/config.ts`, `samples/*/response.json`, `server/test/unit/extractor.test.ts`, `server/test/unit/config.test.ts`
- **What:** One validation path for both modes; outcome table from the plan; token limit before the paid call. First responses are written by hand and marked `hand-written`.
- **Done when:** AC3, AC4 and AC5 are tested with a fake client; every row of the outcome table has a test; no test can reach the network.
- **Depends on:** T03, T04
- **Design note:** The hand-written `messy-photo` response misreads one amount (its total check fails), so the correction story in [design.md](design.md#signature-moment-the-total-closes) can be shown. `wrong-total` cannot show it: there the document itself is wrong.

## Phase 2: Backend

### T07 - Upload and read API [P with T08]
- **Files:** `server/src/app.ts`, `server/src/main.ts`, `server/src/upload.ts`, `server/src/invoices.ts`, `server/test/unit/upload.test.ts`, `server/test/db/invoices.test.ts`
- **What:** Endpoints 1 to 7, file detection and limits, `Origin` hook, response headers, error format, log rules. Of a PostgreSQL error, log only `code` and `constraint`: its `detail` holds row values.
- **Checks input:** `checkInvoice` needs the full supplier list, not only the selected one.
- **Done when:** AC19 is tested; the same file twice gives 409 with the first id; detail includes checks and history.
- **Depends on:** T02, T05, T06
- **Design note:** The invoice list returns what each Inbox row shows: status, supplier name, file name, invoice number, currency, total and time received.
- **Note:** Its tests need their own network block, as in `server/test/unit/extractor.test.ts`, one that still allows the test database. A protected PDF is accepted at upload. The API refuses it with `invalid_request`, and it goes to manual entry, as the spec says.

### T08 - Worker: claim, lease, retry [P with T07]
- **Files:** `server/src/worker.ts`, `server/test/db/worker.test.ts`, `server/test/db/worker-child.ts`
- **What:** Claim, extract, match the supplier, save result and event in one transaction; retry with delay; after 3 attempts, manual entry.
- **Done when:** AC11 (real SIGKILL), AC12 and AC17 are tested; two workers never claim the same invoice; an invoice whose worker dies three times still reaches `needs_review`.
- **Depends on:** T02, T05, T06
- **Note:** Its tests need their own network block, as in `server/test/unit/extractor.test.ts`, one that still allows the test database, also in the child process. Log the `status`, `requestId` and `usage` of a failure.

### T09 - Review API
- **Files:** `server/src/review.ts`, `server/src/app.ts`, `server/src/main.ts`, `server/test/db/review.test.ts`, `docs/ai-workflow.md`
- **What:** Endpoints 8 to 11 with versioning, one event per change, and the checks snapshot at decision time. Start the worker in `main.ts`. Add log rows for T01 to T08.
- **Checks input:** `checkInvoice` needs the full supplier list, not only the selected one.
- **Done when:** AC9 (two connections at once), AC15 and the API part of AC14 and AC16 are tested; a sample goes from upload to approved with `curl` alone.
- **Depends on:** T07, T08
- **Design note:** History events about lines store the line number and description, because a line can be removed later.
- **Note:** Save the checks as `detail.checks` of the `approved` or `rejected` event. Without them the invoice detail silently shows today's checks instead of those at the decision.
- **Notes from T08:**
  - Stopping during a live read loses a paid answer unless the process waits for `worker.stop()`, up to about 255 seconds. `main.ts` must choose this on purpose.
  - Retry sets `status` to `queued`, `attempts` to 0, `available_at` to now and `last_error` to null. Without the reset of `attempts`, the invoice comes straight back as `interrupted`.
  - [design.md](design.md#copy) needs text for the `last_error` codes `interrupted` (every attempt died or could not save) and `unexpected`.

## Phase 3: Web

### T10 - Web shell and Inbox [P with T09]
- **Files:** `web/index.html`, `web/vite.config.ts`, `web/src/main.tsx`, `web/src/api.ts`, `web/src/styles.css`, `web/src/Inbox.tsx`
- **What:** Base styles, mode banner, upload by drop or keyboard, samples, list, polling, and the empty, loading, error and refused-file states.
- **Done when:** A sample goes from click to "Needs review" without a reload; the screen works with the keyboard only and at 360 px.
- **Depends on:** T07
- **Design note:** Build from [design.md](design.md): tokens, components, Inbox. It adds two files: `web/src/fonts/atkinson-hyperlegible-next-latin.woff2` and `web/src/fonts/OFL.txt`. They are committed, not an npm dependency.
- **Note:** In `vite.config.ts` use the object form of the proxy, `{ target, changeOrigin: false }`. The short form changes `Host`, and then every POST gets 403.

### T11 - Review screen, reading [P with T13]
- **Files:** `web/src/Review.tsx`, `web/src/DocumentPane.tsx`, `web/src/FieldsForm.tsx` (read-only), `web/src/History.tsx`, `web/src/main.tsx`, `web/src/styles.css`
- **What:** Document beside fields, failed checks linked to fields, response origin, history, decided state.
- **Done when:** All six samples display correctly; the PDF shows in Chrome, Firefox and Safari, or the difference is written in the PR; AC18 holds.
- **Depends on:** T10
- **Design note:** Build from [design.md](design.md): Review layout, states, copy and screen reader behaviour.
- **Note:** The PDF iframe handles its own drops: the guard in `main.tsx` does not see a file dropped on it.

### T12 - Review screen, correcting and deciding
- **Files:** `web/src/Review.tsx`, `web/src/FieldsForm.tsx`, `web/src/api.ts`, `web/src/styles.css`
- **What:** Edit fields and lines, pick supplier, save, "Model read" notes, approve, reject, retry, conflict and unsaved-change handling.
- **Done when:** The UI part of AC8, AC14 and AC16 holds; manual entry works after a failed extraction; focus moves to the first problem after a refused action.
- **Depends on:** T09, T11
- **Design note:** Build from [design.md](design.md): field states, review bar, focus table and decision area. "Your name" is at the top, because saving and retrying need it too, and it is remembered in `localStorage`.
- **Notes from T09:**
  - After a 422 from approve, replace the problem list on screen with `details.checks`. Take `seen` (`check` and `invoiceId`) from the list that is shown. `blocking_checks` lists only the problems that must be fixed, so also reload the detail.
  - After a 500, a network error or a 409, reload the detail, because the save may have worked. If the stored values equal the typed ones, show them as saved. If there is a decision, show it.
  - Problems without an input, `lines` and `lines.<id>`, go in the notice.
- **Note:** The draft keeps the `version` it started from. New data from `usePolled` must never replace the draft or its version: saving an old draft with a new version would bypass the stale-save protection.

### T13 - Run everything with Docker [P with T11]
- **Files:** `Dockerfile`, `.dockerignore`, `compose.yaml`, `.github/workflows/ci.yml`
- **What:** Build the web app, run the server as a non-root user, health checks, ports on `127.0.0.1`, environment pass-through. CI job 2 builds and waits for health.
- **Done when:** From a clean clone without `.env`, `docker compose up` serves the app in recorded mode; data survives a restart; no key is stored in the image.
- **Depends on:** T09, T10
- **Note:** Set `stop_grace_period: 280s` for the app. On SIGTERM the server waits up to 270 seconds for a read that may already be paid for; Compose kills after 10 by default. Start it with `node` directly, so that it gets the signal; a second one ends it at once.
- **Note:** Set `init: true` for the app: without it, process 1 ignores a signal that comes before the server is ready.
- **Note:** The health check must call `127.0.0.1`: the server refuses any other `Host` except `localhost` with 403, and `wget` in Alpine tries only the IPv6 address of `localhost`.
- **Note:** Set `log_error_verbosity=terse` for PostgreSQL in Compose and test it: its own log can quote a document that it refused.

### T14 - End-to-end and accessibility tests
- **Files:** `web/playwright.config.ts`, `web/e2e/review.spec.ts`, `web/e2e/inbox.spec.ts`, `web/e2e/a11y.spec.ts`, `web/e2e/app.ts`, `web/e2e/database.ts`, `package.json`, `web/package.json`, `.github/workflows/ci.yml`
- **What:** The main flow, the duplicate refusal, the stale-tab conflict, and scans of both screens.
- **Done when:** AC20 passes in CI; any serious finding is fixed or listed for T15.
- **Depends on:** T12, T13
- **Note:** Also test the Inbox: its sample list, which is fixed in the web app, matches `meta.samples`; a 404 is requested once, not polled; leaving during an upload asks first; an error in another format (a 431, or `{"error":"Bad Gateway"}` from a proxy) shows the "not responding" text; several files at once each get a result.

### T15 - UI review and polish
- **Files:** `web/src/*`, `docs/ai-workflow.md`
- **What:** A separate agent reviews both screens with the `impeccable` skill: hierarchy, all states, wording, keyboard, screen reader names, 200% zoom, 360 px. Findings go on the PR first, then fixes. Add log rows for T09 to T14.
- **Done when:** AC21 is met: every finding is fixed or answered with a reason; before and after screenshots are on the PR; E2E passes.
- **Depends on:** T14
- **Design note:** Review against [design.md](design.md) and complete its [checklist](design.md#checklist-for-the-ui-review-t15).

## Phase 4: Evaluation

### T16 - Evaluation script [P with T10 to T15]
- **Files:** `server/src/eval.ts`, `server/test/unit/eval.test.ts`, `server/package.json`, `package.json`
- **What:** Field-level scoring of stored responses, `--live` mode, result file.
- **Done when:** AC22 is met with a fake client; the test proves that a wrong, a missing and an invented value are counted separately; output names the origin, model, date and sample size.
- **Depends on:** T05, T06, T09
- **Note:** Its tests need their own network block, as in `server/test/unit/extractor.test.ts`. `askClaude` returns origin `live`: change it to `recorded` before saving a response.
  Done in `runLive`, so a response file and a result file only ever say `recorded` or `hand-written`.

### T17 - Live run (owner)
- **Files:** `samples/*/response.json`, `server/eval-results/*.json`
- **What:** The owner sets the key in their own shell and runs `npm run eval -- --live`. Recheck model ID and price first (`price` in `server/src/eval.ts`), then type "yes" when it asks. Commit the first complete run, good or bad. If the prompt changes afterwards, keep both results.
- **Done when:** Responses are marked `recorded` with model and date; the result file is committed; all tests pass with the new responses; no key is in the diff.
- **Depends on:** T14, T16, Q1 and Q2. Skipped if Q2 is "no"; labels then stay "hand-written"

## Phase 5: Documentation

### T18 - Architecture and decisions [P with T19]
- **Files:** `docs/architecture.md`, `docs/decisions/001-invoice-row-is-the-job.md`, `002-duplicates-blocked-by-the-database.md`, `003-model-output-is-untrusted.md`, `004-money-as-integers.md`
- **What:** Mermaid diagrams of components, statuses, and a crash with recovery. Each ADR on one page: context, decision, alternatives, consequences.
- **Done when:** Diagrams render on GitHub; every statement matches the code, with a link to file or test.
- **Depends on:** T15

### T19 - README and media [P with T18]
- **Files:** `README.md`, `docs/media/*`
- **What:** Problem, short GIF, how it works, quick start with and without a key, decisions and trade-offs, evaluation, known limits (no login, tax-inclusive prices, fixed catalogue, simulated photo, small sample), privacy note, link to the AI workflow.
- **Done when:** The first screen explains the project without scrolling; every command was run from a clean clone; AC23 holds; images have alt text; the GIF is under 5 MB.
- **Depends on:** T15, T17 (or its skip)
- **Note:** Do not quote the score of the `discount` field alone: 5 of the 6 documents have no discount, so "absent on both sides" makes most of it.
- **Note:** Quick start: use `http://127.0.0.1:3000` (another program can answer on `localhost`), `APP_PORT=3001 docker compose up` if the port is taken, and `docker compose up --build` after a `git pull`. In live mode the key is visible in `docker inspect`.

### T20 - Complete the AI workflow document
- **Files:** `docs/ai-workflow.md`
- **What:** Rows for the remaining PRs. A short section with two or three real findings that changed the code, one thing the agents got wrong, and what the owner decided.
- **Done when:** AC24 is met: every claim has a working link; anything without evidence is removed.
- **Depends on:** T18, T19

### T21 - Clean-clone check and publication
- **Files:** none, or small fixes
- **What:** A fresh agent follows only the README from a new clone. Check git history for secrets, private paths and client names. The owner reads all code and makes the repository public.
- **Done when:** AC1, AC2 and AC25 are met with evidence on the PR or issue; the owner confirms they can explain each server file.
- **Depends on:** T20

## Phase 6: Optional

### T22 - Spec for a public demo
- **Files:** `specs/02-public-demo/`
- **What:** Only if Q7 is "yes". Recorded samples only, uploads off, no key on the server, regular data reset, hosting cost, abuse limits. Spec only.
- **Done when:** The owner has approved or dropped it.
- **Depends on:** T21, Q7

## Parallel plan

| Step | Runs together |
|---|---|
| 1 | T01 |
| 2 | T02, T03, T04 |
| 3 | T05, T06 (T02 may still be open) |
| 4 | T07, T08 |
| 5 | T09, T10 |
| 6 | T11, T13, T16 |
| 7 | T12 |
| 8 | T14 |
| 9 | T15, T17 |
| 10 | T18, T19 (T19 waits for T17) |
| 11 | T20, then T21, then T22 if wanted |
