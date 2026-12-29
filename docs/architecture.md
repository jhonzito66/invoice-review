# Architecture

## The problem

Typing supplier invoices into a system is slow, and a language model can read them. But a model can misread a digit, invent a
value, or follow an instruction that somebody hid in the document. So here **the model only proposes values, software checks them,
and a person decides**. This page explains how the code keeps those three jobs apart. The product rules are in
[spec.md](../specs/01-mvp/spec.md), and the screens are described in [design.md](../specs/01-mvp/design.md).

**What has not been shown yet:** the default mode, `recorded`, calls no model. It replays the stored answers of six invented
samples, and all six were typed by hand (`response.json` in each folder of [samples](../samples)). No live model run has been made in this project yet, so
nothing here says how well a model reads invoices.

## Components

One Node.js process and one PostgreSQL database. The process serves the web app and the API, and runs the
only worker. Compose does not restart it after a crash.

```mermaid
flowchart TB
  P[Person] --> W[React web app]
  subgraph N[One Node.js process]
    A[HTTP API]
    C[Checks]
    K[Worker loop]
    E{Extractor}
    V[Schema validation]
  end
  W --> A
  A -->|to show or decide an open invoice| C
  A --> DB[(PostgreSQL)]
  K -->|claim, then save| DB
  K --> E
  E -->|recorded, the default| R[Stored answers]
  E -->|live| M[Claude API]
  R --> V
  M --> V
  V -->|valid values or an error code| K
```

