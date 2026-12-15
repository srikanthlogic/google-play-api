# AGENTS.md - PlayPulse

## Overview

- PlayPulse is a private npm-workspaces monorepo: `api/` (`@playpulse/api`, private REST + GraphQL service), `cli/` (`@playpulse/cli`, published, bin `playpulse`), and `skills/playpulse/` (customer Agent Skill, shipped as a tag/release asset). Root owns `docs/`, release/deploy configs, and workspace script proxies. Release version is `0.0.5` (tagged at release); the previous release was `0.0.4`.
- Core scraper is `@mradex77/google-play-scraper` (`^1.6.0`). Pin npm releases, never a git HEAD. All scraper calls go through the `api/lib/gplayClient.js` proxy (cache, retry, timeout, circuit breaker, egress); REST and GraphQL share it.
- Requires Node 22+ (scraper requires >=22.12). Run commands from the repo root; `api/server.js` reads `api/openapi/swagger.json` and root `docs/` by path derived from its own URL.
- `.env` is **not** auto-loaded by `npm start`; export variables in your shell or use `node --env-file`. `.env.sample` documents every supported variable.
- `opencode.json` defines remote MCP servers for WorkOS, Fly.io, and Neon.

## Release milestones

`0.0.5 — Customer skill, CLI & monorepo`
([milestone 10](https://github.com/srikanthlogic/PlayPulse/milestone/10)):

| Issue | Theme |
| --- | --- |
| [#324](https://github.com/srikanthlogic/PlayPulse/issues/324) | Monorepo scaffold: `api/`, `cli/`, `skills/playpulse/` under root workspaces |
| [#325](https://github.com/srikanthlogic/PlayPulse/issues/325) | Lockstep versioning and release tooling across API, CLI and skill |
| [#326](https://github.com/srikanthlogic/PlayPulse/issues/326) | CLI foundation: config/auth, HTTP client, JSON/human output, problem errors |
| [#327](https://github.com/srikanthlogic/PlayPulse/issues/327) | CLI read commands: apps, reviews/export, developers, lists, GraphQL, health |
| [#328](https://github.com/srikanthlogic/PlayPulse/issues/328) | CLI account commands: credits, usage, keys, top-up and invoices |
| [#329](https://github.com/srikanthlogic/PlayPulse/issues/329) | CLI test harness, OpenAPI parity gate and local-server e2e in CI |
| [#330](https://github.com/srikanthlogic/PlayPulse/issues/330) | Customer Agent Skill: `SKILL.md` plus references |
| [#331](https://github.com/srikanthlogic/PlayPulse/issues/331) | Monorepo CI and tag-driven publish pipeline for CLI and skill |
| [#332](https://github.com/srikanthlogic/PlayPulse/issues/332) | Customer docs: CLI and skill pages, install/quickstart, `llms.txt` |
| [#333](https://github.com/srikanthlogic/PlayPulse/issues/333) | Docs truth-up: roadmap, AGENTS milestone table, README release, debt index |
| [#334](https://github.com/srikanthlogic/PlayPulse/issues/334) | Release v0.0.5: bump, changelog, tag, publish CLI/skill, verified deploy |

The milestone order is the table order: monorepo -> versioning -> CLI foundation ->
CLI reads -> CLI account -> CLI tests -> skill -> CI/publish -> customer docs ->
docs truth-up -> release. Feature branches are `v2/<issue>-<slug>` and target
`v2dev`; promotion is `v2dev` -> `dev` -> `main` at release.

## Commands and tests

```bash
npm install
npm run generateoas          # REQUIRED on fresh checkout before server/tests; writes gitignored api/openapi/swagger.json
npm start                    # server on PORT (default 3000)
npm run dev                  # nodemon
npm run test:unit            # node:test unit suites only
npm run test:unit:coverage   # c8 unit-only coverage
npm test                     # proxied to api workspace: pretest runs test:unit, then node test.js (Bruno + contract checks)
npm run test:coverage        # c8 across unit + test.js/Bruno
npm run test:cli             # CLI unit + OpenAPI parity + local-server e2e
npm run test:cli:coverage    # c8 over cli/ with the 70% line floor
npm run test:skill           # Skill workspace tests
npm run version:check        # lockstep artifact version check (also root pretest + CI)
npx eslint .                 # lint (--fix supported)
npm audit --omit=dev --audit-level=high   # CI installs npm@11 for the advisory endpoint
npm run generatechangelog -- --check      # docs/changelog.html freshness gate
npm run test:cli / test:skill # workspace test aliases
npm run db:migrate / apikey / accept:r2 / accept:signup / refill / topup / watch:xlm / history:seed
                             # existing operator/acceptance aliases, proxied to @playpulse/api
npm run generatechangelog    # regenerate docs/changelog.html after editing CHANGELOG.md
npm run version:bump -- <ver> # lockstep bump of manifests, lockfile, skill metadata and Docker labels (supports --dry-run)
```

- `npm test` / `api/test.js` spawns `api/server.js` on port 3000, runs the two Bruno collections in `api/bruno/`, then live contract checks. It needs a free port and the generated OpenAPI file; it injects a test `GPLAY_IP_SALT` and disables the weekly refill scheduler.
- Unit tests use Node's `mock.module`; **always pass `--experimental-test-module-mocks`**. Run one file with:
  `TEST_DATABASE_URL=postgres://gplay:gplay@127.0.0.1:5432/gplay_test node --test --experimental-test-module-mocks api/test/<file>.test.js`
  Without the flag, `mock.module is not a function`.
- Storage tests need a real PostgreSQL server: `TEST_DATABASE_URL` for unit tests, `DATABASE_URL` for the server/E2E. Local convention: `postgres://gplay:gplay@127.0.0.1:5432/gplay_test` (CI uses `postgres:17`). Without `TEST_DATABASE_URL`, storage tests skip loudly. `api/test/helpers/db.js` creates a temporary schema per test (`search_path`) and drops it; do not add an emulated dialect.
- Unit test files live flat in `api/test/*.test.js` (the npm script glob does not recurse). Each test file runs in its own process; `mock.module` mocks do not leak across files.
- `npm test` and `npm run test:coverage` start the real server; storage tests/acceptance scripts need `DATABASE_URL`. `npm run accept:r2` and `npm run accept:signup` drive a real server/database.
- Husky pre-commit runs `lint-staged` (`eslint --fix` on staged `.js`). ESLint flat config enforces semicolons, single quotes, 2-space indent, and no-unused-vars (`_`-prefixed args ignored).
- CLI tests (`cli/test/*.test.js`) run with `node --test`: unit suites in-process, `parity.test.js` comparing every registered CLI route/param/body/enum against `api/openapi/swagger.json` (run `npm run generateoas` first), and `e2e.test.js` spawning the real `api/server.js` on an ephemeral port with storage/auth off, then driving `cli/bin/playpulse.js`. They need no database and no network beyond localhost. `npm run test:cli:coverage` enforces the 70% line floor for `cli/`; CI runs it after `generateoas`.
- Skill tests (`skills/playpulse/test/skill.test.js`, `npm run test:skill`) validate `SKILL.md` frontmatter/description, version lockstep, the 500-line budget, relative links, and every documented `playpulse` command/flag against `cli/src/registry.js`; they also assert every command appears in `references/cli.md`, no `/api/` call paths, and no real-looking keys. Customer docs tests in `api/test/docs.test.js` apply the same registry parity to `docs/cli.html`.
- CI gates: lint, `npm audit --omit=dev --audit-level=high`, `npm run generateoas`, `npm run version:check`, `npm run generatechangelog -- --check`, `npm run accept:r2`, API tests, CLI tests, skill tests, `npm pack --dry-run --workspace @playpulse/cli`, coverage (70% line floor for both API and CLI), then deploy; a `v*` tag additionally publishes the CLI and release assets.
- Publishing secrets: `NPM_TOKEN` (GitHub Actions repository secret, publish rights on `@playpulse/cli`). It is never echoed and is not needed for the dry run. `@playpulse/api` stays private; the skill ships as a tag/release asset, not an npm package.

## Architecture and conventions

- `api/server.js` is the app entry and middleware order is load-bearing:
  - `/admin` and `/v2/admin` mount before customer auth and metering; admin uses only `GPLAY_ADMIN_TOKEN`.
  - WorkOS webhooks (`/webhooks/workos`) mount **before** `Express.json()` because they parse the raw body for signature verification.
  - `/auth/*`, `/dashboard`, `/docs`, `/api-docs`, `/healthz`, `/v2/healthz`, `/v2/readyz`, `/status`, `/status.json` are wired directly in `api/server.js`.
  - `/v2/me` resolves WorkOS sessions before `authenticate()`; then `/v2` plan rate-limit -> `chargeCredits()`. `/v2/graphql` mounts before the shared router.
- The shared router in `api/lib/index.js` is mounted at both `/api/` and `/v2/`; handlers key v2 behavior off `req.baseUrl === '/v2'`. Resource handlers live in `api/lib/routes/*.js` (`apps`, `developers`, `lists`, `me`, `health`, `shared`). Route order inside routers matters (`/apps/search` before `/apps/:appId`, `/developers/:devId/apps` before `/developers/:devId/`).
- Express 5 quirk: `api/lib/index.js` materializes `req.query` into a plain mutable object and shadows the getter; pagination mutates it. Use `req.query` normally downstream.
- Build scraper options from explicit whitelists (`whitelistedQuery` in `api/lib/routes/shared.js`); never spread raw `req.query` (HTTP strings vs scraper zod booleans/numbers). On `/v2`, unknown query params are 400 problem+json; on `/api/` they are ignored.
- Response contracts:
  - List endpoints wrap via `toList()` -> `{ results: [...] }`; single resources return bare objects.
  - `/v2/` validates responses with zod schemas in `api/lib/schemas.js` and uses RFC 9457 `application/problem+json` errors.
  - `/api/` is deprecated legacy shape (`{ error, messages }` validation errors) and carries `Deprecation: true` + `Sunset` headers.
  - Errors live in `api/lib/errors.js` (`AppError`, `getErrorStatusCode`, `problemDetails`): 404 app not found, 400 validation, 504 upstream timeout with `Retry-After`. Unknown routes hit the 404 middleware.
  - `cleanUrls(req)` rewrites relative URLs base-path aware. List pagination is capped at `MAX_LIST_RESULTS` (200) and emulated by fetch-and-slice because the scraper has no `start` offset.
- GraphQL at `/v2/graphql`: `POST` serves the API, browser `GET` serves GraphiQL; depth-limited by `GRAPHQL_MAX_DEPTH`, fan-out capped, errors carry `extensions.{httpStatus, code, type}` mirroring the REST problem taxonomy. Do not move it into `api/lib/index.js`: `api/scripts/generate-oas.mjs` introspects that router and exits 1 on routes without `META`.
- Adding/changing an endpoint: add/update the zod schema in `api/lib/schemas.js`, register response component + `META` entry in `api/scripts/generate-oas.mjs`, add a contract test, and update the `/docs` microsite in the same PR. `api/openapi/swagger.json` is generated, gitignored, never commit it.
- If the scraper's App schema changes, update `api/lib/fields.js` `APP_FIELDS` in the same PR; `api/test/fields.test.js` enforces sync with the installed scraper. New upstream fields in `api/lib/schemas.js` are optional + passthrough because the scraper already zod-validates its output.
- History snapshots/change detection: `api/lib/history.js` (PostgreSQL-backed when storage is enabled; `HISTORY_DIR` file fallback for local). Reviews export streams NDJSON/CSV via `api/lib/exportStream.js`.

## Storage, auth, and billing

- PostgreSQL (Neon in production) is the only storage engine. `DATABASE_URL` is the knob; `api/scripts/db-migrate.mjs` (`npm run db:migrate`) applies `api/lib/store/migrations/*.sql` idempotently and migrations also run on boot. `GPLAY_STORE=postgres` is implied by `DATABASE_URL`; unknown drivers throw.
- `GPLAY_STORE=off` disables storage, auth, and metering; `/v2/readyz` reports `storage: off`. Storage-off must never crash boot. `GPLAY_AUTH_MODE` is `optional` (default), `required`, or `off`.
- Boot fails closed when: auth mode is invalid, `GPLAY_AUTH_MODE=required` without storage, storage is enabled without a strong `GPLAY_IP_SALT`, `GPLAY_ADMIN_TOKEN` is set but shorter than 16 chars, or `WORKOS_COOKIE_PASSWORD` is set but weak. Boot validation lives in `api/lib/bootConfig.js`.
- In-process schedulers: weekly refill (`GPLAY_REFILL_SCHEDULER=off` disables), grace-expired key sweep (`GPLAY_KEY_SWEEP=off` disables), optional XLM watcher (`XLM_WATCH_INTERVAL_MS`). They are idempotent and safe across restarts.
- Keys are `gpa_<prefix>_<secret>`; only the scrypt hash is stored. Operator CLI: `npm run apikey -- create|list|revoke|rotate|grant` (or `node api/scripts/apikey.mjs ...`).
- WorkOS AuthKit handles `/auth/login` -> `/auth/callback` -> `/dashboard` and dashboard sessions on `/v2/me/*`; JIT org provisioning enforces per-IP/domain signup caps and `KEY_CREATE_DAILY_CAP`. Without WorkOS config, browsers get branded HTML 503 fallbacks at `/auth/*` and `/dashboard`, API clients get `503 WORKOS_NOT_CONFIGURED` problem+json. An explicit API-key header wins over a session cookie.
- Credit ledger is append-only: balance is `SUM(delta)`, debits run under a row lock, `request_id` is unique so retried requests charge once. Credits are metered in `api/lib/middleware/credits.js`; free/metered path rules are in `api/lib/credits.js`. `/v2/me/*` requires an API key or dashboard session.
- Money is XLM, not cards: one receiving account (`XLM_ADDRESS`), one memo per invoice, amounts in stroops as `BigInt` end to end — never `Number`/`parseFloat` on an XLM amount. Missing `XLM_ADDRESS` answers `503 TOPUPS_NOT_CONFIGURED`. `npm run watch:xlm` reconciles from Horizon idempotently.
- Full env reference: `.env.sample`. Any new env var, endpoint, or behavior change updates the `/docs` microsite in the same PR (docs tests enforce several claims).

## Branches, releases, and deployment

- Promotion: `v2/<feature>` (working) -> `v2dev` (v2 verification) -> `dev` (CI/staging) -> `main` (production). Feature PRs target `v2dev`; promote after live verification is green.
- PRs address one issue; PR title includes the issue number. Close issues only after deploy is verified live, citing run ID and live URL. Never delete or `skip` a flaky test without a comment and tracking issue.
- Release versioning: root `package.json` `version` is the single source of truth. `npm run version:bump -- X.Y.Z` (supports `--dry-run`, no network) updates root/api/cli/skill manifests, `skills/playpulse/SKILL.md` `version:` + `compatibility: playpulse >= X.Y.Z`, `package-lock.json`, and Dockerfile OCI version labels; `npm run version:check` fails listing every mismatch. `version:check` runs as root `pretest` and in CI.
- Release: assign shipped issues to the release milestone; run `npm run version:bump -- X.Y.Z --dry-run` then `npm run version:bump -- X.Y.Z` (for 0.0.5: `npm run version:bump -- 0.0.5`); add `## PlayPulse vX.Y.Z — <theme>` to `CHANGELOG.md` with explicit `### API`, `### CLI`, and `### Skill` subsections (write "No API changes" when applicable rather than omitting); run `npm run generatechangelog` and commit `docs/changelog.html`; run the full gate (`npm run version:check`, `npm run generatechangelog -- --check`, `npx eslint .`, `npm test`, `npm run test:cli`, `npm run test:skill`); push the annotated `vX.Y.Z` tag (the same version tags the skill metadata). The tag triggers `.github/workflows/publish.yml`, which verifies tag/version lockstep, publishes `@playpulse/cli` from the `NPM_TOKEN` repository secret (skipping a version that already exists), attaches the CLI and skill tarballs to the GitHub release, and runs the post-publish smoke checks. Rehearse with the `workflow_dispatch` dry run (`dry_run=true` default; no `NPM_TOKEN` needed). Then deploy/verify `v2dev`; post-release confirm `npx @playpulse/cli@X.Y.Z --version`, that `skills/playpulse/SKILL.md` version/compatibility equal the release tag, and that `npx skills add srikanthlogic/PlayPulse --skill playpulse` discovers and installs the skill, plus the deployed API checks below.
- CI workspaces: `.github/workflows/validate.yml` is the reusable monorepo gate (API tests/coverage, CLI tests/coverage + OpenAPI parity + local-server e2e, skill tests, `npm pack --dry-run` for the CLI); `deploy.yml` calls it for `dev`/`main` and PRs to `dev`; `deploy-v2dev.yml` runs the same gates and deploys `gplayapiv2` (GHCR image) on push to `v2dev`; `publish.yml` publishes release artifacts from a `v*` tag. Local Fly configs: `fly.toml` (gplayapidev), `fly.staging.toml`, `fly.production.toml`, `fly.v2dev.toml`.
- Deployed app configs pin storage and auth mode (see fly configs); secrets are required in the target Fly app (`DATABASE_URL`, `GPLAY_IP_SALT`, WorkOS secrets, `XLM_ADDRESS`, etc.). Deployment runbook and per-app identity table live in `docs/deployment.html`.
- Post-deploy checks against `https://gplayapiv2.fly.dev`: `GET /healthz` 200 `{"status":"ok"}`, `GET /docs/` 200, `GET /v2/apps/<known-app>?country=US&lang=en` 200 validated against `AppSchema`, 4xx responses are `application/problem+json`, and `/api/` keeps legacy shape + deprecation headers.
