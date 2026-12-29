import type pg from 'pg'
import { createPool } from '../../src/db.ts'
import { migrate } from '../../src/migrate.ts'

/** Empties the test database, migrates it and returns a pool. The caller ends the pool. */
export async function testDatabase(url = process.env.TEST_DATABASE_URL): Promise<pg.Pool> {
  if (!url) throw new Error('TEST_DATABASE_URL is not set. Database tests never skip; see CLAUDE.md for the setup.')
  const pool = createPool(url)
  try {
    // Ask the server instead of parsing the URL: this is the database that would be erased.
    const { rows } = await pool.query('SELECT current_database() AS name')
    if (!rows[0].name.endsWith('_test')) {
      throw new Error(`Refusing to erase database "${rows[0].name}": its name does not end in _test`)
    }
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
    await migrate(pool)
    return pool
  } catch (error) {
    await pool.end()
    throw error
  }
}
