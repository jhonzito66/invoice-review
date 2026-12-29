export type ExtractorConfig = { mode: 'recorded' } | { mode: 'live'; apiKey: string }

/** Only EXTRACTOR=live can spend money: having a key is not enough. No message may contain a value from the environment. */
export function extractorConfig(env: NodeJS.ProcessEnv = process.env): ExtractorConfig {
  const mode = env.EXTRACTOR || 'recorded' // Compose passes an unset variable as an empty string.
  if (mode === 'recorded') return { mode }
  if (mode !== 'live') throw new Error('EXTRACTOR must be "recorded" or "live"')
  const apiKey = env.ANTHROPIC_API_KEY?.trim()
  if (!apiKey) throw new Error('EXTRACTOR=live needs ANTHROPIC_API_KEY. Set it in your shell, or remove EXTRACTOR to use recorded mode.')
  return { mode, apiKey }
}
