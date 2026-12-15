# Technical debt — live index

**Last reconciled:** 2026-12-15 (0.0.5 monorepo pass — release-credential ownership, artifact drift, repository-bound CLI gates and a credit-debit test flake added; 0.0.4 identity and money-rail rows unchanged).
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
| `scripts/*` still use `console.*` for CLI output | — (by design) | Human-facing CLI tools; runtime code (`lib/`, `server.js`) is pino-only and grep-clean. Listed here so nobody "fixes" it blindly. | If scripts ever run as services, route them through `lib/logger.js` then. |
| Production identity cannot be provisioned from CI | #293 | WorkOS production environments are read-only until production billing is active, and the API key + webhook signing secret are write-once Dashboard values. Two human steps stand between a merge and a working `/auth/login` in production, and neither is repeatable. | Decide billing vs sandbox (recorded in `v2-plan/SAAS-LADDER.md` R2), then encode the remaining steps as a checklist in `docs/deployment.html` with the exact failure each one prevents. |
| The money rail moves money with no health signal | 0.1.0 (parked money rail) | `lib/billing/xlmScheduler.js` ticks in-process; a dead rail (bad `HORIZON_URL`, unset `XLM_ADDRESS`, Horizon outage, a thrown tick) is invisible on `/v2/health` and `/status.json`. Customers can pay and not be credited without anyone noticing. | Publish last-tick/staleness/last-credit in `/v2/health`, a `Top-ups` status component, and one alert per failure transition. |
| Signup abuse beyond daily caps | #150 (parked) | Signup now has per-network, per-domain and per-org key-creation daily caps with hashed-Network audit rows and recoverable 429s. CAPTCHAs, device fingerprinting and payment-method gating remain parked with the wider #150 work. | Add those controls when traffic warrants them; keep the caps in `docs/auth.html` in sync with code. |
| npm publish credential has no owner or rotation path | #345 (§1) | `@playpulse/cli` publishes from the long-lived `NPM_TOKEN` repository secret, scoped to one human account. A lost or expired token fails the tag workflow after the tag exists; recovery is a patch release. | Record the owning account and a rotation date in `docs/deployment.html`; evaluate npm trusted publishing (OIDC) to retire the token. |
| Published skill can drift from the installed CLI | #345 (§2) | The CLI publishes to npm while the skill ships as a tag/release asset. Repository checks keep them consistent, but nothing compares an installed skill's `compatibility:` line with the `playpulse` binary an agent actually runs, and an untagged install follows `main`. | Smoke-test installed skill metadata against `npx @playpulse/cli@X.Y.Z --version`; document tag pinning as the reproducible path. |
| CLI parity/e2e gates depend on the repository layout | #345 (§3) | `parity.test.js` reads the generated OAS and `e2e.test.js` spawns `api/server.js`, so the published tarball is never exercised on its own. A packaging mistake that drops `src/` files would only surface after publish. | Add a `npm pack` + install-into-temp-dir smoke to `validate.yml` that runs `playpulse --version` and `health --json` against a local server. |
| Credit-debit assertion flakes under CI coverage load | #345 (§4) | On PR #344 (run 49517499962) the 200-with-`If-None-Match` test read balance 10 instead of 9 after a ~1s poll of an async `finish` listener; the same commit passed on rerun and passes locally. | Make the debit write awaitable in the test and keep the assertion, rather than skipping it. |
| `DEVELOP.md` describes the pre-monorepo toolchain | #345 (§5) | The linked development guide still lists `postman-to-openapi`, `morgan`, `swagger-ui-express`, an in-memory/Redis store, semistandard ESLint and the retired Postman collection runner that no longer exist. | Rewrite it as a short pointer to `AGENTS.md` plus local PostgreSQL setup, or delete it and update the README link. |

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
| Dependency majors: express 5, express-rate-limit 8, eslint 10 | [#263](https://github.com/srikanthlogic/PlayPulse/issues/263) via [#278](https://github.com/srikanthlogic/PlayPulse/pull/278) (0.0.2) — one gated bump at a time; req.query/IPv6-keygen/ESLint-10 behaviour diffs fixed at call sites |
| Split `lib/index.js` (838 lines) into `lib/routes/*.js` | [#264](https://github.com/srikanthlogic/PlayPulse/issues/264) via [#277](https://github.com/srikanthlogic/PlayPulse/pull/277) (0.0.2) — 135-line assembler, contract tests untouched, OAS semantically identical |
| Test-coverage gaps (no dedicated suites for 11 lib modules) | [#265](https://github.com/srikanthlogic/PlayPulse/issues/265) via [#276](https://github.com/srikanthlogic/PlayPulse/pull/276) (0.0.2) — suites added module by module; CI 70% line-coverage floor in `validate.yml` |
| R4 leftovers: C3 egress prod enablement, C5 drift-alert channel, G2 CORS narrowing | [#266](https://github.com/srikanthlogic/PlayPulse/issues/266) via [#279](https://github.com/srikanthlogic/PlayPulse/pull/279) (0.0.2) — `ALERT_WEBHOOK_URL` channel, authed-surface CORS narrowing, egress runbook; 30-day R4 gate still accruing |
| R0 gate itself | Green: audit-high exits 0, flat ESLint, standalone `npm test` (see `validate.yml`) |