- [main.ts](../server/src/main.ts#L10) checks the configuration, migrates the database, opens the
  port, and starts the worker last.
- [config.ts](../server/src/config.ts#L4) needs both `EXTRACTOR=live` and a key for live mode.
  A key alone changes nothing ([test](../server/test/unit/config.test.ts#L5)).
- Both modes pass through the same [`validate`](../server/src/extractor.ts#L58) function.
- [checks.ts](../server/src/checks.ts#L34) has plain functions of the data. They do not call the model.
- [eval.ts](../server/src/eval.ts#L197) is a second program. It scores the stored answers, and with `--live` it can make paid calls
  without the worker: at most one per sample, and only with a key and a typed "yes"
  ([test](../server/test/unit/eval.test.ts#L233)). No live run has been made.
- [compose.yaml](../compose.yaml) runs the two containers and publishes their ports on `127.0.0.1` only.

## The life of an invoice

```mermaid
stateDiagram-v2
  [*] --> queued: file uploaded
  queued --> processing: worker claims it
  processing --> queued: failure that may pass, attempts 1 and 2
  processing --> processing: lease ended, claimed again
  processing --> needs_review: values read, or no more attempts
  needs_review --> needs_review: person saves corrections
  needs_review --> queued: person asks to read again, only while there are no values
  needs_review --> approved: person approves
  needs_review --> rejected: person rejects
  approved --> [*]
  rejected --> [*]
```

There is no "failed" status. When reading fails for good, a person gets the empty form and the reason, and can type the values, ask
for another read, or reject. The worker writes only the first three statuses. The last two are written in one place,
[`decide`](../server/src/review.ts#L100), and a
[database constraint](../server/db/001_init.sql#L52) refuses them without a name and a time
([test](../server/test/db/constraints.test.ts#L68)).

## One read

```mermaid
sequenceDiagram
  actor P as Person
  participant A as API
  participant D as PostgreSQL
  participant K as Worker
  participant M as Claude API
  P->>A: upload a file
  A->>D: file, status queued, "uploaded" event
  A-->>P: 201 with the id
  K->>D: claim: processing, attempt + 1, new claim_id, 5-minute lease
  Note over K,D: committed, so no lock is held during the read
  K->>M: count tokens, 15 s limit
  K->>M: read the document, 240 s limit
  M-->>K: stop reason and text
  K->>K: check stop reason, parse JSON, validate schema
  alt valid values
    K->>D: values, origin, supplier match, needs_review, "extracted" event
  else may pass: timeout, 5xx, invalid answer,<br/>429 except a spend limit
    K->>D: queued again after 30 s, then 2 min, with an error code
  else refusal, cut-off answer, too many tokens, invalid key,<br/>rejected request, spend limit, or third failure
    K->>D: needs_review with an error code, "extraction_failed" event
  end
```

This is the live path. In recorded mode, the SHA-256 of the file finds the stored answer, and any other file goes to manual entry.

- **What is stored:** the validated values, twice. `extraction` is what the model gave plus an id for each line, and the app
  never changes it. `fields` is the copy that a person corrects. Origin, model, date and token counts are stored beside them
  ([code](../server/src/worker.ts#L101), [test](../server/test/db/worker.test.ts#L84)).
- **What is not stored:** the text of a failed answer. Only a code remains, such as `refusal`. The log adds the HTTP status, request
  id and token counts ([test](../server/test/db/worker.test.ts#L226)). An attempt that will be
  repeated is in the log, but not in the invoice history.
- **Retries:** the [failure table](../server/src/extractor.ts#L24) says which causes may pass. The SDK's own retries are
  off, so one attempt is at most one paid call ([test](../server/test/unit/extractor.test.ts#L145)).
- **Crashes:** see [ADR 1](decisions/001-invoice-row-is-the-job.md).

## Untrusted text

The design assumes that a document can fool the model completely, and limits what that can do.

- The model gets [one request](../server/src/extractor.ts#L110) with fixed instructions, the file and the
  answer format. It has no tools, and it sees no catalogue and no other invoice.
- The [answer schema](../server/src/schema.ts#L28) has no status, approval or supplier id. One extra key makes
  the whole answer invalid.
- The hidden text in the injection sample asks for a false total and an approval. A
  [test](../server/test/db/worker.test.ts#L98) feeds in answers that **obeyed** it. With only the false total, the invoice waits for
  a person and the total check fails. With an added approval, the answer is refused as `invalid_answer`, nothing from it is stored,
  and the document is read again later.

A wrong value that fits the other values can pass every check. Then only the person can notice it. See
[ADR 3](decisions/003-model-output-is-untrusted.md).

## Protecting a decision

Two different things can change while a person looks at an invoice.

**The invoice.** Every save, decision and retry sends the `version` that the person saw. The server
[locks the row](../server/src/review.ts#L37) and answers 409 if the version is another one. If an edit and an
approval arrive together, the first wins ([test](../server/test/db/review.test.ts#L390)).

**The world around it.** A copy may arrive, a date may pass, or the catalogue may change. None of these gives the invoice a new
version. So approval runs the checks again in its own transaction, and `seen` lists the failed checks that the person was shown, with the other invoice that a duplicate check points to. If another
check fails, or a duplicate check now points to another invoice, approval is [refused](../server/src/review.ts#L151) and nothing is
written ([test](../server/test/db/review.test.ts#L266)). Two changes are not noticed: a second line that fails an already seen
check, and one more open copy while the first one is still open.

The decision event keeps the checks as they were, so later catalogue changes do not rewrite the past
([test](../server/test/db/review.test.ts#L305)).

## Data model

The main columns of [001_init.sql](../server/db/001_init.sql):

```mermaid
erDiagram
  suppliers ||--o{ items : sells
  suppliers |o--o{ invoices : "matched or chosen"
  invoices ||--o{ audit_events : has
  suppliers {
    int id PK
    text name UK
    text tax_id UK
    text_array aliases
  }
  items {
    int id PK
    int supplier_id FK
    text sku
    text description
  }
  invoices {
    uuid id PK
    bytea file_bytes
    text file_sha256
    text status
    int attempts
    timestamptz available_at
    uuid claim_id
    text last_error
    jsonb extraction
    jsonb extraction_meta
    jsonb fields
    int supplier_id FK
    text invoice_number_key "generated"
    int version
    text decided_by
    timestamptz decided_at
    text decision_reason
  }
  audit_events {
    bigint id PK
    uuid invoice_id FK
    timestamptz at
    text actor_type "system, model or person"
    text actor
    text type
    jsonb detail
  }
```

- Two partial unique indexes stop a second approval of the same invoice, and a second copy of the same file unless the first one was
  rejected. See
  [ADR 2](decisions/002-duplicates-blocked-by-the-database.md).
- Amounts are strings inside `extraction` and `fields`. See [ADR 4](decisions/004-money-as-integers.md).
- A [trigger](../server/db/001_init.sql#L87) refuses to change or delete history
  ([test](../server/test/db/constraints.test.ts#L127)). When a person changes something, the event and the change are saved together, or
  neither is ([test](../server/test/db/review.test.ts#L455)). The [upload](../server/src/invoices.ts#L65) and the
  [worker](../server/src/worker.ts#L101) also write both in one transaction.
- For a hand-written sample, the "extracted" event has the actor type `model` and the name `none`. Its detail says `hand-written`.

## What is not handled

- **No login.** The reviewer name is a label. The database proves that a decision has a name, not that this person typed it.
- **A database administrator** can drop the trigger or edit rows. The rules protect against application bugs.
- **A decision is final.** The app cannot reopen an approved or rejected invoice.
- **The catalogue is a seed file.** An invoice from an unknown supplier can only be rejected, or matched by hand to a known one.
- **Similar numbers are different numbers.** `AB-12` and `AB12` are not reported as duplicates.
- **Nothing can be deleted.** The app has no way to delete an invoice, its file or its history. In SQL, the trigger refuses to delete
  history, and an invoice with history cannot be deleted either. This matters for personal data: the app cannot answer a request to
  erase it.
- **Old invoices leave the list.** The [list](../server/src/invoices.ts#L120) has the newest 100 and no further pages.
- **Volume.** Each process reads one invoice at a time, and files are stored in the database.
- **Privacy.** Files are stored without encryption by the app. In live mode they are sent to the Claude API.
