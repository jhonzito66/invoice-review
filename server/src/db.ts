import pg from 'pg'

export function createPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({ connectionString })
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
  try {
    await client.query('BEGIN')
    const result = await work(client)
    // If `work` swallowed a failed query, PostgreSQL answers COMMIT with a rollback, not an error.
    const { command } = await client.query('COMMIT')
    if (command !== 'COMMIT') throw new Error('Transaction rolled back: a query in it had failed')
    return result
  } catch (error) {
    // On a lost connection the server rolls back by itself; keep the original error.
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}
