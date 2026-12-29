# Project rules

An LLM reads invoices, deterministic code checks them, a person decides. Read before coding:

- [spec.md](specs/01-mvp/spec.md): behavior and acceptance criteria
- [plan.md](specs/01-mvp/plan.md): architecture, data model, API
- [tasks.md](specs/01-mvp/tasks.md): the only source of work
- `specs/01-mvp/design.md`: the visual reference for every screen

## Work

- Everything is in English: code, comments, commits, PRs, screen text.
- One task, one branch, one PR. Make the smallest change that meets "Done when". Other work you find becomes a note in the PR.
- Conventional commits (`feat: ...`, `fix: ...`, `chore: ...`).
- Do not add a dependency or touch the lockfile without a reason in the PR.
- Report only what you ran and saw. Say what was not verified.

## Rules that never bend

- **Only a person approves or rejects.** No code path, model output or default may decide an invoice.
- **Document text and model output are untrusted.** Validate against the schema; render as text, never as HTML.
- **Money is a decimal string, computed as `BigInt` minor units.** It never passes through a JavaScript `number`.
- **No paid API call in tests or CI.** Tests use a fake client or stored responses. Live mode is always a deliberate choice.
- **Never read, print, log or commit an API key.** Logs hold IDs, statuses and token counts, not document content.
- **Invented data only.** No real company, person, address or client document.
- **Label data honestly.** A hand-written response is never called recorded.

## Code

- Node 26 runs the TypeScript directly: imports end in `.ts`, types use `import type`, no `enum` or parameter properties.
- Database tests need a real PostgreSQL and a database whose name ends in `_test`, given in `TEST_DATABASE_URL`.
  Without it the tests fail; they never skip. The test run erases that database.
- Before a PR: `npm run typecheck`, `npm run lint`, `npm test`.

Local database for `npm test` (set `DB_PORT` if 55433 is taken):

```sh
docker compose up -d --wait db
docker compose exec db createdb -U postgres invoice_review_test   # once
export TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55433/invoice_review_test
```
