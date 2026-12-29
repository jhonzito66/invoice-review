import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApiError } from '../../server/src/schema.ts'

/** Status 0 means that no usable answer came. The message says what happened, then what to do. */
export class RequestError extends Error {
  status: number
  code: string
  details: unknown
  constructor(status: number, { code, message, details }: ApiError['error']) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

/** The JSON answer. Every failure is a RequestError, so callers can always show its message. */
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init).catch(() => null)
  const body = await response?.json().catch(() => null)
  if (response?.ok && body) return body
  // Without the app's own error format, the answer came from a proxy: the server is down.
  throw new RequestError(body?.error ? response!.status : 0, body?.error ?? {
    code: 'unreachable', message: 'The server is not responding. Check that the app is running, then try again.',
  })
}

const pollEvery = 2_000

/**
 * Loads `path`, and again every two seconds while `isRunning` says so or the last try failed. One request at a time.
 * A hidden tab stops polling; it loads again when it is shown. After an error, `data` keeps its last value.
 */
export function usePolled<T>(path: string, isRunning: (data: T) => boolean) {
  const [state, setState] = useState<{ data: T | null; error: RequestError | null }>({ data: null, error: null })
  const latestIsRunning = useRef(isRunning)
  useEffect(() => { latestIsRunning.current = isRunning })
  const load = useRef(() => {})

  useEffect(() => {
    let timer: number | undefined
    let current: AbortController | undefined

    function stop() {
      clearTimeout(timer)
      current?.abort()
    }

    async function run() {
      // An answer on its way may be older than the change that caused this call.
      stop()
      const own = current = new AbortController()
      let again = true
      try {
        const data = await request<T>(path, { signal: AbortSignal.any([own.signal, AbortSignal.timeout(20_000)]) })
        if (own.signal.aborted) return
        setState({ data, error: null })
        again = latestIsRunning.current(data)
      } catch (error) {
        if (own.signal.aborted) return
        setState(({ data }) => ({ data, error: error as RequestError }))
      }
      if (again && !document.hidden) timer = window.setTimeout(load.current, pollEvery)
    }

    function onVisibility() {
      if (document.hidden) clearTimeout(timer)
      else void run()
    }

    load.current = () => void run()
    load.current()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
    }
  }, [path])

  return { ...state, reload: useCallback(() => load.current(), []) }
}
