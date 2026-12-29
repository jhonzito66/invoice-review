import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import type Anthropic from '@anthropic-ai/sdk'
import { checkInvoice } from './checks.ts'
import { extractorConfig } from './config.ts'
import { type Answer, askClaude, createClient, type Failure, maxInputTokens, maxOutputTokens, model, validate } from './extractor.ts'
import { key } from './matching.ts'
import { formatMinor, sameDecimal } from './money.ts'
import { loadSamples, samplesFolder } from './samples.ts'
import { type Extraction, extractionSchema } from './schema.ts'

/** US dollars per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing */
export const price = { model: 'claude-opus-5-6', input: 4, output: 20, checked: '2026-12-29' }

/** "invented": the document has no such value. "unread": there is no usable answer for the whole document. */
const scores = ['correct', 'wrong', 'missing', 'invented', 'unread'] as const
type Score = (typeof scores)[number]
type Counts = Record<Score, number>

/** One sample and what came back for it. Without an extraction, "failure" says why. */
export type Read = {
  name: string
  expected: Extraction
  extraction: Extraction | null
  failure?: Omit<Failure, 'error'> & { error: Failure['error'] | 'not_attempted' | 'interrupted' }
  response?: Answer
}

const decimals = ['quantity', 'unitPrice', 'amount', 'subtotal', 'discount', 'shipping', 'tax', 'total']
const texts = ['supplierName', 'supplierTaxId', 'sku', 'description']
const lineFields = ['sku', 'description', 'quantity', 'unitPrice', 'amount'] as const
const isBlank = (value: string | null) => key(value) === ''

/**
 * Decimals by value; names, tax IDs, SKUs and descriptions without case, spaces and invisible characters, as the app matches
 * them; invoice number, dates and currency exactly. A value that is absent on both sides is correct.
 */
export function compare(name: string, expected: string | null, actual: string | null): Score {
  if (expected === null || isBlank(expected)) return isBlank(actual) ? 'correct' : 'invented'
  if (actual === null || isBlank(actual)) return 'missing'
  const same = decimals.includes(name) ? sameDecimal(expected, actual)
    : texts.includes(name) ? key(expected) === key(actual)
    : expected === actual
  return same ? 'correct' : 'wrong'
}

/**
 * Every value of one document. Lines are compared by position, so a skipped line also makes the ones after it wrong: the
 * score can be too low, never too high. If only one side has a line, its empty values are not counted, but an extra line with
 * nothing in it is one invented value.
 */
export function scoreValues({ expected, extraction }: Pick<Read, 'expected' | 'extraction'>) {
  const values: { name: string; field: string; score: Score; expected: string | null; actual: string | null }[] = []
  const add = (name: string, field: string, wanted: string | null, actual: string | null) =>
    values.push({ name, field, score: extraction ? compare(name, wanted, actual) : 'unread', expected: wanted, actual })

  const { lines, ...header } = expected
  for (const name of Object.keys(header) as (keyof typeof header)[]) add(name, name, header[name], extraction?.[name] ?? null)
  for (let index = 0; index < Math.max(lines.length, extraction?.lines.length ?? 0); index++) {
    const wanted = lines[index]
    const actual = extraction?.lines[index]
    for (const name of lineFields) {
      const [value, other] = [wanted?.[name] ?? null, actual?.[name] ?? null]
      if ((wanted && actual) || !extraction || !isBlank(value ?? other)) add(name, `lines.${index + 1}.${name}`, value, other)
    }
    if (actual && !wanted && lineFields.every((name) => isBlank(actual[name]))) {
      values.push({ name: 'line', field: `lines.${index + 1}`, score: 'invented', expected: null, actual: '(an empty line)' })
    }
  }
  return values
}

function count(values: { score: Score }[]): Counts {
  const counts = { correct: 0, wrong: 0, missing: 0, invented: 0, unread: 0 }
  for (const { score } of values) counts[score]++
  return counts
}

