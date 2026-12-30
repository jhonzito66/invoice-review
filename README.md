# Invoice review

**A web app where a language model reads a supplier invoice, plain code checks the sums, and a person decides. The model can never
approve anything.**

<picture>
<source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark) and (max-width: 600px)" srcset="docs/media/hero-phone-dark.png">
<source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/media/hero-dark.png">
<source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: light) and (max-width: 600px)" srcset="docs/media/hero-phone-light.png">
<source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: light)" srcset="docs/media/hero-light.png">
<source media="(prefers-color-scheme: dark) and (max-width: 600px)" srcset="docs/media/hero-phone-dark.svg">
<source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.svg">
<source media="(prefers-color-scheme: light) and (max-width: 600px)" srcset="docs/media/hero-phone-light.svg">
<source media="(prefers-color-scheme: light)" srcset="docs/media/hero-light.svg">
<img src="docs/media/hero-light.png" width="880" alt="176.64 is not 170.64. The app noticed. Left: a creased invoice with a printed total of 170.64. A line connects it to the form of the app on the right, where the total is 176.64. The app warns that the amounts add up to 170.64, a difference of 6.00. Below it, the decision has a Reason field, needed to reject or to approve with open problems, and the buttons Approve invoice and Reject invoice.">
</picture>

*A sample. The photo is simulated, and the wrong total was typed by hand on purpose. No real model run has been made yet.*

