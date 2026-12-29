# Invoice Review

A small web application where an LLM reads a supplier invoice, plain code checks the result, and a person decides.

**Status: in development.** The application does not exist yet. The design is in [specs/01-mvp](specs/01-mvp/spec.md).

## Development

Requires Node.js 26.

```sh
npm ci
npm run typecheck
npm run lint
npm test # needs a local PostgreSQL: see the end of CLAUDE.md
```

How this project is built with AI agents: [docs/ai-workflow.md](docs/ai-workflow.md). License: [MIT](LICENSE).