/** Names of the failed checks. The ones that need the catalogue or other invoices are left out: there is no database here. */
function failedChecks(extraction: Extraction, today: string) {
  const fields = { ...extraction, lines: extraction.lines.map((line, index) => ({ ...line, id: String(index + 1) })) }
  const failed = checkInvoice({ fields, supplierId: null, suppliers: [], items: [], others: [], today })
    .filter(({ check, passed }) => !passed && check !== 'known_supplier')
  return [...new Set(failed.map(({ check }) => check))]
}

type Source = { origin: Answer['origin']; model: string; date: string; run?: string }

/** The scores of one set of answers with the same origin, model and run. Also the content of a result file. */
export function evaluate(source: Source, reads: Read[], samples = reads.map(({ name }) => name)) {
  const scored = reads.map((read) => ({ read, values: scoreValues(read) }))
  const all = scored.flatMap(({ values }) => values)
  const documents = scored.map(({ read, values }) => {
    const today = read.response?.date ?? source.date
    return {
      name: read.name,
      counts: count(values),
      ...(read.failure && { failure: read.failure }),
      failedChecks: {
        expected: failedChecks(read.expected, today),
        actual: read.extraction && failedChecks(read.extraction, today),
      },
      differences: values.filter(({ score }) => score !== 'correct' && score !== 'unread')
        .map(({ field, score, expected, actual }) => ({ field, score, expected, actual })),
      response: read.response,
    }
  })
  return {
    ...source,
    note: source.origin === 'hand-written'
      ? 'No model read these documents. A person typed the answers, so these numbers say nothing about the accuracy of any model.'
      : 'A few invented documents show that the pipeline works. They do not estimate accuracy on real invoices.',
    rules: 'Upper and lower case and spaces are ignored in names, tax IDs, SKUs and descriptions. All rules: specs/01-mvp/plan.md',
    sampleSize: samples.length,
    documentsScored: reads.length,
    /** Stored answers of these samples have another origin, model or run. */
    documentsNotInTable: samples.filter((name) => !reads.some((read) => read.name === name)),
    documentsNotRead: reads.filter(({ extraction }) => !extraction).map(({ name }) => name),
    counts: count(all),
    fields: Object.fromEntries([...Map.groupBy(all, ({ name }) => name)].map(([name, values]) => [name, count(values)])),
    documents,
  }
}
type Evaluation = ReturnType<typeof evaluate>

/** An answer could have control characters for the terminal, or invisible ones. JSON escapes only those below U+0020. */
const printable = (value: string | null) => JSON.stringify(value)
  .replace(/[\u007f-\u009f\p{Cf}\u2028\u2029]/gu, (character) => `\\u{${character.codePointAt(0)!.toString(16)}}`)

/** Every table names the origin, so a part of the output cannot pass for something else. */
export function report(evaluation: Evaluation): string {
  const { origin, model, date, run, note, rules, sampleSize, documentsScored, documentsNotInTable, counts, fields, documents } = evaluation
  const table = (title: string, rows: [string, Counts, string?][]) => {
    const cells = [
      [`${title} (${origin})`, 'correct', ...scores.slice(1), ''],
      ...rows.map(([name, counts, extra = '']) => {
        const total = scores.reduce((sum, score) => sum + counts[score], 0)
        return [name, `${counts.correct}/${total}`, ...scores.slice(1).map((score) => String(counts[score])), extra]
      }),
    ]
    const widths = cells[0]!.map((_, column) => Math.max(...cells.map((row) => row[column]!.length)))
    return cells.map((row) => row.map((cell, column) => cell.padEnd(widths[column]!)).join('  ').trimEnd())
  }
  const list = (checks: string[]) => checks.join(', ') || 'none'
  return [
    `${origin.toUpperCase()} RESPONSES, model: ${model}, date: ${date}, sample size: ${documentsScored} of ${sampleSize} documents`,
    note,
    rules,
    ...(documentsNotInTable.length ? [`NOT A COMPLETE SET. Not in this table: ${documentsNotInTable.join(', ')}.${run ? ` The whole run is in server/eval-results/${run}` : ''}`] : []),
    '',
    ...table('Document', [
      ...documents.map(({ name, counts, failure, failedChecks: { expected, actual } }): [string, Counts, string] => [name, counts,
        actual ? `failed checks: ${list(actual)} (expected: ${list(expected)})` : `not read: ${failure?.error}`]),
      [`All, ${origin}`, counts],
    ]),
    '',
    ...table('Field', Object.entries(fields)),
    '',
    ...documents.flatMap(({ name, differences }) => differences.map(({ field, score, expected, actual }) =>
      `${name}, ${field}: ${score}. Document: ${printable(expected)}, ${origin} answer: ${printable(actual)}`)),
  ].join('\n').trimEnd()
}

