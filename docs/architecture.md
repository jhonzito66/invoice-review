# Architecture

## The problem

Typing supplier invoices into a system is slow, and a language model can read them. But a model can misread a digit, invent a
value, or follow an instruction that somebody hid in the document. So here **the model only proposes values, software checks them,
and a person decides**. This page explains how the code keeps those three jobs apart. The product rules are in
[spec.md](../specs/01-mvp/spec.md), and the screens are described in [design.md](../specs/01-mvp/design.md).

**What has not been shown yet:** the default mode, `recorded`, calls no model. It replays the stored answers of six invented
samples, and all six were [typed by hand](../samples/clean/response.json). No live model run has been made in this project yet, so
nothing here says how well a model reads invoices.

## Components

One Node.js process and one PostgreSQL database. The process serves the web app and the API, and runs the worker.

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
- [compose.yaml](../compose.yaml) runs the two containers and publishes their ports on `127.0.0.1` only.

## The life of an invoice

```mermaid
stateDiagram-v2
  [*] --> queued: file uploaded
  queued --> processing: worker claims it
  processing --> queued: failure that may pass, attempts 1 and 2
  processing --> processing: lease ended, claimed again
  processing --> needs_review: values read, or reading given up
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
  else may pass: timeout, 429, 5xx, invalid answer
    K->>D: queued again after 30 s, then 2 min, with an error code
  else refusal, cut-off answer, too many tokens, or third failure
    K->>D: needs_review with an error code, "extraction_failed" event
  end
```

This is the live path. In recorded mode, the SHA-256 of the file finds the stored answer, and any other file goes to manual entry.

- **What is stored:** the validated values, twice. `extraction` stays as the model gave it, and `fields` is the copy that a person
  corrects. Origin, model, date and token counts are stored beside them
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
- A test feeds in an answer that **obeyed** the hidden text. The invoice still waits for a person, and the total check fails
  ([test](../server/test/db/worker.test.ts#L98)).

A wrong value that fits the other values can pass every check. Then only the person can notice it. See
[ADR 3](decisions/003-model-output-is-untrusted.md).

## Protecting a decision

Two different things can change while a person looks at an invoice.

**The invoice.** Every save, decision and retry sends the `version` that the person saw. The server
[locks the row](../server/src/review.ts#L37) and answers 409 if the version is another one. If an edit and an
approval arrive together, the first wins ([test](../server/test/db/review.test.ts#L387)).

**The world around it.** A copy may arrive, a date may pass, or the catalogue may change. None of these gives the invoice a new
version. So approval runs the checks again in its own transaction, and `seen` lists the failed checks that the person was shown. If
another check fails, approval is [refused](../server/src/review.ts#L151) and nothing is written
([test](../server/test/db/review.test.ts#L266)). `seen` holds check names, not lines: a second line
that fails an already seen check is not noticed.

The decision event keeps the checks as they were, so later catalogue changes do not rewrite the past
([test](../server/test/db/review.test.ts#L302)).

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

- Two partial unique indexes stop a second approval of the same invoice and a second open copy of the same file. See
  [ADR 2](decisions/002-duplicates-blocked-by-the-database.md).
- Amounts are strings inside `extraction` and `fields`. See [ADR 4](decisions/004-money-as-integers.md).
- A [trigger](../server/db/001_init.sql#L87) refuses to change or delete history
  ([test](../server/test/db/constraints.test.ts#L127)). An event is saved together with its change, or neither is
  ([test](../server/test/db/review.test.ts#L452)).
- For a hand-written sample, the "extracted" event has the actor type `model` and the name `none`. Its detail says `hand-written`.

## What is not handled

- **No login.** The reviewer name is a label. The database proves that a decision has a name, not that this person typed it.
- **A database administrator** can drop the trigger or edit rows. The rules protect against application bugs.
- **A decision is final.** The app cannot reopen an approved or rejected invoice.
- **The catalogue is a seed file.** An invoice from an unknown supplier can only be rejected, or matched by hand to a known one.
- **Similar numbers are different numbers.** `AB-12` and `AB12` are not reported as duplicates.
- **Volume.** Each process reads one invoice at a time, and files are stored in the database.
- **Privacy.** Files are stored without encryption by the app. In live mode they are sent to the Claude API.
