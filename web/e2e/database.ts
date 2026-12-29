import { createPool } from '../../server/src/db.ts'

/** On the server of TEST_DATABASE_URL, but not that database: "npm test" may be using it. */
export function databaseUrl() {
  if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is not set. See CLAUDE.md for the setup.')
  const url = new URL(process.env.TEST_DATABASE_URL)
  url.pathname = '/invoice_review_e2e_test'
  return url.href
}

/** Runs once, before all tests. */
export default async function createDatabase() {
  databaseUrl()
  const pool = createPool(process.env.TEST_DATABASE_URL!)
  try {
    await pool.query('CREATE DATABASE invoice_review_e2e_test')
  } catch (error) {
    if ((error as { code?: string }).code !== '42P04') throw error // It exists already.
  } finally {
    await pool.end()
  }
}
