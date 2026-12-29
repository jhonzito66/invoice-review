import { Socket } from 'node:net'
import { createPool } from '../../src/db.ts'
import { startWorker } from '../../src/worker.ts'

/** Every connection of this process goes through here, before any DNS lookup. Only the test database gets through. */
export function blockNetwork() {
  const { hostname, port } = new URL(process.env.TEST_DATABASE_URL!)
  const prototype: any = Socket.prototype
  const connect = prototype.connect
  prototype.connect = function (this: Socket, ...args: any[]) {
    // pg calls connect(port, host).
    if (args[0] !== Number(port || 5432) || args[1] !== hostname) throw new Error('Tests must not use the network')
    return connect.apply(this, args)
  }
}

// A worker that is stuck in an extraction, for the test that kills it.
if (import.meta.main) {
  blockNetwork()
  process.on('disconnect', () => process.exit()) // If the test run ends first.
  startWorker(createPool(process.env.TEST_DATABASE_URL!), () => {
    process.send!('extracting')
    return new Promise(() => undefined)
  })
}
