# ADR 1: The invoice row is the job

## Context

Reading an invoice can take minutes, so an upload cannot wait for it. The work must survive a crash, and two workers must not save
two results. A live read also costs money, and nothing can undo a request that was already sent.

## Decision

There is no separate queue. The job columns `status`, `attempts`, `available_at` and `claim_id` are
[on the invoice](../../server/db/001_init.sql#L30). The invoice and its job cannot disagree, because they are one row.

- A worker [claims](../../server/src/worker.ts#L89) the row that has waited longest, with `FOR UPDATE SKIP LOCKED`. Workers
  on separate connections never took the same invoice in the [test](../../server/test/db/worker.test.ts#L198).
- The claim is a lease of 5 minutes with a random `claim_id`. It is committed before the read, so
  [no lock stays open](../../server/test/db/worker.test.ts#L185).
- A result is [saved](../../server/src/worker.ts#L101) only if the `claim_id` is still the same. A worker that lost its claim
  [writes nothing](../../server/test/db/worker.test.ts#L159).
- The attempt is counted at the claim, so a crash counts too. After three crashes, the next claim gives the invoice to a person
  [without a fourth read](../../server/test/db/worker.test.ts#L146).

```mermaid
sequenceDiagram
  participant A as Worker A
  participant D as PostgreSQL
  participant B as Worker B
  A->>D: claim, attempt 1, claim_id a1
  Note over A: killed while reading
  Note over D: still processing until the lease ends<br/>and a worker is running
  B->>D: claim, attempt 2, claim_id b2
  B->>B: read again
  B->>D: save where claim_id is b2
  D-->>B: one row: result and event stored
  Note over A,D: if A was only slow, it saves where claim_id is a1
  D-->>A: no row: result discarded
```

The [crash test](../../server/test/db/worker.test.ts#L131) kills a real process with SIGKILL.
It then moves the end of the lease forward instead of waiting 5 minutes.

## Consequences

- **The same read may be paid for twice.** The result is saved once, but the call can happen again after a crash. If the database is
  away when an answer arrives, the worker [keeps trying to save it](../../server/src/worker.ts#L66) for up to 5
  minutes. After that, the answer is lost. Two things can lose it earlier:
  - During a shutdown, the [next save that fails](../../server/src/worker.ts#L73) is the last one.
  - The lease starts at the claim, not at the answer. If it ends before the save, another running worker can claim the invoice, and
    the first answer is discarded.
- **A crash needs a restart.** The invoice is read again after the lease ends and a worker is running. The Compose setup has one
  process and does not restart it, so a person must.
- **Shutdown is slow.** The server [waits up to 270 seconds](../../server/src/main.ts#L25) for a read that may already
  be paid for.
- **Throughput is low.** Each process reads one invoice at a time, and an idle worker asks the database every second. The claim query
  has no index of its own, so it looks through the whole table.
- **Files are in the row too** (`bytea`, 5 MB limit). File and invoice are stored together or not at all, but the database and its
  backups grow with every document.

**Alternatives.** A queue service would be one more thing to run, and the job and the invoice could disagree. Object storage for the
files would need its own backup, and a crash could leave a file without an invoice.

**Choose otherwise when** there are many invoices per minute, several kinds of jobs, or other services that need the events. Then use
a queue or a job library, and object storage for the files. A small first step would be more workers and an index for the claim.