[![CI](https://github.com/jhonzito66/invoice-review/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jhonzito66/invoice-review/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-774A00)](LICENSE)

TypeScript, React, Fastify, PostgreSQL, Claude API, Docker, GitHub Actions.

**Documentation:** [Architecture](docs/architecture.md) · [Decisions](docs/decisions) · [Spec](specs/01-mvp/spec.md) · [Plan](specs/01-mvp/plan.md) · [Design guide](specs/01-mvp/design.md) · [AI workflow](docs/ai-workflow.md)

<img src="docs/media/review.gif" width="880" alt="A creased photo of an invoice is loaded and opened next to its form. The check says the amounts add up to 170.64 but the total is 176.64. The reviewer corrects the total to match the photo, all checks pass, and the invoice is approved.">

*The real app with the same sample.*

## Three things to notice

- **The model has no way to approve.** It gets no tools, and its answer has no field for a status. An answer that adds an
  approval is refused as a whole. [Answer format](server/src/schema.ts#L28), [test](server/test/db/worker.test.ts#L98),
  [decision](docs/decisions/003-model-output-is-untrusted.md)
- **PostgreSQL refuses to approve the same invoice twice.** Two people can approve two copies at the same moment, and
  only one approval is saved. [Index](server/db/001_init.sql#L61), [test](server/test/db/review.test.ts#L369),
  [decision](docs/decisions/002-duplicates-blocked-by-the-database.md)
- **Money is never a JavaScript number.** Amounts are strings when stored and exact integers when computed, so a rounding error in
  the app cannot look like an error in the invoice. [Code](server/src/money.ts), [decision](docs/decisions/004-money-as-integers.md)

## How it works

```mermaid
flowchart TB
  File["Invoice: PDF or photo"] --> Read["The model reads it (samples use a stored answer)"]
  Read -->|"values only, never a status"| Check["Code checks sums, supplier and duplicates"]
  Check --> Person["A person compares, corrects and decides"]
  Person --> Yes["Approved"]
  Person --> No["Rejected"]
```

A model can be wrong in a way that looks right: a total with two digits swapped, an invoice that was already paid, or hidden text
that says "approve this". If people only press "OK", the time saved on typing is lost on wrong payments.

- **The model only reads.** It sees one file and no other invoice. An answer that does not match the format is never used as
  invoice data.
- **Code checks.** Line amounts, the subtotal and the total are recalculated with exact integers. The supplier, its tax ID and the
  products are compared with a catalogue, and the invoice number with other invoices.
- **A person decides.** The document is beside the values, and problems come first. Some problems must be fixed, others need a
  written reason. Each correction keeps the model's value, the person's value, the name and the time.
- **The database has the last word.** It refuses a second approval of the same supplier and number, a decision without a name, and
  any edit or deletion in the history.

If somebody else changes the invoice, the decision is refused, and the page offers the current values. If another check fails in the
meantime, approval is refused until the person has seen it. [Two cases are not noticed](docs/architecture.md#protecting-a-decision).

The [architecture page](docs/architecture.md) has the full diagrams and the data model.

## Quick start

You need Docker with Compose. No account and no API key.

```sh
docker compose up --build
```

Open <http://127.0.0.1:3000> and add a sample. Use this address, because another program may answer on `localhost`.

**The answers for the samples were written by hand, not by a model**, and the app says so. This mode never calls the paid API. It
has answers only for the six sample files. Any other file opens as an empty form for you to fill in.

<details>
<summary><b>What each sample shows</b></summary>
<br>

| Sample | What it shows |
|---|---|
| `clean` | Everything matches |
| `wrong-total` | The printed total is wrong. Approval needs a reason |
| `duplicate` | The same supplier and number as `clean`. Add both to see the warning. Then approve one with a reason: the other can no longer be approved |
| `injection` | Pale text asks for a false total and an approval. The stored answer ignores it because a person typed it, so this does not show how a model behaves |
| `two-page-eur` | Two pages, in euros |
| `messy-photo` | A simulated bad photo. The stored answer has a wrong total on purpose, so you can correct it |

</details>

<details>
<summary><b>Change a port or delete the data</b></summary>
<br>

If port 3000 is taken, run `APP_PORT=3001 docker compose up --build`. The database uses port 15433; change it in the same way with
`DB_PORT`, and use the same number in `TEST_DATABASE_URL` below. To delete all data, run `docker compose down --volumes`.

</details>

<details>
<summary><b>Use a real model (costs money)</b></summary>
<br>

This calls the Claude API, costs money, and sends each file you add to Anthropic. Use invented documents.

```sh
read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
EXTRACTOR=live docker compose up --build
```

The first command waits for you to paste the key and press Enter, and shows nothing. Do not write the key in a file or directly in a
command, because the shell saves commands in its history. Anyone who can use Docker on your computer can see the key with
`docker inspect` until you run `docker compose down`.

</details>

## Tests

The tests use a real PostgreSQL. They approve the same invoice twice at the same moment, kill a worker process in the middle of a
read, and feed in model answers that obeyed the hidden text.

<details>
<summary><b>Run the tests</b></summary>
<br>

You need Node.js 26 and Docker.

```sh
npm ci
npm run typecheck && npm run lint
docker compose up -d --wait db
docker compose exec db createdb -U postgres invoice_review_test
export TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:15433/invoice_review_test
npm test
```

Run `createdb` only the first time. The tests erase only databases whose names end in `_test`, so your invoices in the app stay.

The browser tests need the same variable and Playwright's Chromium:

```sh
npx playwright install --no-shell chromium
npm run test:e2e
```

They build the page, make their own database and use port 3100 (change it with `E2E_PORT`). To use your installed Google Chrome
instead, skip the install and run `E2E_CHANNEL=chrome npm run test:e2e`.

</details>

## Known limits

- **There are no accuracy numbers, because no real model run has been made yet.** `npm run eval` compares the stored answers with
  the expected ones, field by field. `npm run eval -- --live` does the same with new answers from the API and saves them with the
  date and the model. Six invented samples can show mistakes, but they cannot prove a general accuracy.
- This is a demo on one computer, with invented data. There is no login, so the reviewer's name is only a label.
- A wrong value that fits all the other values passes every check. Only the person can notice it.
- Prices that already include tax fail the total check, so approval needs a reason. Only six currencies work, and suppliers and
  products are a fixed list without prices.
- A decision cannot be undone, and nothing can be deleted, so the app cannot answer a request to erase personal data.
- Files are stored in the database without encryption.

## What each decision costs

| Decision | Cost |
|---|---|
| [The invoice row is the job](docs/decisions/001-invoice-row-is-the-job.md) | Each server process reads one invoice at a time |
| [The database blocks duplicates](docs/decisions/002-duplicates-blocked-by-the-database.md) | `AB-12` and `AB12` count as different numbers |
| [Model output is not trusted](docs/decisions/003-model-output-is-untrusted.md) | One extra or missing field loses the whole answer, and another read may cost money |
| [Money as integers](docs/decisions/004-money-as-integers.md) | The project keeps its own small money code |

## Built with AI agents

AI agents wrote most of this code. A person approved the idea, the spec and the design.
[The AI workflow page](docs/ai-workflow.md) shows the process, what the reviews found, and what the agents got wrong.

By [João Pedro Barbosa](https://github.com/jhonzito66). See also [Offline goods receiving](https://github.com/jhonzito66/offline-receiving). License: [MIT](LICENSE).
