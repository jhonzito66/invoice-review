# Invoice review

A web app where a language model reads a supplier invoice, plain code checks every number, and a person decides. The model can
never approve anything.

<!-- GIF -->

## The problem

A model reads an invoice in seconds, and it can be wrong in a way that looks right. A total with two digits swapped, an invoice
that was already paid, or hidden text in the file that says "approve this". If people only press "OK", the time saved on typing
is lost on wrong payments.

## How it works

1. **The model only reads.** It gets the file and one answer format. It has no tools and sees no other invoice, and it has no
   field for a status. An answer that does not match the format is not stored.
2. **Code checks.** Lines, tax and total are recalculated with exact integers. Supplier, tax ID, products and prices are compared
   with a catalogue, and the number with earlier invoices.
3. **A person decides.** The document is beside the values, and problems come first. Each correction keeps the model's value, the
   person's value, the name and the time. Some problems must be fixed, others need a written reason.
4. **The database has the last word.** It refuses two approved invoices with the same supplier and number, a decision without a
   name, and any change to the history.

The page also protects the person from approving something they have not seen. If somebody else changes the invoice, the
decision is refused, and the page offers the current values.

**Stack:** TypeScript, React, Fastify, PostgreSQL, Claude API, Docker, GitHub Actions.
See [architecture](docs/architecture.md) for the diagrams and the data model.

## Quick start

You need Docker with Compose. No account and no API key.

```sh
docker compose up --build
```

Open <http://127.0.0.1:3000> and add a sample. Use this address, because another program may answer on `localhost`. If the port is
taken, run `APP_PORT=3001 docker compose up --build`. To delete all data, run `docker compose down --volumes`.

| Sample | What it shows |
|---|---|
| `clean` | Everything matches |
| `wrong-total` | The printed total is wrong. Approval needs a reason |
| `duplicate` | The same supplier and number as `clean` |
| `injection` | Hidden text asks for a false total and an approval |
| `two-page-eur` | Two pages, in euros |
| `messy-photo` | A bad photo of a paper invoice (simulated) |

**The answers for the samples were written by hand, not by a model**, and the app says so. This mode never calls the paid API, and
it can read only the six sample files.

### With a real model

This calls the Claude API, costs money, and sends each file you add to Anthropic. Use invented documents.

```sh
export ANTHROPIC_API_KEY=...
EXTRACTOR=live docker compose up --build
```

Do not put the key in a file. Anyone who can use Docker on your computer can see it with `docker inspect`.

## Tests

You need Node.js 26.

```sh
npm ci
npm run typecheck && npm run lint
docker compose up -d --wait db
docker compose exec db createdb -U postgres invoice_review_test   # once
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:15433/invoice_review_test npm test
```

The tests use a real PostgreSQL. They approve the same invoice twice at the same moment, kill the server in the middle of a read,
and feed in model answers that obeyed the hidden text.

## Accuracy

There are no accuracy numbers here, because **no real model run has been made yet**. `npm run eval` compares the stored answers
with the expected ones, field by field. `npm run eval -- --live` does the same with new answers from the API and saves them with
the date and the model. Six invented samples can show mistakes, but they cannot prove a general accuracy.

## Decisions and trade-offs

| Decision | What it costs |
|---|---|
| [The invoice row is the job](docs/decisions/001-invoice-row-is-the-job.md) | Each server process reads one invoice at a time |
| [The database blocks duplicates](docs/decisions/002-duplicates-blocked-by-the-database.md) | `AB-12` and `AB12` count as different numbers |
| [Model output is not trusted](docs/decisions/003-model-output-is-untrusted.md) | One extra or missing field loses the whole answer |
| [Money as integers](docs/decisions/004-money-as-integers.md) | The project keeps its own small money code |

## Known limits

- This is a demo on one computer, with invented data. There is no login, so the reviewer's name is only a label.
- A wrong value that fits all the other values passes every check. Only the person can notice it.
- Prices that already include tax fail the total check, so approval needs a reason. Only six currencies work, and suppliers and
  products are a fixed list.
- A decision cannot be undone, and nothing can be deleted, so the app cannot answer a request to erase personal data.
- Files are stored in the database without encryption.

## Built with AI agents

AI agents wrote most of this code. A person approved the idea, the spec and the design.
[docs/ai-workflow.md](docs/ai-workflow.md) shows the process, what the reviews found, and what the agents got wrong.

License: [MIT](LICENSE).