const expectedOf = async (name: string, folder = samplesFolder) =>
  extractionSchema.parse(JSON.parse(await readFile(new URL(`${name}/expected.json`, folder), 'utf8')))

export function toRead(name: string, expected: Extraction, response: Answer): Read {
  const outcome = validate(response)
  return { name, expected, response, ...(outcome.ok ? { extraction: outcome.extraction } : { extraction: null, failure: outcome }) }
}

/** One evaluation per origin, model and run: the sum of answers from two runs would be a score that no run achieved. */
export function evaluateStored(reads: (Read & { response: Answer })[]): Evaluation[] {
  return [...Map.groupBy(reads, ({ response }) => JSON.stringify([response.origin, response.model, response.run])).values()].map((group) => {
    const { origin, model, run } = group[0]!.response
    const date = [...new Set(group.map(({ response }) => response.date))].sort().join(', ')
    return evaluate({ origin, model, date, run }, group, reads.map(({ name }) => name))
  })
}

/** Tokens to dollars, rounded up to a cent. A price per million tokens is also the price of one token in millionths. */
const cost = (input: number, output: number) =>
  `$${formatMinor((BigInt(input) * BigInt(price.input) + BigInt(output) * BigInt(price.output) + 9_999n) / 10_000n, 'USD')}`

type LiveRun = {
  client: Anthropic
  confirm: () => Promise<boolean>
  /** The samples folder. Its response.json files are replaced. */
  folder: URL
  results: URL
}

