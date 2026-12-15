# v2 — the ladder from Play API to a self-serve SaaS

**Written:** 2026-12-02
**Status:** active plan — the only one. Supersedes the same-day draft `v2-plan/SAAS-CLIMB.md` (deleted: overlapping rung numbering). Complements `v2-plan/DEFICIENCIES.md` (evidence log) and `docs/roadmap.html` (public wording).

The product today is a read-only REST wrapper over Google Play metadata with good v2 bones — `/v2/` versioning, RFC 9457 errors, zod-validated responses, cache/coalescing/breaker/retry, honest pagination, NDJSON reviews export, health report. What it does not have is a business: no identity, no money, no operator surface, no proof that anyone but us can run it.

Each rung below has an exit criterion and the gate that proves it. A rung is done when the gate runs green on `v2dev` and the public docs describe the same behaviour. Nothing climbs on an agent's say-so.

## R0 — Debt floor (before any new surface)

| Item | Issue | Why it blocks |
| --- | --- | --- |
| `npm audit` gate in CI uses the retired `/-/npm/v1/security/audits/quick` endpoint | #203 | One registry call fails every workflow, so no rung can be proven green. Fix: install npm 11 before the audit step. |
| `zod` < 4.6.6 (high, memory exhaustion on oversized constrained collections) | — | The schema layer is the v2 contract; shipping a known DoS in it is not shippable. |
| 404 catchall logs at `error` level, so `gplay-ops-agent` files a HIGH 5xx incident for every 404 | #211 | The incident channel is a sensor we depend on; false HIGHs make it useless. Fix: log 4xx at `warn`, keep 5xx at `error`, and have the agent skip `statusCode`-less "Not Found". |
| `TECHNICAL_DEBT.md` last reconciled 2026-02-11 | — | Half of it is stale (ESLint is already flat, tests already run standalone). Rewrite as a table of open items pointing at issues. |
| Node 22 base image while `node:sqlite` needs 24 | #144 | M3 storage depends on it. |

