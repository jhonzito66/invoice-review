import pg from 'pg'

// A database that stops answering must fail a request, not hang it. Each limit can be changed in the connection string.
const requestLimits = { lock_timeout: 5_000, query_timeout: 10_000 }

/** Migrations pass {} as limits: they wait for each other, and one may run long. */
export function createPool(connectionString: string, limits: Partial<typeof requestLimits> = requestLimits): pg.Pool {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5_000, ...limits })
  // Without listeners, a dropped connection would end the process. The pool replaces the client,
  // and a query that was running still rejects.
  const logDropped = (error: Error) => console.error('Database connection lost:', error.message)
  pool.on('error', logDropped)
  pool.on('connect', (client) => client.on('error', logDropped))
  return pool
}

/** Commits if `work` resolves; rolls back and rethrows if it does not. */
export async function transaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  let broken = false
  try {
    await client.query('BEGIN')
    const result = await work(client)
    // If `work` swallowed a failed query, PostgreSQL answers COMMIT with a rollback, not an error.
    const { command } = await client.query('COMMIT')
    if (command !== 'COMMIT') throw new Error('Transaction rolled back: a query in it had failed')
    return result
  } catch (error) {
    // On a lost connection the server rolls back by itself; keep the original error.
    await client.query('ROLLBACK').catch(() => { broken = true })
    throw error
  } finally {
    // After a query timeout the old query still blocks the connection, so it must not go back to the pool.
    client.release(broken)
  }
}
