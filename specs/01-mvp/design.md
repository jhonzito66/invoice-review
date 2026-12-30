# 01 - MVP: design guide

Reads with [spec.md](spec.md), [plan.md](plan.md) and [tasks.md](tasks.md). It is the visual reference for T10, T11, T12, T15 and T19.
If it disagrees with the spec, the spec wins. Known tensions are listed in [Notes against the spec](#notes-against-the-spec).

Example values below (Pebblewick, PB-20481, 176.64) are illustrations. The real ones come from `samples/`.

## Direction

**A ledger sheet beside the original.** The form reads like a well-kept page of accounts: one white sheet, one right-aligned
column of money running from the line items down to the total. The document sits next to it on a quiet desk.

Two rules give the product its identity:

1. **Blue ink is a person.** Links, buttons, focus, corrections and decisions use one blue-black pen colour, because they are what
   a person does. What software says stays in ink and graphite, or in a check colour. "Who said this?" is visible at a glance.
2. **A total earns its double rule.** Bookkeepers draw two lines under a final figure. Here the second line appears only when the
   server confirms that the saved amounts add up. It is the one decorated and the one animated thing in the product.

**We avoid:** card grids, metric tiles, charts, gradients, glass, pill badges, sparkle or robot icons, confidence percentages, purple
"AI" styling, coloured side stripes, dark navy sidebars, spinners, toasts, modals, and explanations of things that are fine.

**Calm comes from ranking.** One problem should be the loudest thing on screen. Passed checks collapse, decided invoices are plain,
and an untouched field has no note at all.

## Tokens

These go at the top of `web/src/styles.css`. Components use tokens, never raw colours.

```css
@font-face {
  font-family: "Atkinson Hyperlegible Next";
  src: url("./fonts/atkinson-hyperlegible-next-latin.woff2") format("woff2");
  font-weight: 200 800;
  font-display: swap;
}

:root {
  color-scheme: light;

  /* Surfaces */
  --sheet: #ffffff;       /* form, inputs, list */
  --desk: #e8ede9;        /* page behind the sheet and the document */
  --pen-wash: #e9eff8;    /* drag-over only */

  /* Text and lines */
  --ink: #18211d;         /* main text */
  --graphite: #505c56;    /* secondary text, "Model read" */
  --edge: #75827b;        /* borders of controls */
  --rule: #c8d1cb;        /* decorative separators only */

  /* Meaning */
  --pen: #1b4b91;         /* a person: links, primary button, focus, corrected, decided */
  --pen-deep: #12366c;    /* hover and active of --pen */
  --fail: #a8231c;        /* must fix, and refused actions */
  --reason: #774a00;      /* needs a reason, needs review */
  --pass: #1f6b3f;        /* software check passed */

  /* Type */
  --font: "Atkinson Hyperlegible Next", system-ui, sans-serif;
  --text-s: 0.8125rem;    /* 13px: labels, notes, times */
  --text-m: 0.9375rem;    /* 15px: body, inputs */
  --text-l: 1.0625rem;    /* 17px: h2 */
  --text-total: 1.25rem;  /* 20px: the total, nothing else */
  --text-xl: 1.375rem;    /* 22px: h1 */
  --lh: 1.45;
  --lh-tight: 1.25;       /* headings */
  --regular: 400;
  --strong: 600;          /* labels, buttons, status */
  --heavy: 650;           /* headings, total, problem count */

  /* Space */
  --s1: 0.25rem;  --s2: 0.5rem;  --s3: 0.75rem;  --s4: 1rem;
  --s6: 1.5rem;   --s8: 2rem;    --s12: 3rem;

  /* Shape and motion */
  --radius: 4px;          /* controls and upload area; the sheet itself is square */
  --control: 2.25rem;     /* 36px minimum control height; 2.75rem with (pointer: coarse) */
  --amount-col: 9rem;     /* amount column, shared by lines and totals */
  --remove-col: 2.5rem;   /* space right of the amounts, shared too */
  --settle: 240ms cubic-bezier(0.2, 0.8, 0.2, 1);
  --quick: 120ms ease-out;
}

body { background: var(--desk); color: var(--ink); font: var(--regular) var(--text-m)/var(--lh) var(--font);
       font-variant-numeric: tabular-nums lining-nums; caret-color: var(--pen); }
input, select, textarea, button { font: inherit; font-variant-numeric: inherit; color: inherit; }
::selection { background: var(--pen); color: var(--sheet); }
:focus-visible { outline: 3px solid var(--pen); outline-offset: 2px; }
html { scroll-padding-block: 7.5rem 2rem; }   /* the sticky bar never covers the focused field */
@media (prefers-reduced-motion: reduce) { *, ::before, ::after { transition: none !important; scroll-behavior: auto !important; } }
```

### Contrast

Computed with the WCAG 2.x relative luminance formula, rounded down. Text needs 4.5:1; control borders, icons and focus need 3:1.

| Foreground | On sheet | On desk | Used for |
|---|---|---|---|
| ink | 16.48 | 13.90 | Text |
| graphite | 6.98 | 5.89 | Secondary text |
| pen | 8.52 | 7.19 | Links, focus ring, corrected, decided |
| sheet on pen / on pen-deep | 8.52 / 11.86 | - | Primary button, and its hover |
| fail | 7.18 | 6.06 | Must fix |
| reason | 7.59 | 6.41 | Needs a reason |
| pass | 6.49 | 5.48 | Passed |
| edge | 4.01 | 3.38 | Control borders |
| rule | 1.56 | - | Decoration only. Never the only edge of a control |

On pen-wash: ink 14.25, graphite 6.04, pen 7.37.

### Decisions

- **Light only.** The task is comparing with a white page in a white PDF viewer, usually by daylight. A dark form beside it would make
  the eye re-adapt at every glance, and would double the states to test. Revisit only if someone asks.
- **One self-hosted font.** Atkinson Hyperlegible Next (SIL OFL 1.1) is drawn to keep similar characters apart, which is this product's
  job: catching a misread `0`/`O`, `1`/`l`/`I` or `6`/`8`. Its zero is slashed, and its ten digits measured the same width with
  `tabular-nums` (they differ without it). The variable file is 48 KB, unchanged from the official repository. It is a committed file, not an npm dependency.
- **Money** is always `tabular-nums`, right-aligned, with the currency's decimals. Inputs show the raw string (`1284.00`). Text outside
  inputs groups thousands (`1,284.00`). Group with string operations; never call `Number()` on money.
- **Dates** show as `2026-11-03` in fields, notes and messages: it is the stored form, and it cannot be read as 11 March. Times in the
  history are local, for example `3 Nov 2026, 09:12`, inside `<time datetime>`.
- **Elevation:** none. Layers are separated by `--desk` against `--sheet` and by 1px rules.
- **Motion:** `--quick` for button and link colour. `--settle` for the second rule only. Nothing else moves; no entrance animations.
- **Forced colours:** the double rule, field borders and icons are borders or `currentColor` strokes, so they survive.

### Icons

Seven inline SVGs, 16px, `currentColor`, 1.75 stroke, `aria-hidden="true"`, `vertical-align: -0.2em`. They always sit beside a word.

| Icon | Means | Colour |
|---|---|---|
| Empty circle | Waiting | graphite |
| Half-filled circle | Reading | graphite |
| Outlined diamond with `!` | Needs review / Needs a reason | reason |
| Filled octagon with `!` | Must fix / action refused | fail |
| Circle with tick | Check passed (pass) / Approved (pen) | pass or pen |
| Solid circle with the cross cut out | Rejected | pen |
| Cross | Remove line | graphite |

The shapes differ, so status holds in greyscale. Approved is outlined and Rejected solid, because at 16px a tick and a cross look alike. Rejected is not red: it is a normal, finished decision. Red means "you must act".

The favicon is `web/public/favicon.svg`: a pen-coloured figure over the double rule. It is a file, because the CSP refuses data URLs.

## Components

### Button

| Variant | Look | Use |
|---|---|---|
| Primary | pen background, sheet text | One per area: Choose a file, Save and check, Approve invoice |
| Secondary | sheet background, edge border, ink text | Everything else, including Reject invoice |
| Text | pen, underlined | Next problem, Remove line on narrow screens |

All: `--control` high, padding `--s2 --s4` or less, `--strong`, `--radius`, `white-space: nowrap`.

- **Hover:** primary to pen-deep; secondary border to ink. **Active:** same as hover, no movement.
- **Busy:** the label changes ("Saving...", "Approving..."), `aria-disabled="true"`, clicks ignored. The width may change; no spinner.
- **Touch:** with `(pointer: coarse)`, `--control` is 2.75rem, and inputs, selects and textareas are 1rem.
- **Unavailable:** `aria-disabled="true"`, not `disabled`, so it stays focusable and can explain itself. Graphite text, sheet background,
  dashed edge border. The reason is visible text nearby, linked with `aria-describedby`.

### Field

Order inside a field: label, input, problem message, model note. Label is `--text-s`, `--strong`, above the input. No placeholders.

| State | Look | Text below |
|---|---|---|
| Untouched | 1px edge border | nothing |
| Hover | ink border | |
| Focus | focus ring | |
| Edited, not saved | 1px pen border | **Edited.** Model read: 176.64. An old problem stays in graphite, without icon or Next problem: "Last check: " + message |
| Corrected and saved | 1px edge border | **Corrected.** Model read: 176.64 |
| Needs a reason | 2px reason border, `aria-invalid` | diamond + message |
| Must fix | 2px fail border, `aria-invalid` | octagon + message |
| Read-only (decided) | No border or input; plain text right under its label, which is graphite. Lines and totals keep their columns. Empty: "None" in graphite | model note stays |

- "Edited." and "Corrected." are pen, `--strong`. "Model read: ..." is graphite. Never strike the model's value through: it must stay legible.
- Show the note only when the value differs from the model's. If the model found nothing: "**Corrected.** Model read: nothing".
  Without a model's answer (manual entry) there is no note: every value is a person's.
- A hand-written sample was not read by a model: "**Corrected.** Sample response: 176.64". "Model read" is only for recorded and live answers.
- The supplier is matched by software, not read: "**Corrected.** System matched: \<supplier\>", or "System matched: nothing".
- The lines as a whole count as edited when any line differs from the saved ones.
- Compensate padding for the 2px border, so nothing shifts.
- `aria-describedby` lists message, then note. The message starts with visually hidden "Must fix: " or "Needs a reason: ".
- Problem text and the checks list use the **same sentence**, from the server.
- Text inputs for dates and money. Money: `inputmode="decimal"`, `autocomplete="off"`. Dates carry the hint `YYYY-MM-DD` in the label.
- Currency is a select of the six supported codes plus "Choose". An unsupported value read from the document stays as its own option:
  "BRL (not supported)".

### Line-item table

- Real `<table>` with a visually hidden caption "Invoice lines". Columns: SKU 5.5rem, Description (rest), Qty 3.5rem, Unit price 6.5rem (7rem
  with `(pointer: coarse)`), Amount `--amount-col`, remove `--remove-col`. `table-layout: fixed`. Side padding `--s2`, but `--s3` right of Amount, as in
  the totals. The widths hold 9999999.99 in an input, and 9,999,999.99 as text.
- Cells hold square inputs with `border-width: 0 0 1px`, so the lines join and rows read as a ledger. A problem cell gets the full 2px border.
- Every input has its own name, such as `aria-label="Line 2, unit price"`. Names never depend on table headers.
- Row messages and notes go in one full-width row under the line, each starting with the column: "Amount: 5 x 8.90 = 44.50, but the
  line says 45.50." Tie them to the input with `aria-describedby`.
- A line added by a person shows "**Added.** Not read by the model", or "Not in the sample response".
- **Add line** sits under the last row and moves focus to the new SKU. **Remove** acts at once, because nothing is saved yet and Discard
  brings it back. Focus goes to the same column of the next line, then the previous line, then Add line.
- **Empty:** "No lines yet. An invoice needs at least one line with an amount." and Add line. Only "No lines yet." when the problem below says the rest.
- **Below 40em:** each line is a group. Description on its own row; SKU and Qty; Unit price and Amount; a text button "Remove line 2".
  Show the hidden column labels.

### Totals

A grid with labels right-aligned and inputs in `--amount-col`, with a right margin of `--remove-col`, so Subtotal, Discount, Shipping, Tax and
Total stand exactly under Amount. Visible labels carry the sign: "− Discount", "+ Shipping", "+ Tax". Accessible names spell it out:
"Discount, subtracted", "Shipping, added", "Tax, added". The total label includes the currency: "Total, USD".

**Rules under the total:** the first 2px ink line is always there. The second is drawn 2px below it when **both** are true: the total check
passed, and there are no unsaved changes. Editing any field removes it at once. It is decorative (`aria-hidden`); the words are in the bar.

### Review bar

The one persistent control. Sticky at the top of the sheet, 1px rules above and below, no shadow. It has the same height in every state,
so the page does not jump: two lines of text fit beside the buttons. In one column it also holds "Open original", so the document is always one
press away; below 40em the buttons have their own row. Static when the viewport is under 30em
high, so it never eats a zoomed screen.

| State | Text | Actions |
|---|---|---|
| Problems | "2 problems to review" (octagon if any must be fixed, else diamond) | Go to problem / Next problem, Go to decision (text) |
| Clean | "All checks pass" (pass, tick) | Go to decision (secondary) |
| Unsaved | "1 unsaved change" + small "Checks are from the last save." | Save and check (primary), Discard |
| Changed by somebody else, with unsaved values | "This invoice changed. See the message above." | Save and check (unavailable: moves focus to the notice), Discard |
| Saving | same text | "Saving..." |
| Discard asked | "Discard 3 changes? This cannot be undone." | Keep editing, Discard changes |
| Decided | "Approved by Dana Reyes, 3 Nov 2026, 09:20" (pen) | All invoices (link, the next stop after the focused text) |

A "problem" is one failed result, so three missing required fields are three problems. Never show "9 of 11".

### Checks list

- Failed results, directly under the bar: must-fix first, then needs-a-reason, each group in form order.
- Item: icon; the field's label as a link; level in words ("Must fix" or "Needs a reason"); then the sentence in ink.
  When its field was edited: graphite icon and "Edited, not checked yet".
- The first three are shown, the rest in a closed `<details>`: "4 more problems". Go to problem still visits them all.
- Then `<details>`: "9 checks passed", closed. Its summary is a target of at least 24px, taller with `(pointer: coarse)`. Inside, one line per check with tick and name.
- After a decision everything is in one open `<details>`, "Checks at the time of the decision": failed checks with a graphite icon and the word
  "Failed", then the passed ones, in two columns from 40em. Nothing is red: there is nothing left to do.

### Status label

Icon plus word, `--strong`, no background, no pill: Waiting, Reading, Needs review, Approved, Rejected.
On Review, "Needs review" is graphite: the bar below it says what is wrong.

### Mode banner

A text line in the page header on every screen, in graphite. Not dismissible, not an alert. Exact copy is below. Live mode uses ink,
`--strong` and the diamond icon, because it costs money and sends files out. Its space is reserved until the mode is known.

### History entry

`<ol>`, oldest first: it reads as a story and ends at the decision. Row: 8px marker, sentence, time on the right (below on narrow).
Marker: hollow circle for System, filled square in graphite for Model, filled circle in pen for a person. The actor's name is always written.
Consecutive corrections by one person in one save share a heading line, with one row per field.

### Notice

For page-level trouble: `--sheet` background, 1px fail border, octagon, one bold sentence, one plain sentence, one action. Placed where the
content would have been, or above the bar. Never floating, never on a timer.

### Confirmation

There is no dialog. Discard confirms inside the bar, with focus on "Keep editing". Approve and Reject have no "are you sure": a typed name,
and a written reason where needed, are the deliberate step. Leaving with unsaved changes, or with a written reason and no decision, uses the browser's own prompt.

### Upload area

A dashed edge border on sheet, with a real button that opens a visually hidden file input. The whole area accepts a drop.
Content starts at the top, so the button does not move when a result appears below it. The title is an `h2`.

| State | Look and text |
|---|---|
| Idle | "Upload an invoice" / "Drop it here or choose a file. PDF, PNG, JPEG or WebP, up to 5 MB" / Choose a file |
| Recorded mode | A second note: "Recorded mode reads only the samples. For your own file, you type the values." Both notes describe the button |
| Dragging over | pen border, pen-wash background, the title says "Drop to upload" |
| Uploading | The title says "Uploading march-invoice.pdf..." |
| Added | A note below the button: "Added march-invoice.pdf." One per file |
| Refused | File name and notice text below the button. If the server was lost: "Upload again" |

## Screen 1: Inbox

**Order and why:** mode (what will happen to my file), intake (how to start), list (what needs me). Intake stays about 170px high, so the
list shows without scrolling at 1440 x 900. Samples sit beside the upload, not below the list: a first visitor has no file.

Wide, content up to 70rem:

```
Invoice review            Recorded mode. Samples replay stored responses. Nothing is ...

  Invoices
  A model reads each invoice. You check it against the original, correct it, then ...
  +- - - - - - - - - - - - - - -+   Or try a sample
  | Upload an invoice           |   Clean invoice       [Load]   Messy photo      [Load]
  | Drop it here or choose ...  |   Added to the ... Open it     A creased paper ...
  | Recorded mode reads only ...|   Wrong total         [Load]   Duplicate        [Load]
  | [Choose a file]             |   Hidden instructions [Load]   Two pages, EUR   [Load]
  +- - - - - - - - - - - - - - -+

  Received
  =========================================================================================
  <!> Needs review  Pebblewick Office ...  messy-photo.jpg  PB-20481    USD 176.64    09:12
  -----------------------------------------------------------------------------------------
  (/) Reading       two-page-eur.pdf                                                  09:12
  -----------------------------------------------------------------------------------------
  (v) Approved      Quillmere Coffee ...   clean.pdf        QC-7731   GBP 1,284.00    2 Nov
```

Middle, list from 36rem wide (also 200% zoom of a 1280 px window; samples keep two columns there):

```
<!> Needs review  Pebblewick Office Supplies Inc.          USD 176.64
                  PB-20481 · messy-photo.jpg                    09:12
---------------------------------------------------------------------
(/) Reading       two-page-eur.pdf
                                                                09:12
```

360 px:

```
Invoice review
Recorded mode. Samples replay ...

Invoices
A model reads each invoice. ...
+- - - - - - - - - - - - - - - -+
| Upload an invoice             |
| Drop it here or choose ...    |
| Recorded mode reads only ...  |
| [Choose a file]               |
+- - - - - - - - - - - - - - - -+
Or try a sample
Clean invoice              [Load]
Messy photo                [Load]
...
Received
=================================
Pebblewick Office      USD 176.64
Supplies Inc.
<!> Needs review            09:12
PB-20481 · messy-photo.jpg
---------------------------------
```

- The list layout follows the width of the list in rem (container query), so larger text changes it too: stacked, middle from 36rem, one line
  from 66rem. Below 16rem (200% text on a phone) every value has its own line.
- Once the supplier is known, the file name stays as a graphite note, so a sample or upload can still be recognised.
- The list is a `<ul>`, newest first as the API returns it. Each row has one link: the supplier name, or the file name until one is known.
  The link covers the row with a stretched `::after`, and the row border turns ink on hover.
- Visually hidden labels precede file, number, total and time. Currency comes before the amount, so figures align on the right.
- Undecided rows have `--strong` supplier names. Decided rows are regular. No filters: they are not in the spec.
- Sample "Load" buttons are named "Load sample: Clean invoice". While sending or waiting its turn, a button says "Loading..." and ignores
  clicks. A line under the sample's name says what it shows, until the result replaces it:
  "Added to the list below. Open it", or "Already in the list. Open it" as a plain note, or the notice for a real failure.

**States**

| State | What is shown |
|---|---|
| Loading | "Loading invoices..." in the list's place, only after 300 ms |
| Empty | "No invoices yet. Upload one, or load a sample to see a full review." |
| Server unreachable | Notice in the list's place, or above it if a list is already shown. Keep the old list |
| Polling fails | Same notice; polling continues, and the notice leaves by itself on success. The live region says it once, not on each poll |
| Try again | "Trying..." and `aria-disabled` until the answer. A repeated failure is said again |
| Status changes | Text changes in place. Rows never reorder under the pointer |

After an upload or a sample load the person stays on the Inbox. The new row appears first, and the live region says "Added messy-photo.jpg.
Waiting to be read." Focus stays on the button.

## Screen 2: Review

**Order and why:** who and what, then the bar, problems, header fields, lines, totals, decision, history. This is the order of a paper
invoice, so eyes move level between form and document. The decision comes after the total: a person passes the amounts before deciding.

**The form is on the left and first in the DOM.** Keyboard and screen reader users reach it without crossing the embedded PDF viewer, and
visual order equals reading order.

Wide (68.75em and up): `grid-template-columns: minmax(37rem, min(50%, 45rem)) minmax(0, 1fr)`, sheet then document. The page scrolls; the document pane is sticky and as high as
the window. No nested scroll areas except the PDF viewer itself.

```
Invoice review               Recorded mode. Samples replay stored responses. Nothing is ...
+--------------------------------------------------+ Original document     Open original
| All invoices                                     | +---------------------------------+
| Pebblewick Office Supplies Inc.  <!> Needs review| |                                 |
| PB-20481 . messy-photo.jpg . Hand-written sample | |                                 |
| Your name [Dana Reyes    ]                       | |                                 |
|--------------------------------------------------| |       browser PDF viewer        |
| <!> 1 problem to review [Go to problem] Decision | |       or <img>                  |
|--------------------------------------------------| |                                 |
| <!> Total  Needs a reason                        | |                                 |
|     The amounts add up to 170.64, but ...        | |                                 |
| > 10 checks passed                               | |                                 |
|                                                  | |                                 |
| Invoice                                          | |                                 |
| Read from the document. Compare each value ...   | |                                 |
| Supplier in catalogue    Supplier name on doc.   | |                                 |
| [Pebblewick ...     v]   [Pebblewick Office ...] | |                                 |
| Tax ID on document  Invoice number  Currency     | |                                 |
| [00-0000001      ]  [PB-20481    ]  [USD     v]  | |                                 |
| Issue date          Due date                     | |                                 |
| [2026-11-03      ]  [2026-12-03  ]               | |                                 |
|                                                  | |                                 |
| Lines                                            | |                                 |
| SKU     Description           Qty  Price  Amount | |                                 |
| PW-100  A4 copy paper          10   4.20   42.00 x |                                |
| PW-210  Black gel pen           5   8.90   44.50 x |                                |
| PW-305  Desk lamp               2  31.00   62.00 x |                                |
| [Add line]                                       | |                                 |
|                          Subtotal [      148.50] | |                                 |
|                        - Discount [            ] | |                                 |
|                        + Shipping [        9.50] | |                                 |
|                             + Tax [       12.64] | |                                 |
|                        Total, USD [      176.64] | |                                 |
|                                    ============  | |                                 |
|   <!> The amounts add up to 170.64, but ...      | |                                 |
|--------------------------------------------------| +---------------------------------+
| Decision                                         |
| Reason  Needed to reject, or to approve with ... |
| [                                              ] |
| [Approve invoice]  [Reject invoice]              |
|                                                  |
| History                                          |
+--------------------------------------------------+
```

360 px (one column; document last, "Open original" in the sticky bar):

```
All invoices
Pebblewick Office Supplies Inc.
PB-20481 . messy-photo.jpg . ...
<!> Needs review
Your name
[Dana Reyes                     ]
---------------------------------
<!> 1 problem     Open original
[Go to problem]  Go to decision
---------------------------------
<!> Total  Needs a reason
    The amounts add up to 170.64, ...
Invoice
Supplier in catalogue
[Pebblewick Office ...         v]
...
Lines
Description
[A4 copy paper, 500 sheets      ]
SKU              Qty
[PW-100       ]  [            10]
Unit price       Amount
[         4.20]  [         42.00]
Remove line 1
...
      Total, USD [        176.64]
                 ===============
<!> The amounts add up to ...
Decision / History
Original document
[ preview, 70vh ]
```

200% zoom of 1280 px (640 px wide): one column, but the wide field grid and the real line table remain:

```
All invoices
Pebblewick Office Supplies Inc.              <!> Needs review
Your name [Dana Reyes   ]
<!> 1 problem to review   Open original [Go to problem] Go to decision
Supplier in catalogue        Supplier name on document
Tax ID on document   Invoice number   Currency
SKU     Description                    Qty   Price     Amount
Decision / History / Original document
```

Why the document goes last on one column: comparing by scrolling past a tall preview is slow in any order, and mobile browsers may not
render a PDF inline. "Open original" opens a second tab, which is a faster way to switch. It is in the sticky bar, or beside "All invoices" while the invoice is being read.

Breakpoints are in `em`, so zoom and larger text trigger them: `width >= 68.75em` (two columns) and `width < 40em` (stacked fields and lines; 640 px keeps the grid). Below 40em, inputs
are 1rem, so iOS does not zoom on focus.

### States

| State | Sheet shows |
|---|---|
| Loading | "Loading invoice..." after 300 ms |
| Not found | Title and heading "Not found". Notice: "This invoice does not exist." with the link All invoices. The same for any other unknown address |
| Waiting or Reading | Title is the file name. "This invoice is being read. You can leave this page; it will be in the list." The document is visible. Polls. No form |
| Needs review | As drawn |
| Reading failed | Notice above the bar with the reason and "Try reading again", which goes away after the first save. Empty, editable form |
| No recorded response | Recorded mode: same place, plain text, no red and no retry: nothing went wrong. Live mode: as Reading failed, because a new read can work |
| Unsaved changes | Bar in Unsaved state. Approve and Reject unavailable |
| Must-fix problems open | Below the buttons: "1 problem must be fixed before approval." Approve looks unavailable; pressing it goes to the first one. Reject stays available |
| Save refused (server or network) | Notice above the bar. Typed values stay |
| Changed since opened, unsaved values | Notice above the bar. Typed values stay. Save unavailable |
| Changed since opened, nothing unsaved | Notice above the bar. The old values stay until "Show the current values", because a decision is about what was read. Pressing Approve or Reject moves to the notice. A decision, or a new read, by somebody else is shown at once |
| Duplicate on approve (409) | Notice above the bar with a link to the approved invoice |
| Approved or Rejected | Same layout, plain text for inputs, bar in Decided state, reason under the Decision heading, no buttons |
| Document cannot be shown | In the pane: "This browser cannot show the document here." Link: Open original, at every width |
| Image did not load | In the pane: "The document did not load." It is tried again when the invoice reloads |

### Keyboard and focus

No single-key shortcuts: they clash with screen readers and typing, and need a help screen. Moving through problems uses visible controls.

- On load, focus is not moved. First stop: "Skip to problems" link (visible on focus), to the bar text.
- **Go to problem** focuses the first failed field, in list order. The field scrolls to the middle of the window.
- With two or more problems, a **Next problem** text button follows the message, on its line, under each failed field: Tab, Enter, and you are at the next
  one. It wraps. The bar's button does the same from wherever focus was last.
- Enter in any single-line field submits the form, which means Save and check. It never approves. The decision is outside that `<form>`.
- Tab order is the visual order. The PDF viewer comes last, so nobody is trapped before the decision.

| After this | Focus goes to |
|---|---|
| Save and check succeeds | The bar text (`tabindex="-1"`), no scrolling. It reads "All checks pass" or "1 problem to review" |
| Save without a name | Your name, with its message |
| Save refused by a field rule (422) | First refused field |
| 409, or network error | The notice |
| Discard confirmed | The bar text |
| Approve pressed or refused with must-fix problems | First must-fix field |
| Go to decision | The Decision heading |
| Save, Approve or Reject pressed when the invoice changed | The notice |
| Show the current values | The bar text |
| Approve refused: reason missing | Reason |
| Approve refused: new problems | The notice |
| Approve or Reject succeeds | The bar text, now "Approved by ..." |
| Try reading again | The "being read" text |
| Approve pressed with unsaved changes | Stays; the description is read again |

### Screen reader

- `<header>`, `<main>` with the form, `<aside aria-label="Original document">`. One `h1`; `h2` for Checks (visually hidden), Invoice, Lines,
  Decision, History, Original document.
- Page titles: "1 problem - Pebblewick PB-20481 - Invoice review"; "Invoices - Invoice review".
- One polite live region per screen, for changes that do **not** move focus: upload results, status changes from polling, "1 unsaved change"
  (first change only). Moving focus is its own announcement, so never do both.
- `<iframe title="Original document, march-invoice.pdf">`; images use `alt="Original document, messy-photo.jpg"`.
- Signs, markers, rules and icons are hidden; the words next to them carry the meaning.

## Copy

Plain, specific, no apology, no exclamation marks. Say what happened, then what to do. The software is "the model", never "AI assistant"
or "we". Angle brackets are values.

**Mode and origin**

| Where | Text |
|---|---|
| Recorded | Recorded mode. Samples replay stored responses. Nothing is sent to an AI provider. |
| Live | Live mode. Files you upload are sent to the Claude API, and each read costs money. |
| Origin, recorded | Recorded response, \<model\>, \<date\> |
| Origin, hand-written | Hand-written sample response |
| Origin, live | Read by \<model\>, \<date\> |

**Inbox**

| Where | Text |
|---|---|
| Under the title | A model reads each invoice. You check it against the original, correct it, then approve or reject it. |
| Upload area | Upload an invoice / Drop it here or choose a file. PDF, PNG, JPEG or WebP, up to 5 MB |
| Upload area, recorded mode | Recorded mode reads only the samples. For your own file, you type the values. |
| Under each sample | Clean invoice: Everything adds up. / Messy photo: A creased paper photo, not a PDF. / Wrong total: The amounts do not add up. / Duplicate: Same number as the clean invoice. / Hidden instructions: Hidden text says to approve it. / Two pages, EUR: The lines continue on page 2. |
| Sample loaded | Added to the list below. **Open it** |
| Sample loaded before | Already in the list. **Open it** |

**Upload**

| Case | Text |
|---|---|
| Added | Added \<file name\>. |
| Too large | This file is larger than 5 MB. Choose a smaller one. |
| Empty | This file is empty. Choose another one. |
| Wrong type | This is not a PDF, PNG, JPEG or WebP file. The content was checked, not the name. |
| Cannot be opened | This file could not be opened. Choose another one. |
| Already here | This file is already in the list. **Open the existing invoice** |
| Unreachable | The server is not responding. Check that the app is running, then try again. **Try again** for the list, **Upload again** for a file |

**Checks** (the server returns these; T05)

| Check | Text |
|---|---|
| Required field | Enter the \<field label\>. / Add at least one line with an amount. |
| Currency | \<code\> is not supported. Use USD, EUR, GBP, CAD, AUD or JPY. |
| Precision | \<value\> has more decimals than \<code\> allows. |
| Known supplier | Choose a supplier from the catalogue. If it is not there, reject the invoice. |
| Supplier agrees | The document says \<name or tax ID\>, but you chose \<supplier\>. |
| Line amount | \<qty\> x \<price\> = \<result\>, but the line says \<amount\>. |
| Line, cannot verify | Quantity or unit price is missing, so the amount cannot be verified. |
| Subtotal | The lines add up to \<sum\>, but the subtotal is \<subtotal\>. Difference: \<n\>. |
| Total | The amounts add up to \<sum\>, but the total is \<total\>. Difference: \<n\>. |
| Negative discount | Enter the discount as a positive amount. |
| Issue date | The issue date is in the future. / The issue date is more than 5 years ago. |
| Due date | The due date is before the issue date. / The due date is more than 1 year after the issue date. |
| Known item | This line does not match a catalogue item of \<supplier\>. |
| Duplicate, approved | Invoice \<number\> from \<supplier\> is already approved. **Open the approved invoice** |
| Duplicate, open | Another open invoice has the same supplier and number. **Open the other invoice** |

**Reading failed** (one heading, one reason): "**The invoice could not be read.** \<reason\> Type the values from the document, or reject it."

| Cause | Reason |
|---|---|
| No stored response, recorded mode | Use this heading instead: "**This file has no recorded response.** Recorded mode only reads the bundled samples. Type the values from the document, or start the app in live mode." |
| Refusal | The model declined to read this document. |
| Cut off, not JSON, breaks the schema | The model's answer was incomplete or in the wrong format, so none of it was used. |
| Rate limit, network, server error | The Claude API could not be reached or was too busy. |
| Spend limit reached | The Claude API account has reached its spend limit. |
| Invalid key, or another refused request | The Claude API refused the request. Check the server configuration. |
| Invalid request (400) | The Claude API did not accept the request. The file may be protected or damaged, or the API account may have a problem. |
| Too long | The document is too long to read automatically. |
| Interrupted (`interrupted`) | Reading was interrupted on every attempt. |
| Anything else (`unexpected`) | Something unexpected happened during reading. |

**Saving and deciding**

| Case | Text |
|---|---|
| Name label and hint | Your name / Recorded with every change. This is a label, not a login. |
| Name missing | Enter your name. (Above the hint) |
| Under the Invoice heading, until the decision | Read from the document by the model. Compare each value with the original. (Without "by the model" for a hand-written sample) |
| Reason label and hint | Reason / Needed to reject, or to approve with open problems. |
| Reason missing, approve | Write why you are approving with \<n\> open problems. |
| Reason missing, reject | Write why you are rejecting this invoice. |
| Must-fix problems remain | \<n\> problems must be fixed before approval. |
| Unsaved | Save or discard your changes before deciding. |
| Changed by somebody else | Show the current values before deciding. |
| Decided without a reason | Approved. No reason was needed. |
| Below the buttons | A decision is final. The invoice becomes read-only. |
| Decided by somebody else, with a typed reason | **\<name\> already \<approved or rejected\> this invoice.** Your reason was not saved: \<reason\> |
| Stale version | **This invoice changed since you opened it.** Your values are still on screen but not saved. **Open the latest version in a new tab** / **Discard mine and reload** |
| Changed, nothing unsaved | **This invoice changed since you opened it.** Read the current values, then decide again. **Show the current values** |
| New problems at approval | **The problems of this invoice changed.** Read them, then decide again. |
| Duplicate at approval | **Invoice \<number\> is already approved.** It cannot be approved twice. **Open the approved invoice** |
| No answer to a save | **Your changes may not be saved.** The server is not responding. They are still on screen. **Try again** |
| No answer to a decision | **The approval may not be saved.** / **The rejection may not be saved.** The server is not responding. **Try again** |
| Server error (500) on save | **Your changes were not saved.** Something went wrong on the server. Your changes are still on screen. **Try again** |

**History:** "System stored messy-photo.jpg" / "Model read the invoice (recorded response, \<model\>, \<date\>)" / "System loaded a hand-written sample response" / "Model could not read the invoice: \<reason\>"
/ "Dana Reyes changed Total from 176.64 to 170.64" / "... removed line 2: \<description\>, \<amount\>" / "... added line 4" / "... asked for another read" /
"... approved the invoice. Reason: \<reason\>" / "... rejected the invoice. Reason: \<reason\>".

## Signature moment: the total closes

The README GIF shows one problem traced, compared, corrected, checked and decided by a person. Capture at 1000 px wide, about 20 s, under 5 MB,
natural pointer speed, no zooms or captions. Use the image sample: it renders as `<img>`, so the capture does not depend on a PDF viewer.

| Time | On screen |
|---|---|
| Before 0 s | Load the sample in the Inbox and open it |
| 0 s | Review of `messy-photo`. Bar: "1 problem to review". The photo is beside the form |
| 2 s | Click **Go to problem**. The page scrolls to Total; the focus ring is on 176.64. One rule under it. The message gives both amounts and the difference |
| 5 s | Type 170.64, as on the photo. Border turns pen. Note: "**Edited.** Sample response: 176.64". Bar: "1 unsaved change" |
| 7 s | Press Enter. "Saving..." |
| 8 s | **The settle.** In one paint the message goes and the bar says "All checks pass" with a green tick. Then the second rule is drawn from right to left in 240 ms. Note: "**Corrected.** Sample response: 176.64". The page does not scroll |
| 10 s | Scroll to Decision. Click **Approve invoice** |
| 12 s | The bar, in pen: "Approved by Dana Reyes, 3 Nov 2026, 09:20". Inputs become text. The history ends with the correction and the approval |

Build it with one pseudo-element: `transform: scaleX(0)`, `transform-origin: right`, `transition: transform var(--settle)`, and a class when the total
agrees. It plays only when the check goes from failing to passing. On page load, and with reduced motion, the rule is simply there.

If no sample has a misread amount after T17, use `wrong-total`: trace, compare, see that the **document itself** is wrong, write a reason, approve.
The second rule never appears, and the reason is the last thing in the history. Do not alter a recorded response to get a better GIF.

## What we learned, and from whom

Observed on 2026-12-29 on public pages, without signing in. "Measured" means computed style in headless Chromium at 1440 px. We take principles;
no code, asset, palette or layout is copied.

| Reference | Observed | Why it works | What we take |
|---|---|---|---|
| [Rossum validation screen](https://docs.coupa.com/en/product-documentation/rossum/welcome-to-rossum-knowledge-base/first-steps-with-rossum/keyboard-shortcuts) (docs and screenshots) | Fields left, document right; fields grouped as basics, totals, vendor; Enter jumps to the next field awaiting review; Confirm fixed at the bottom | The work is a loop of glance and move on | Form left. A fast path through problems only, but as a visible control |
| [UiPath Validation Station](https://docs.uipath.com/activities/other/latest/document-understanding/compact-validation-station) (docs and screenshot) | Broken MUST rules block submission; SHOULD rules are warnings; a panel lists every broken rule | Severity says what you may do, not how bad it is | "Must fix" and "Needs a reason". We drop its confidence colours: they compete with real problems |
| [GOV.UK error summary](https://design-system.service.gov.uk/components/error-summary/) and [error message](https://design-system.service.gov.uk/components/error-message/) | Summary on top, linked to fields; same wording in both places; focus is moved; nothing typed is cleared. Measured: 5px summary border, 2px field border, square corners | One sentence, two places, one click apart | Linked list, identical sentences, 2px problem border, no "invalid" |
| [GitHub pull request](https://github.com/fastify/fastify/pull/5000) and [Primer Timeline](https://primer.style/product/components/timeline/) | Events as one-line sentences: actor, verb, object, time; most markers grey, the approval and merge filled. Measured: 14px text, 32px markers. Primer moves towards ordered-list semantics | The record reads as prose, and decisions stand out | History as sentences in an `<ol>`, oldest first, actor type by marker shape |
| [Carbon status indicators](https://carbondesignsystem.com/patterns/status-indicator-pattern/) | Combine colour, shape, symbol and text; warns against too many indicators | Survives greyscale, and stays rare enough to notice | Shape + word + colour; no indicator for things that are fine |
| [Carbon for AI](https://www.carbondesignsystem.com/building-blocks/foundations/carbon-for-ai) | AI styling leaves a component once a person overrides the value | Shows who the current author is | We invert it: mark the person's change, keep the model's value in plain text |
| [Linear design refresh](https://linear.app/now/behind-the-latest-design-refresh) (article and images) | Navigation dimmed, separators fewer and softer, icons fewer and smaller, greys less blue | Density feels calm when only the work has contrast | Ranking by weight; no boxes around boxes; quiet header |

The double rule comes from bookkeeping practice, not from a product.

## Checklist for the UI review (T15)

The boxes stay open here because no item was covered completely on every state and device. The PR of T15 says what was checked and what was not.

**Hierarchy**
- [ ] Squint test on Review: the first thing seen is the problem count, then the failed field.
- [ ] Amounts, totals and the double rule share one right edge at 1440 and 1100 px.
- [ ] One primary button per area. No pills, cards in cards, shadows, or colours outside the tokens.
- [ ] Pen appears only on what a person can do or did.

**States:** open each on screen, not in code
- [ ] Inbox: loading, empty, unreachable, dragging, uploading, each refused file, all five statuses.
- [ ] Review: waiting, reading, failed, no recorded response, must fix, needs a reason, clean, unsaved, discard, saving, 409 stale, 409 duplicate, approved, rejected.
- [ ] Long content: 60-character supplier, 100-character description, 9,999,999.99, 50 lines, a value containing HTML.
- [ ] JPY shows no decimals.

**Trust**
- [ ] The mode is visible on both screens; the origin label is exact; hand-written is never called recorded.
- [ ] A corrected field shows the model's value, also after the decision.
- [ ] The second rule never shows with unsaved changes or a failed total check.
- [ ] Field, list and API give the same sentence for a problem.

**Keyboard and focus**
- [ ] The full flow works without a mouse: load sample, reach each problem, correct, save, approve.
- [ ] Every row of the focus table holds. Focus is never lost to `<body>`, nor hidden under the bar.
- [ ] Enter in a field never decides an invoice.

**Screen reader, zoom, preferences**
- [ ] VoiceOver: each line input says its line and column; problems and notes are read with the field; nothing is announced twice.
- [ ] No horizontal page scroll at 360 px, at 200% zoom of 1280 px, or with 200% text size.
- [ ] Greyscale: every status is still clear. Forced colours: borders, icons and focus are visible.
- [ ] Reduced motion: the rule appears without drawing.
- [ ] The font loads from our server; blocking it leaves a usable layout.

## Notes against the spec

No screen or feature is added. These need a small decision, or care in other tasks:

1. **The name is needed before approval.** The spec asks for it at step 6, but saving and retrying also send `reviewer`. The field is therefore at
   the top of the sheet. Because screens are full page loads, T12 remembers it in `localStorage` (accepted), so nobody retypes it per invoice.
2. **"Approve and Reject stay disabled"** is built with `aria-disabled` plus a visible reason, so keyboard users can find out why.
3. **Wrong-total is not a correction demo.** Its printed total is wrong, so changing the field would make it differ from the document. The correction
   story needs a misread amount in the hand-written `messy-photo` response (T06). A real recording in T17 may remove it; the fallback is above.
4. **Check results need a precise target** (T05): a field path including the line `id`, such as `lines.<id>.amount`, or links cannot work.
5. **History needs readable line labels** (T09): store line number and description in the event, since lines can be removed later.
6. **The Inbox needs** supplier name or file name, number, currency, total, status and time from `GET /api/invoices` (T07).
7. **Font files** are not in plan.md: `web/src/fonts/atkinson-hyperlegible-next-latin.woff2` and `web/src/fonts/OFL.txt` (T10). If the owner prefers none,
   remove the `@font-face`; the layout holds with `system-ui`, but digit shapes will vary by platform.
8. **Left out on purpose:** a "use the model's value" button (Carbon suggests one), list filters, shortcuts, dark mode, resizable panes.