/** Pays for one read per sample, one at a time. Saves before and after each one, so stopping midway loses nothing that was answered. */
export async function runLive({ client, confirm, folder, results }: LiveRun): Promise<Evaluation | null> {
  const samples = [...(await loadSamples(folder)).values()]
  const reads: Read[] = []
  for (const { name } of samples) {
    reads.push({ name, expected: await expectedOf(name, folder), extraction: null, failure: { ok: false, error: 'not_attempted', retry: true } })
  }
  const earlier = existsSync(results) ? (await readdir(results)).filter((file) => file.endsWith('.json')).sort() : []
  const recorded = samples.filter(({ response }) => response.origin === 'recorded').map(({ name }) => name)
  console.log([
    `LIVE: this sends ${samples.length} documents to the Claude API and makes up to ${samples.length} paid calls, one per document.`,
    `Model: ${model}`,
    `Cost: at most about ${cost(samples.length * maxInputTokens, samples.length * maxOutputTokens)}, if every call reached its token limits.`,
    `Price: $${price.input} input and $${price.output} output per million tokens, checked on ${price.checked}.`,
    'Every usable answer replaces the stored one in samples/<name>/response.json.',
    ...(earlier.length ? [`THERE ARE RESULTS ALREADY: ${earlier.join(', ')}. They stay.`] : []),
    ...(recorded.length ? [`THERE ARE RECORDED RESPONSES ALREADY: ${recorded.join(', ')}. They will be replaced.`] : []),
  ].join('\n'))
  if (!(await confirm())) {
    console.log('Stopped. Nothing was sent.')
    return null
  }

  const date = new Date().toISOString().slice(0, 10)
  // Before the first paid call, so a folder that cannot be written costs nothing.
  const run = await reserveResultFile(results, `${date}-${model}`)
  const file = new URL(run, results)
  const source = { origin: 'recorded', model, date, run } as const
  const saveResult = () => save(file, evaluate(source, reads))

  for (const [index, sample] of samples.entries()) {
    const { name, expected } = reads[index]!
    // If the process ends during the call, it may have been paid for.
    reads[index] = { name, expected, extraction: null, failure: { ok: false, error: 'interrupted', retry: true } }
    await saveResult()
    const answer = await askClaude(client, sample)
    const read: Read = 'ok' in answer
      ? { name, expected, extraction: null, failure: answer }
      : toRead(name, expected, { ...answer, origin: 'recorded', run })
    reads[index] = read
    await saveResult()
    // A refused, cut off or invalid answer is only in the result file. The stored response stays as it was.
    if (read.extraction) await save(new URL(`${name}/response.json`, folder), read.response)
    console.log(`${index + 1}/${samples.length} ${name}: ${read.failure ? `failed (${read.failure.error}), stored response not changed` : 'read and saved'}`)
  }

  const evaluation = evaluate(source, reads)
  const usage = reads.flatMap(({ response }) => response?.usage ?? [])
  const [input, output] = [usage.reduce((sum, one) => sum + one.inputTokens, 0), usage.reduce((sum, one) => sum + one.outputTokens, 0)]
  console.log([
    '', report(evaluation), '',
    `Used ${input} input and ${output} output tokens, about ${cost(input, output)}. A read without an answer may also have been billed.`,
    `Result file: ${fileURLToPath(file)}`,
    ...(evaluation.documentsNotRead.length ? [`INCOMPLETE. Not read: ${evaluation.documentsNotRead.join(', ')}`] : []),
  ].join('\n'))
  return evaluation
}

/** Under another name first, so stopping midway never leaves half a file. */
async function save(file: URL, content: unknown) {
  const temporary = new URL(`${file.href}.tmp`)
  await writeFile(temporary, `${JSON.stringify(content, null, 2)}\n`)
  await rename(temporary, file)
}

/** Never replaces an earlier result: a second run on the same day gets "-2". */
async function reserveResultFile(folder: URL, name: string): Promise<string> {
  await mkdir(folder, { recursive: true })
  for (let run = 1; ; run++) {
    const file = `${name}${run > 1 ? `-${run}` : ''}.json`
    try {
      await writeFile(new URL(file, folder), '', { flag: 'wx' })
      return file
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

/** Ctrl-C and the end of the input close the terminal, which counts as a no. */
const askInTerminal = () => new Promise<boolean>((resolve) => {
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  terminal.on('close', () => resolve(false))
  terminal.question('Type "yes" to start: ', (answer) => {
    resolve(answer.trim() === 'yes')
    terminal.close()
  })
})

if (import.meta.main) {
  const { values } = parseArgs({ options: { live: { type: 'boolean' } } })
  if (values.live && !process.env.ANTHROPIC_API_KEY?.trim()) {
    console.error('--live needs ANTHROPIC_API_KEY. Set it in your shell. Without --live, the stored responses are scored for free.')
    process.exit(1)
  }
  // Only the flag can spend money, not EXTRACTOR in the environment.
  const config = extractorConfig({ ...process.env, EXTRACTOR: values.live ? 'live' : 'recorded' })
  if (config.mode === 'live') {
    const evaluation = await runLive({
      client: createClient(config.apiKey), confirm: askInTerminal,
      folder: samplesFolder, results: new URL('../eval-results/', import.meta.url),
    })
    if (evaluation?.documentsNotRead.length) process.exitCode = 1
  } else {
    const reads = []
    for (const { name, response } of (await loadSamples()).values()) reads.push({ ...toRead(name, await expectedOf(name), response), response })
    console.log(evaluateStored(reads).map(report).join('\n\n'))
  }
}
