# Contributing

Thanks for your interest. This is a deliberately small, single-user project, so
please keep changes focused and dependency-free where possible.

## Before you start

- For anything non-trivial, open an issue first so we can agree on the approach.
- Security issues must **not** be reported as public issues — see
  [SECURITY.md](SECURITY.md).

## Development setup

Requires Node.js >= 24 (the app runs TypeScript directly, with no build step).

```bash
npm install
npm run seed      # create the database and demo profile
npm start         # http://localhost:3000
npm run dev       # watch mode
```

If port 3000 is taken, set `PORT` (e.g. `PORT=3999 npm start`).

### Development details

- **No build step.** `src/*.ts` is executed directly by Node's type stripping;
  `npm start` runs `node src/server.ts`.
- **Docker build:** `docker build -t profile-page .` — multi-stage, production
  dependencies only.
- **Debugging:** the app logs to stdout (`docker compose logs -f profile-page`).
  `GET /health` returns `200 ok` and backs the container healthcheck.
- **Data:** everything stateful lives in `DATA_DIR` (`./data` locally, `/data` in
  the container) — `profile.db`, `uploads/`, and `root/` (site-verification
  files). It is gitignored; never commit it.
- **Layout:** `src/` (server, routes, render, db, auth, upload, backup, pgp),
  `public/` (CSS, fonts, icons), `tests/` (`node:test`), `docs/` — full source
  map in [governance/architecture.md](docs/governance/architecture.md#source-map).

## Checks

Run these before opening a pull request:

```bash
npm run typecheck
npm test
npm audit --omit=dev --audit-level=high
```

## Guidelines

The full rulebook is in [docs/governance/](docs/governance/) — start with
[invariants.md](docs/governance/invariants.md). The essentials:

- **No new runtime dependencies** without a strong justification. The project
  ships with exactly two (`hono`, `@hono/node-server`) and would like to keep it
  that way. Prefer the Node standard library.
- **Match the existing style.** TypeScript is strict (`noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `erasableSyntaxOnly`); keep it that way. See
  [style-guide.md](docs/governance/style-guide.md).
- **Add tests** for behaviour changes. The suite uses `node:test` — see
  [testing.md](docs/governance/testing.md).
- **Never commit personal data or secrets.** Profile content lives in the
  gitignored `data/` directory.
- **One concern per commit**, with a clear message — see
  [workflow.md](docs/governance/workflow.md).

## Pull requests

Fill in the pull request template. `main` is branch-protected (a PR plus the
required `Typecheck and test` check); CI runs
`npm audit --omit=dev --audit-level=high`, typecheck, and tests on every PR.
Incoming and Dependabot pull requests are triaged with Marvin, a Nanoclaw agent.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
