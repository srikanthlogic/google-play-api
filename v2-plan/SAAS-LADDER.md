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

## R2 — Accounts and self-serve keys — **half climbed (2026-12-02)**

Shipped: `D3` (create/list/revoke/rotate with a configurable grace window, per-key IP allowlist, plan key ceiling, `audit_events` trail) and `D9` (`/v2/me/credits`, `/v2/me/usage`, `/v2/me/keys`, free to read, org-scoped). `G2` (CORS: `X-API-Key` accepted in preflight, metering/cache headers exposed, no credentials with a wildcard origin, 10-minute preflight cache). Gate script: `npm run accept:r2`, run in CI on every PR — it drives a real server against a real database and asserts rotation, grace expiry, immediate revocation, allowlist refusal, and cross-org isolation.

Open: `D2` signup (needs an email transport decision — SMTP env vars vs magic link through an existing provider; without one, signup cannot verify and key farms open), `D7` dashboard (needs `D2` sessions to be honest), `E2` cache interface, `E3` expired-key sweep and a scheduler for the monthly refill (the refill itself ships as `npm run refill`, idempotent per org per month via a `monthly:<org>:<YYYY-MM>` ledger id), `E5` admin reads.

Known cost to fix in R4: the auth middleware reads `api_keys` on every request, so revocation is instant but each call pays a database round trip. A ≤2 s positive-only cache keeps both promises; do not add a longer TTL.

Sessions must not become a second auth system: dashboard auth is cookie+session for humans, API keys stay the only machine credential. Signup without email verification invites key farms — verify before a key is issued; abuse controls land in R3 with the money.

**Gate (not yet met):** a new user reaches a working key in under 2 minutes with no operator involvement; a revoked key 401s within 5 s at the edge; usage rows reconcile exactly to ledger debits for a 24 h window; dashboard shows the same numbers as `/v2/me/credits`. Today only the middle two hold.

## R3 — Money — **crypto first, cards when they earn their fee**

Shipped 2026-12-02: `D6a` XLM top-ups on Stellar. One receiving account, one
memo per invoice, stroops end to end (no float decides whether a customer is
credited), `POST /v2/me/topup` free for the customer at zero balance,
`GET /v2/me/invoices`, and a watcher whose idempotency is the ledger's unique
`xlm:<tx>` request id. A deployment without `XLM_ADDRESS` answers
`503 about:blank#TOPUPS_NOT_CONFIGURED` instead of a mystery 500.

Why not Stripe first: a $5 top-up costs 2.9 % + $0.30 on a card and ~nothing on
Stellar, and we have no merchant entity to invoice from yet. Stripe (`D6`)
stays queued behind the trigger — monthly subscriptions, or a customer who
cannot hold XLM — not behind a date.

**Open in R3:** live price feed for XLM/credits (today a configured number) ·
receipt email on credit (needs the Gmail transport) · refund runbook in XLM ·
`D11` abuse controls (key sharing, card-less signup farming) · `D12` audit rows
for money events, not just key events.

**Gate:** a payment with the invoice memo credits exactly once and a replayed
watcher run credits nothing (proven on Stellar testnet 2026-12-02, tx
`6349f6f2…`); a payment with no memo or the wrong memo credits nothing and is
visible in the watcher summary; an underpaid invoice is recorded as `short`
and credited when the remainder lands; the public pricing page and
`lib/plans.js` agree row for row.

## R4 — Reliability at the scale the price implies

`C3` egress pool in production (per-endpoint block-rate already measured) · `C5` drift alerts wired to a channel a human reads · `G4` status page backed by `/v2/health` · `F3` ETag/conditional requests · `G2` CORS narrowed for authenticated surfaces · `G3` secret inventory + rotation runbook · concurrency proof for the SQLite driver under Fly's single-volume constraint.

**Gate:** 30 days where the breaker's stale-serve rate stays under 1 % and p95 latency is flat; status page reflects a simulated upstream outage within 60 s; conditional requests return 304 and cost 0 credits.

## R5 — Distribution

`F5` TypeScript SDK generated from the zod schemas (single source of truth) · `F6` docs expansion (guides, pricing, quickstarts in three languages we actually speak) · `F7` changelog + deprecation policy with a date, not a vibe · `D10` watch webhooks on top of the history snapshots · `G5` legal positioning memo on scraping ToS risk · `G6` commercial terms and license note.

**Gate:** an external developer integrates from docs alone (no DM to us) and files no more than one support question; the SDK typechecks against the live `/openapi.json` in CI; every breaking change has a sunset header 12 months out.

## What we deliberately do not build

- A general-purpose Play Store analytics product (rankings, keyword volume, ASO scoring). That is a different dataset, a different upstream risk, and a different buyer.
- Write endpoints or anything that mutates a Google account.
- A second database for the "later" story. One store interface, one engine at a time; Redis enters only when a second instance exists to need it.
- Auth for `/api/`. v1 is frozen with `Sunset: 16 Aug 2027`; adding identity there buys nothing and breaks existing consumers.

## Ordering rule

R0 before R1's PR merges. R2 and R3 can overlap (dashboard and checkout touch different tables) but R3 does not ship without abuse controls. R4 is continuous, not a phase — a rung is only "climbed" if the previous rung's gate is still green when the next one closes.
