# AI workflow

This project is built by AI agents (Claude Code) and directed by a person. This page describes the process and logs what
happened. Every log entry links to its evidence.

## Process

1. **Spec first.** An agent writes the spec, plan and tasks. The owner answers the open questions and approves before any code.
   See the answers in [spec.md](../specs/01-mvp/spec.md#open-questions).
2. **One task, one branch, one PR.** An agent implements one task from [tasks.md](../specs/01-mvp/tasks.md) with the smallest
   change that meets its "Done when". The project rules are in [CLAUDE.md](../CLAUDE.md).
3. **Separate review.** A different agent reviews the change. Its findings go on the PR as comments marked as written by an agent.
4. **UI review.** Changed screens get their own review.
5. **Verification.** Typecheck, lint and tests run locally and in CI. The PR states what was not verified.
6. **Merge.** The orchestrating agent may merge a reviewed PR with passing checks. The owner reviews each phase before the next
   one starts.

Commits written by an agent carry a `Co-Authored-By` line.

## Log

If a review found nothing, the row says so.

| Task | PR | Review findings | What changed | Not verified |
|---|---|---|---|---|
| T01 | [PR 1](https://github.com/jhonzito66/invoice-review/pull/1) | Hooks lint rule missing; `npm test` passed with no tests | Both fixed. The first fix for the second one did not work and was replaced | PostgreSQL in a test, which starts with T02 |
| T02 | [PR 2](https://github.com/jhonzito66/invoice-review/pull/2) | A non-breaking space let the same invoice be approved twice; five smaller ones | All fixed | Two approvals at the same time (T09) |
| T03 | [PR 4](https://github.com/jhonzito66/invoice-review/pull/4) | Three rules without a test; "Model read" could show another line's value | Tests added; lines now have ids | The real API accepting the schema |
| T04 | [PR 5](https://github.com/jhonzito66/invoice-review/pull/5) | No separate review. The orchestrating agent recalculated every amount with its own script | Nothing | PDF viewers, and how a real model reads the samples |
| T05 | [PR 6](https://github.com/jhonzito66/invoice-review/pull/6) | One supplier's name with another's tax ID passed every check | The check now compares with the whole supplier list | The routes that will call it |
| T06 | [PR 7](https://github.com/jhonzito66/invoice-review/pull/7) | A long invoice could time out, and possibly be billed, three times | Longer limit, and no retry when it cannot help | Any real API call |
| T07 | [PR 10](https://github.com/jhonzito66/invoice-review/pull/10) | A hostile website could read every invoice; four smaller ones | All fixed | Firefox and Safari; the attack in a browser after the fix |
| T08 | [PR 9](https://github.com/jhonzito66/invoice-review/pull/9) | A short database problem threw away a good, paid answer; four smaller ones | The answer is kept and saved again for up to 5 minutes. One went to T13, the rest are fixed | The real API; the random crash runs after the fix |
