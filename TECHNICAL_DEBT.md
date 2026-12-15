# Technical debt — live index

**Last reconciled:** 2026-12-15 (0.0.4 self-serve pass — identity provisioning and signup abuse added to the open table; money-rail observability parked to 0.1.0; ladder R2/R3 status corrected).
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
| Signup is reachable but abuse-untested | #150 (signup slice in 0.0.4) | `SIGNUP_IP_DAILY_CAP` is the only control, it is undocumented, and it guards a funnel that production could not reach until now. R3 says money does not ship without abuse controls. | Land the network/email/org caps with audit rows and 429 recovery, and record the caps + evidence in the closing issue; CAPTCHA and device fingerprinting stay parked. |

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