**Status 2026-12-02:** npm 11 before audit, zod 4.6.7, qs ≥6.17 override, GraphQL-tools advisories cleared, 4xx logging fixed (#211), Node 26 base. `TECHNICAL_DEBT.md` rewrite still open.

**Gate:** `validate.yml` green from a clean checkout on both `dev` and `v2dev`, `npm audit --omit=dev --audit-level=high` exits 0 (=0 high/critical), and `gplayapiv2` has filed no HIGH 5xx incident for 7 days that a 4xx caused.

## R1 — Substrate: identity, credits, quota — **shipped 2026-12-02**

`D1` key auth · `E1` persistence · `D4` atomic ledger · `D3` key lifecycle (create/revoke; rotate next) · `D8` per-plan rpm · `E6` migrations from day one · `E4` structured usage rows.

Design as shipped: **PostgreSQL (Neon)** is the single engine — one dialect, so a statement proven in tests cannot fail on the real database, and a balance read as `SUM(delta)` under a transaction with a row lock holds across machines. `pg.Pool`, `?`→`$n` rewriting, AsyncLocalStorage-bound transactions, advisory-locked migrations in `lib/store/migrations/`. Append-only ledger with a partial unique index on `request_id` for idempotent grants/debits. `GPLAY_AUTH_MODE=optional` default so anonymous callers survive; operator CLI `scripts/apikey.mjs` (create/list/revoke/grant, plan key ceiling enforced) until a dashboard exists; `npm run db:migrate` for pre-deploy migration.

Tests run against a real PostgreSQL (`TEST_DATABASE_URL`, one schema per test, CI `postgres:17` service) rather than an emulator, because rollback and row-lock semantics are the thing being tested.

**Gate:** `npm test` green (232 unit + Bruno v1 + v2 contract); a 100-way concurrent debit burst cannot drive a balance negative; `recomputeBalance` equals the cached balance after every fixture; `/api/` unchanged; `/v2/healthz` never asks for a key; `/v2/readyz` degrades honestly when storage is off.

**Still open on this rung:** the Fly dev/prod apps run with `GPLAY_STORE=off` until `DATABASE_URL` and `GPLAY_IP_SALT` are set as app secrets; key rotation with a 24 h grace window; per-key IP allowlist.

## R2 — Accounts and self-serve keys — **climbed via WorkOS AuthKit; live gate pending re-verification**

Shipped: `D3` (create/list/revoke/rotate with a configurable grace window, per-key IP allowlist, plan key ceiling, `audit_events` trail) and `D9` (`/v2/me/credits`, `/v2/me/usage`, `/v2/me/keys`, free to read, org-scoped). `G2` (CORS: `X-API-Key` accepted in preflight, metering/cache headers exposed, no credentials with a wildcard origin, 10-minute preflight cache). Gate script: `npm run accept:r2`, run in CI on every PR — it drives a real server against a real database and asserts rotation, grace expiry, immediate revocation, allowlist refusal, and cross-org isolation.

`D2` signup shipped through **WorkOS AuthKit** (not the earlier Gmail magic-link plan): `/auth/login` redirects to hosted AuthKit, `/auth/callback` exchanges the code for a sealed session cookie, and just-in-time org provisioning on first login creates the free org and first-week credit grant behind a per-IP daily cap (`SIGNUP_IP_DAILY_CAP`, default 5; capped signups get a recoverable `429 SIGNUP_CAP_EXCEEDED` with support/docs links, and a branded HTML page for browser navigations). Deployments need `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, and `WORKOS_COOKIE_PASSWORD`; unconfigured deployments show a branded sign-in fallback page to browsers while API clients keep `503 WORKOS_NOT_CONFIGURED` problem+json. `D7` dashboard (balance, usage, key create/list) ships on top of that session. Machine auth stays API keys; the WorkOS session only unlocks `/v2/me/*` and the dashboard.

Still open on this rung: `E2` cache interface, the `E3` expired-key sweep (the
weekly refill already runs in-process via `lib/refillScheduler.js`,
`GPLAY_REFILL_SCHEDULER=off` for an external scheduler; the sweep lands in
0.0.4), and `E5` admin reads.

**Identity provisioning — status 2026-12-15 (#293):** the code path is complete
and the sandbox environment is fully wired (one API key, password + social
sign-in, both `gplayapiv2` and `gplayapidev` callbacks registered). The
**WorkOS production environment is read-only** — every write, including
`setUserlandApplicationRedirectUris`, is refused with *"Production billing is
not active for this team, so production environments are read-only"*. It also
holds no API key, no redirect URI and no enabled sign-in method. So production
signup is blocked on a **billing decision**, not on code: either activate
WorkOS production (then the key, redirect, sign-in methods and webhook are
provisionable) or run production on the sandbox environment until early access
ends. `.env.sample` and `docs/deployment.html` carry the exact steps.

Known cost to fix in R4: the auth middleware reads `api_keys` on every request, so revocation is instant but each call pays a database round trip. A ≤2 s positive-only cache keeps both promises; do not add a longer TTL.

Sessions must not become a second auth system: dashboard auth is cookie+session for humans, API keys stay the only machine credential. Signup without email verification invites key farms — WorkOS verifies email before a key is issued; abuse controls land in R3 with the money.

**Gate (partially met; production blocked on identity provisioning):** a new
user reaches a working key in under 2 minutes with no operator involvement; a
revoked key 401s within 5 s at the edge; usage rows reconcile exactly to ledger
debits for a 24 h window; dashboard shows the same numbers as
`/v2/me/credits`. The revoked-key and reconciliation checks hold under
`npm run accept:r2`. The signup leg is implemented but **not measurable in
production today**: `/auth/login` there answers the branded
`WORKOS_NOT_CONFIGURED` fallback because the WorkOS production environment is
read-only without billing (see above), and `gplayapiv2` — the only fully
configured deployment — is a verification instance. 0.0.4 adds
`npm run accept:signup`, which turns this gate into a number
(`signup_to_first_call_seconds`) instead of a manual claim.

## R3 — Money — **climbed on crypto, card rail deferred (2026-12-02)**

**Decision:** credits are bought with XLM sent straight to one `G`-address, one
text memo per invoice. No processor sits in the middle, so the fee is the
Stellar network fee (~0.00001 XLM) instead of 2.9 % + $0.30 on a card — which
matters when the product is sold in 1,000-credit increments. Stripe stays on the
list for subscriptions and invoices, not for top-ups.

Shipped: `POST /v2/me/topup` (free, idempotent for 15 min) and
`GET /v2/me/invoices` · `lib/billing/xlm.js` (stroops end to end, no floats) ·
migration 003 (`invoices`, unique memo-while-pending, unique tx hash) ·
`scripts/xlm-watch.mjs` (Horizon poll, memo→invoice match, credit once) ·
`scripts/xlm-invoice.mjs` (operator side) · `docs/billing.html` with the fee
comparison · 503 `TOPUPS_NOT_CONFIGURED` instead of a mystery 500 when
`XLM_ADDRESS` is absent.

Still open (**parked to 0.1.0**): the price per 1,000 credits is a constant
(`XLM_PER_1000_CREDITS`) rather than a feed — 0.1.0 validates it at boot and
makes it a single source of truth (`topupPricing()`) with stroop-exact
rounding; the settlement story is only half told — overpayment is credited once
and the excess is not recorded against the invoice, and underpayment has no
distinct state, both 0.1.0; USDC on Stellar is a one-line change plus a quote
feed.

**Scheduled, signal pending (0.1.0):** the watcher is scheduled.
`lib/billing/xlmScheduler.js` (D6a) ticks the reconciler in-process from
`server.js`, and `XLM_ADDRESS` + `HORIZON_URL` are the only knobs. What is
missing is not the schedule but the *signal*: 0.1.0 adds a `money` block to
`/v2/health` (last tick, staleness, last credit, bounded last error) and a
`Top-ups` component on `/status.json`, so a dead rail is visible instead of
silent.

**Gate (met on testnet 2026-12-02):** invoice → payment with the memo →
watcher credits 1,000 once → second run credits nothing (transaction hash
unique in the ledger) → invoice `paid` with `tx_hash` recorded. Production gate
is the same script against mainnet with `XLM_ADDRESS` set, plus a replayed
payment proving idempotence.

## R4 — Reliability at the scale the price implies

`C3` egress pool in production (per-endpoint block-rate already measured) · `C5` drift alerts wired to a channel a human reads · `G4` status page backed by `/v2/health` · `F3` ETag/conditional requests · `G2` CORS narrowed for authenticated surfaces · `G3` secret inventory + rotation runbook. (The SQLite concurrency line is retired: PostgreSQL is the only engine, so there is no single-volume SQLite driver left to prove.)

**0.0.2 update (#266):** C3 production enablement documented (`EGRESS_PROXY_URLS` secret + `/v2/health` verification; thresholds unchanged) · C5 generic `ALERT_WEBHOOK_URL` channel shipped alongside Telegram · G2 CORS narrowed on `/v2/me/*` + `/v2/admin/*` (same-origin or `CORS_ALLOWED_ORIGINS`). G4/F3/G3 shipped earlier; the 30-day gate below still accrues.

**Gate:** 30 days where the breaker's stale-serve rate stays under 1 % and p95 latency is flat; status page reflects a simulated upstream outage within 60 s; conditional requests return 304 and cost 0 credits.

## R5 — Distribution

`F5` TypeScript SDK generated from the zod schemas (single source of truth) · `F6` docs expansion (guides, pricing, quickstarts in three languages we actually speak) · `F7` changelog + deprecation policy with a date, not a vibe · `D10` watch webhooks on top of the history snapshots · `G5` legal positioning memo on scraping ToS risk · `G6` commercial terms and license note.

**0.0.5 update (#324–#334):** distribution now has three real surfaces from one tag, and two of them need no repository checkout.

- **`@playpulse/cli`** — published to npm from `.github/workflows/publish.yml` on a `v*` tag, with `install -g` and `npx` paths, stable exit codes, `--json`, atomic review exports, and a live smoke test after publish.
- **Customer Agent Skill** — `skills/playpulse/` (`SKILL.md` + endpoint/CLI references) installs with `npx skills add srikanthlogic/PlayPulse --skill playpulse`. It is a repository tag/release asset, never an npm package, and its `version`/`compatibility` are bumped in lockstep with the API and CLI.
- **Docs** — `/docs/cli.html` and `/docs/skill.html` join the developer guide and `llms.txt`, so the quickstart, credentials, costs and recovery rules are copy-pasteable without a DM.

Release policy: the CLI and skill ship only from the annotated release tag; `@playpulse/api` stays private; an existing npm version is never overwritten (fix forward with a patch). The publish workflow is rehearsable with `workflow_dispatch` + `dry_run=true`, which needs no `NPM_TOKEN`.

Remaining in R5: `F5` (SDK), `D10` (webhooks), `G5`/`G6` (legal and commercial terms). The gate still requires an external developer to integrate from docs alone and the SDK to typecheck against the live `/openapi.json`.

## What we deliberately do not build

- A general-purpose Play Store analytics product (rankings, keyword volume, ASO scoring). That is a different dataset, a different upstream risk, and a different buyer.
- Write endpoints or anything that mutates a Google account.
- A second database for the "later" story. One store interface, one engine at a time; Redis enters only when a second instance exists to need it.
- Auth for `/api/`. v1 is frozen with `Sunset: 16 Aug 2027`; adding identity there buys nothing and breaks existing consumers.

## Ordering rule

R0 before R1's PR merges. R2 and R3 can overlap (dashboard and checkout touch different tables) but R3 does not ship without abuse controls. R4 is continuous, not a phase — a rung is only "climbed" if the previous rung's gate is still green when the next one closes.
