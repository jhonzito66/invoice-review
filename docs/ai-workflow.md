# AI workflow

This project is built by AI agents (Claude Code) and directed by a person. This page describes the process and logs what
happened. Every log entry links to its evidence.

## Process

1. **Spec first.** An agent writes the spec, plan and tasks. The owner answers the open questions and approves before any code.
   See the answers in [spec.md](../specs/01-mvp/spec.md#open-questions).
2. **One task, one branch, one PR.** An agent implements one task from [tasks.md](../specs/01-mvp/tasks.md) with the smallest
   change that meets its "Done when". The project rules are in [CLAUDE.md](../CLAUDE.md).
3. **Separate review.** A different agent reviews each pull request with code. The log names the exceptions. Fixes made after a
   review were not always reviewed again. The findings go on the PR as comments marked as written by an agent.
4. **UI review.** Changed screens get their own review.
5. **Verification.** Typecheck, lint and tests run locally and in CI. The PR states what was not verified.
6. **Merge.** The orchestrating agent may merge a reviewed PR with passing checks. The rule is in
   [spec.md](../specs/01-mvp/spec.md#open-questions). Only the owner makes the repository public.

Commits written by an agent carry a `Co-Authored-By` line.

## Tools and skills

The owner set up this workflow in Claude Code before the project: one command that runs the steps, and agents for the
spec, the code and the reviews. A general agent did the design. Most agents load a skill, a file of instructions for one kind of work.

| Step | Agent | Skill or format | What it adds |
|---|---|---|---|
| Spec | Spec writer | The three files of [Spec Kit](https://github.com/github/spec-kit): spec, plan, tasks | No code before the owner approves what will be built |
| Build | Implementer | [ponytail](https://github.com/DietrichGebert/ponytail) | The smallest change that solves the whole task |
| Code review | Reviewer, never the author | ponytail-review | Looks for errors, security problems, missing tests and code that nobody needs |
| Design and UI review | Designer and UI reviewer | [impeccable](https://github.com/pbakaus/impeccable) | Layout, states, wording and accessibility of the screens |
| Claude API code | Implementer and reviewer | claude-api, from Anthropic | Reference documentation, so the agent does not rely on memory |

The skills are the work of their authors, not part of this repository. Spec Kit gave the format; its command line tool was not used.

## Log

If a review found nothing, the row says so.

| Task | PR | Review findings | What changed | Not verified |
|---|---|---|---|---|
| T01 | [PR 1](https://github.com/jhonzito66/invoice-review/pull/1) | Hooks lint rule missing; `npm test` passed with no tests | Both fixed. The first fix for the second one did not work and was replaced | PostgreSQL in a test, which starts with T02 |
| T02 | [PR 2](https://github.com/jhonzito66/invoice-review/pull/2) | A non-breaking space let the same invoice be approved twice; five smaller ones | All fixed | Two approvals at the same time (T09) |
| T03 | [PR 4](https://github.com/jhonzito66/invoice-review/pull/4) | Three rules without a test; "Model read" could show another line's value | Tests added; lines now have ids | The real API accepting the schema |
| T04 | [PR 5](https://github.com/jhonzito66/invoice-review/pull/5) | No separate review. The orchestrating agent recalculated every amount with its own script | Nothing | PDF viewers, and how a real model reads the samples |
| T05 | [PR 6](https://github.com/jhonzito66/invoice-review/pull/6) | One supplier's name with another's tax ID passed every check; three more | The check now compares with the whole supplier list. The rest is fixed or tested | The routes that will call it |
| T06 | [PR 7](https://github.com/jhonzito66/invoice-review/pull/7) | A long invoice could time out, and possibly be billed, three times | Longer limit, and no retry when it cannot help | Any real API call |
| T07 | [PR 10](https://github.com/jhonzito66/invoice-review/pull/10) | A hostile website could read every invoice; four smaller ones | All fixed | Firefox and Safari; the attack in a browser after the fix |
| T08 | [PR 9](https://github.com/jhonzito66/invoice-review/pull/9) | A short database problem threw away a good, paid answer; four smaller ones | The answer is kept and saved again for up to 5 minutes. One went to T13, the rest are fixed | The real API; the random crash runs after the fix |
| T09 | [PR 11](https://github.com/jhonzito66/invoice-review/pull/11) | A reason written for one problem could approve another that appeared later; five more | Four fixed, two passed to T12 and T13 | A real read by the API |
| T10 | [PR 12](https://github.com/jhonzito66/invoice-review/pull/12) | A missing page was requested again forever; leaving during an upload dropped files without a word. The UI review asked for a sentence that says what the product does | Fixed | Safari, Firefox, a real phone, screen readers |
| T16 | [PR 13](https://github.com/jhonzito66/invoice-review/pull/13) | Two runs could merge into a score that no run reached; a failed write could destroy answers that were already paid for | Fixed | Any real API call and its cost |
| T13 | [PR 14](https://github.com/jhonzito66/invoice-review/pull/14) | The start command failed on Docker Engine older than 25; six more | Fixed; the key visible in `docker inspect` was accepted | Windows, Docker Desktop, stopping during a real paid read |
| T11, T12 | [PR 15](https://github.com/jhonzito66/invoice-review/pull/15) | After somebody else's change, a person could approve values they had never seen. A second review found two more ways | Fixed | Firefox, Safari, a real phone, screen readers |
| T18 | [PR 16](https://github.com/jhonzito66/invoice-review/pull/16) | Crash recovery assumed a second worker that Compose does not start; six more rows of wrong or missing statements | Fixed | How GitHub renders the diagrams |
| T14 | [PR 17](https://github.com/jhonzito66/invoice-review/pull/17) | A server crash during a test lost the server log; a start that never ends could leave a process behind; two runs on one PostgreSQL erase each other's data | Two fixed, the last one accepted | Firefox, Safari, a real phone, screen readers |
| T15 | [PR 18](https://github.com/jhonzito66/invoice-review/pull/18) | The screen said "Model read" for sample answers that a person had typed. A phone without a PDF viewer had no link to the document. The code review found a list that did not show an invoice that was already there | Fixed | Safari, Firefox, a real phone, screen readers; the "Model read" label with a real model answer; the last fixes had no second review |

T17, the run with the real model, has not been done. T19 is the pull request that added the README.

The design guide ([PR 3](https://github.com/jhonzito66/invoice-review/pull/3)) and the first version of this log ([PR 8](https://github.com/jhonzito66/invoice-review/pull/8)) had no separate review.

## Findings that changed the code

- **Approving what nobody read.** If somebody else changed an invoice, returning to the browser window replaced the values, and
  "Approve" then accepted them. The first review of the Review screen found it. A second review, of the fixes only, found two more ways to
  the same mistake: after a new read, and with a warning about a different copy ([PR 15](https://github.com/jhonzito66/invoice-review/pull/15)).
- **A hostile website could read every invoice.** The server runs on the person's own computer without a login. The review found the
  attack before the first screen was merged ([PR 10](https://github.com/jhonzito66/invoice-review/pull/10)).
- **A supplier's name with another supplier's tax ID passed every check** once a person picked either of them ([PR 6](https://github.com/jhonzito66/invoice-review/pull/6)).

## What the agents got wrong

- **A known gap was accepted too early.** [PR 11](https://github.com/jhonzito66/invoice-review/pull/11) listed as a "known limit" that a warning about one copy also counted for
  another copy. A later review showed that this broke the main rule of the product. [PR 15](https://github.com/jhonzito66/invoice-review/pull/15) fixed it for a warning that now
  points to a different copy. One case remains: if the first copy is still open, a second new copy gives no new warning.
- **A test command that passed with no tests.** The first fix for it did not work either ([PR 1](https://github.com/jhonzito66/invoice-review/pull/1)).
- **The architecture page described things that the code does not do**, such as recovery by a second worker that nobody starts
  ([PR 16](https://github.com/jhonzito66/invoice-review/pull/16)).

## What the owner decided

The [open questions](../specs/01-mvp/spec.md#open-questions) list the answers. The owner asked for an
excellent interface based on the study of existing ones, saw preview images, and approved the direction of the [design guide](../specs/01-mvp/design.md) ([PR 3](https://github.com/jhonzito66/invoice-review/pull/3)). The paid run with the real model and publishing the
repository wait for the owner.
