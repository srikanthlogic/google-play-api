# Technical debt — live index

**Last reconciled:** 2026-12-14 (rewrite, [#260](https://github.com/srikanthlogic/PlayPulse/issues/260)).
This file is an **index, not an essay**. Open rows link to the live issue that
owns them; closed rows keep the resolving issue/commit so the archaeology is one
click away. If a row here and the issue disagree, the issue wins — fix this
file in the same PR.

Cross-checked against [`v2-plan/SAAS-LADDER.md`](v2-plan/SAAS-LADDER.md): R0's
gate requires this index to stay true, and R4's leftovers live in the open table
below. The previous version (2026-02-11) is superseded; its 14 "pending"
items are resolved in the closed table or moved to live issues. Keep
`git grep` for removed package names clean — the old Postman-based E2E runner
and the never-adopted metrics-endpoint idea must not come back as prose.

## Open

| Item | Issue | Why it is debt | Next step |
| --- | --- | --- | --- |
| Dependency majors: **express 5**, **express-rate-limit 8**, **eslint 10** (pins: `express ^4.22.1`, `express-rate-limit ^7.4.1`, `eslint ^9.17.0`) | [#263](https://github.com/srikanthlogic/PlayPulse/issues/263) | Each major lands breaking behaviour; staying behind lets the gap widen until the jump is unreviewable. | One bump at a time behind the full gate (`npx eslint .`, `npm audit --omit=dev --audit-level=high`, `npm test`, `npm run generateoas`), with a behaviour-diff note per bump. |
| Split **`lib/index.js`** (838 lines, every REST route + shared helpers) | [#264](https://github.com/srikanthlogic/PlayPulse/issues/264) | One file owns both mounts (`/api`, `/v2`), validation order, error semantics and the `req.baseUrl` branching — blast radius for any route change. | Extract per-resource handlers to `lib/routes/*.js`; paths, validation order and problem+json output unchanged; contract tests untouched. |
| Test-coverage gaps: modules with no dedicated unit suite (`apiKeyGen`, `gplayClient`, `health` direct, `plans`, `provision`, `refillScheduler`, `reviewUtils`, `workosRoutes`, `graphql/{cost,depthLimit,ide}`, `store/postgres`, `middleware/etag`) | [#265](https://github.com/srikanthlogic/PlayPulse/issues/265) | These are covered only indirectly (or via E2E), so refactors there are riskier than elsewhere. | Add unit suites module by module; trend `npm run test:coverage` (c8) per PR. |
| R4 leftovers (SAAS-LADDER): **C3 egress pool in production**, **C5 drift alerts to a human-read channel**, **G2 CORS narrowed** for authenticated surfaces | [#266](https://github.com/srikanthlogic/PlayPulse/issues/266) | R4 gate (30d breaker stale-serve <1%, flat p95) cannot be proven with the current single-egress, log-only alerter. | Land behind the R4 gate; G3 secrets ([#155](https://github.com/srikanthlogic/PlayPulse/issues/155)), G4 status page ([#153](https://github.com/srikanthlogic/PlayPulse/issues/153)) and F3 ETag ([#218](https://github.com/srikanthlogic/PlayPulse/issues/218)) already shipped. |
| `scripts/*` still use `console.*` for CLI output | — (by design) | Human-facing CLI tools; runtime code (`lib/`, `server.js`) is pino-only and grep-clean. Listed here so nobody "fixes" it blindly. | If scripts ever run as services, route them through `lib/logger.js` then. |

## Closed (2026-02-11 draft → resolved)

| Was | Resolved by |
| --- | --- |
| Privacy filter broken (`_userImage` typo let `userImage` through) | [#40](https://github.com/srikanthlogic/PlayPulse/pull/40) — identity fields stripped unless `?userdata=true` (`lib/reviewUtils.js`) |
| ESLint legacy (`.eslintrc`) config | Flat config `eslint.config.js`; `npx eslint .` is the CI gate |
| Tests could not run standalone; E2E via the old Postman runner | `npm test` = unit suites (`node --test`, module-mocked) + Bruno collections (`bruno/`); CI `validate.yml` runs both from a clean checkout |
| Ad-hoc `console.*` logging, no redaction | Pino structured JSON (`lib/logger.js`) with `REDACT_PATHS` censoring `authorization`/`x-api-key`/`cookie`; pinned by `test/logger.test.js` ([#259](https://github.com/srikanthlogic/PlayPulse/issues/259)) |
| Missing input validation | express-validator chains + `/v2` query whitelist (400 problem+json) + zod response validation (`lib/schemas.js`, `lib/fields.js`) |
| Inconsistent error shapes | RFC 9457 `application/problem+json` everywhere (`lib/errors.js`); v1 keeps its legacy shape behind `Deprecation`/`Sunset` |
| `npm audit` gate broken (retired registry endpoint under npm ≤10) | npm 11 installed before the audit step ([R0](v2-plan/SAAS-LADDER.md), [#203](https://github.com/srikanthlogic/PlayPulse/issues/203)) |
| `zod` < 4.6.6 (memory-exhaustion DoS advisory) | `zod ^4.6.7` (R0 status 2026-12-02) |
| 4xx logged at `error` level (false HIGH 5xx incidents) | 4xx at `warn`, 5xx at `error` ([#211](https://github.com/srikanthlogic/PlayPulse/issues/211)) |
| Node 22 base image | Node 26 base image ([#144](https://github.com/srikanthlogic/PlayPulse/issues/144), R0) |
| HTTP-client debt / native `fetch` question | No HTTP-client dependency in runtime deps; server calls go through SDKs (`@workos-inc/node`), `pg`, and the scraper. Scripts use native `fetch` (e.g. Horizon in `scripts/xlm-watch.mjs`). |
| Metrics-endpoint idea | Dropped. Health is `GET /v2/health` (operator) + `GET /status` (public, [#153](https://github.com/srikanthlogic/PlayPulse/issues/153)); no metrics library. |
| Hardcoded configuration | Env-driven (`server.js`, `lib/constants.js`); `.env.sample` placeholders enforced by test ([#155](https://github.com/srikanthlogic/PlayPulse/issues/155)) |
| Async/await "modernization" | Moot: route handlers deliberately use the uniform `.then(...)` pipeline (`toList` → validate → `res.json`); rewriting for style alone is churn, not debt |
| R0 gate itself | Green: audit-high exits 0, flat ESLint, standalone `npm test` (see `validate.yml`) |
