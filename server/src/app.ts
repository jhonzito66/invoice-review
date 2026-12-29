import multipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from 'fastify'
import { join } from 'node:path'
import pg from 'pg'
import { invoiceRoutes } from './invoices.ts'
import { reviewRoutes } from './review.ts'
import type { Sample } from './samples.ts'
import type { Meta } from './schema.ts'
import { HttpError, maxFileSize } from './upload.ts'

export type Deps = { pool: pg.Pool; samples: Map<string, Sample>; mode: Meta['mode'] }

/** The built web app, from the absolute path of its folder. */
function webRoutes(app: FastifyInstance, root: string) {
  app.register(fastifyStatic, {
    root,
    wildcard: false, // One route per file found at the start: no other path can reach the disk.
    setHeaders(reply, path) {
      // Vite puts a hash of the content in these names. The other files keep the default: ask every time if they changed.
      if (path.startsWith(join(root, 'assets/'))) reply.header('Cache-Control', 'public, max-age=31536000, immutable')
    },
  })
  app.get('/invoices/:id', (_request, reply) => reply.sendFile('index.html'))
}

/** What may be logged of an unexpected error. Its message, and "detail" from PostgreSQL, can hold values of an invoice. */
function loggable(error: Error & { code?: string }) {
  if (error instanceof pg.DatabaseError) return { code: error.code, constraint: error.constraint }
  const at = error.stack?.split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 5)
  return { name: error.name, code: error.code, at }
}

function sendError(error: Error & { statusCode?: number; code?: string }, request: FastifyRequest, reply: FastifyReply) {
  if (error instanceof HttpError) {
    const { statusCode, code, message, details } = error
    return reply.code(statusCode).send({ error: { code, message, details } })
  }
  // Fastify's own errors, such as a body that is not JSON.
  if (error.statusCode && error.statusCode < 500) {
    return reply.code(error.statusCode).send({ error: { code: 'bad_request', message: error.message } })
  }
  request.log.error({ error: loggable(error) }, 'Request failed')
  return reply.code(500).send({ error: { code: 'internal', message: 'Something went wrong on the server. Try again.' } })
}

export function createApp(deps: Deps, logger: FastifyServerOptions['logger'] = false, webRoot?: string) {
  // frameworkErrors: errors before routing, such as a malformed URL. requestTimeout: a client that stops sending is cut off.
  const app = fastify({ logger, frameworkErrors: (...args) => void sendError(...args), requestTimeout: 60_000 })
  app.setErrorHandler(sendError)
  app.setNotFoundHandler(() => {
    throw new HttpError(404, 'not_found', 'This address does not exist.')
  })

  app.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
    })
    const { origin, host } = request.headers
    // A hostile domain can resolve to 127.0.0.1. The browser then treats this server as part of that site, but still sends its name.
    if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host ?? '')) {
      throw new HttpError(403, 'unknown_host', 'Open this app at localhost.')
    }
    // Browsers send Origin with every cross-site POST. Without one it is not a browser, for example curl.
    if (!['GET', 'HEAD'].includes(request.method) && origin !== undefined && origin.replace(/^https?:\/\//, '') !== host) {
      throw new HttpError(403, 'cross_site', 'Requests from other websites are refused.')
    }
  })

  app.register(multipart, { limits: { files: 1, parts: 1, fileSize: maxFileSize } })
  invoiceRoutes(app, deps)
  reviewRoutes(app, deps)
  if (webRoot) webRoutes(app, webRoot)
  return app
}
