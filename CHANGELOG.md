# Changelog

## PlayPulse v0.0.5 — customer skill & CLI (monorepo) (2026-12-15)

0.0.5 turns the repository into a npm-workspaces monorepo and ships two
customer artifacts from the same annotated tag as the API: a published CLI
(`@playpulse/cli@0.0.5`) and an installable Agent Skill
(`skills/playpulse/`). Every artifact is versioned in lockstep
(`npm run version:check`), the release workflow publishes and smoke-tests
the CLI, and the docs site gains copy-paste quickstarts for both. The runtime
`/v2/` contract is unchanged; `/api/` stays frozen behind
`Deprecation`/`Sunset`.

### API

- **No runtime API changes.** The `/v2/` contract, credit ledger, auth modes,
  error taxonomy and `/api/` legacy shape are unchanged in 0.0.5.
- **OpenAPI generation fixes (#329, [#341](https://github.com/srikanthlogic/PlayPulse/pull/341))** —
  the generated document now merges GET and POST on one path instead of
  dropping one, registers the `/apps/batch` request body
  (`BatchRequestSchema`) and its query parameters, and documents `/suggest`'s
  `q` parameter. This closed parity gaps the new CLI gate depends on; it was
  a documentation defect, not a behavior change.

### CLI

- **CLI foundation (#326, [#338](https://github.com/srikanthlogic/PlayPulse/pull/338))** —
  `playpulse` resolves keys in a fixed order (`--api-key` >
  `PLAYPULSE_API_KEY` > `GPLAY_API_KEY` > config), stores config atomically
  with mode `0600` in a `0700` directory, masks keys everywhere, sends exactly
  one request per command, generates an `Idempotency-Key` for POSTs, preserves
  `X-Request-Id`, and maps failures to stable exit codes (`0` success, `1`
  unexpected/404/unclassified, `2` usage/400/422, `3` auth/401/403,
  `4` credits/402, `5` rate limit/429, `6` network/upstream/408/502/503/504).
  Human and `--json` output are separated (diagnostics to stderr).
- **Read commands (#327, [#339](https://github.com/srikanthlogic/PlayPulse/pull/339))** —
  `apps get/search/suggest/similar/batch/permissions/datasafety/availability/history/changes`,
  `reviews` with filters and cursor, `reviews export` streaming NDJSON/CSV to
  stdout or an atomic file replace, `developers get/apps`, `categories`,
  `collections`, `lists`, `graphql`, and `health`. Flags map 1:1 to OpenAPI
  parameters and are validated locally before any network call; `--all`
  follows `nextToken` with progress on stderr.
- **Account commands (#328, [#340](https://github.com/srikanthlogic/PlayPulse/pull/340))** —
  `me credits`, `me usage --from/--to/--group-by`, `me keys list/create/revoke/rotate`,
  `me topup --credits`, and `me invoices`. XLM/stroop amounts stay exact
  strings end to end, created/rotated secrets are revealed once, `revoke`
  requires confirmation unless `--yes`, and `503 TOPUPS_NOT_CONFIGURED`,
  401/402/429 recoveries are rendered with the right exit code.
- **CLI test harness and gates (#329, [#341](https://github.com/srikanthlogic/PlayPulse/pull/341))** —
  unit suites plus `parity.test.js` (every registered route/param/body/enum
  compared to the generated OpenAPI) and `e2e.test.js` (real `api/server.js`
  on an ephemeral port, storage/auth off). `cli/` enforces a 70% line floor
  with c8; CI runs both after `generateoas`.

### Skill

- **Customer Agent Skill (#330, [#342](https://github.com/srikanthlogic/PlayPulse/pull/342))** —
  `skills/playpulse/SKILL.md` (trigger-rich description, credential/billing/
  recovery rules, request essentials, six task recipes, CLI quick reference,
  curl/GraphQL fallbacks) plus `references/endpoints.md` and
  `references/cli.md`. The skill is installed with
  `npx skills add srikanthlogic/PlayPulse --skill playpulse`, pins
  `version: 0.0.5` / `compatibility: playpulse >= 0.0.5`, and is validated by
  `npm run test:skill`: frontmatter and description keywords, version
  lockstep, the 500-line budget, relative links, CLI command/flag parity
  against `cli/src/registry.js`, coverage of every command in the CLI
  reference, no `/api/` call paths, and no real-looking keys.

### Monorepo and release tooling

- **Workspace scaffold (#324, [#336](https://github.com/srikanthlogic/PlayPulse/pull/336))** —
  `api/` (`@playpulse/api`, private), `cli/` (`@playpulse/cli`), and
  `skills/playpulse/` (`@playpulse/skill`) under root npm workspaces. Root
  keeps `docs/`, deploy/release configs, and proxy scripts with argument
  forwarding (`npm run apikey -- ...`).
- **Lockstep versioning (#325, [#337](https://github.com/srikanthlogic/PlayPulse/pull/337))** —
  root `package.json` is the single source of truth; `npm run version:bump -- X.Y.Z`
  updates the API, CLI, skill manifests, `SKILL.md` version/compatibility,
  lockfile and Docker labels, and `npm run version:check` fails on any drift
  (also a root `pretest` and CI gate).

### CI and publishing

- **Monorepo CI (#331, [#343](https://github.com/srikanthlogic/PlayPulse/pull/343))** —
  `validate.yml` is the reusable gate: install, lint, npm 11 audit, OAS,
  version/changelog freshness, Trivy, `accept:r2`, API tests/coverage, CLI
  tests/coverage + parity + e2e, skill tests, and `npm pack --dry-run`.
  `deploy.yml` calls it for `dev`/`main`; `deploy-v2dev.yml` runs the same
  gates before deploying `gplayapiv2`.
- **Tag-driven publish (#331, [#343](https://github.com/srikanthlogic/PlayPulse/pull/343))** —
  `publish.yml` triggers on `v*` tags: it verifies tag/version lockstep,
  publishes `@playpulse/cli` from the `NPM_TOKEN` repository secret only when
  the version is new, attaches the CLI tarball and skill source tarball to
  the GitHub release, and smoke-tests
  `npx @playpulse/cli@X.Y.Z --version`, `health --json`, and tagged skill
  discovery. `workflow_dispatch` with `dry_run=true` rehearses the path
  without npm credentials. `@playpulse/api` stays private and the skill is
  never an npm package.

### Docs

- **Customer CLI and skill guides (#332, [#344](https://github.com/srikanthlogic/PlayPulse/pull/344))** —
  new `/docs/cli.html` (install, config/env precedence, command reference,
  `--json`, exit codes/recovery, examples) and `/docs/skill.html` (install,
  REST/GraphQL/CLI routing, example prompts, credential/privacy rules), a
  CLI quickstart in `/docs/developers.html`, and updates to
  `/docs/index.html`, `/docs/llms.txt` and the README. Docs tests now check
  the install commands, env vars, exit codes, links, and CLI registry parity
  for these pages.
- **Docs truth-up (#333, [#346](https://github.com/srikanthlogic/PlayPulse/pull/346))** —
  `/docs/roadmap.html` marks 0.0.4 shipped and 0.0.5 active with its full
  issue list; `AGENTS.md` gains the 0.0.5 milestone table, monorepo layout and
  release steps; `README.md` drops the stale 0.0.2 release line and `/api/`
  quickstarts; `v2-plan/SAAS-LADDER.md` R5 records the shipped distribution;
  `TECHNICAL_DEBT.md` indexes the new release debt
  ([#345](https://github.com/srikanthlogic/PlayPulse/issues/345)).

### Release

- **Release v0.0.5 (#334)** — every artifact reports `0.0.5`; annotated tag
  `v0.0.5` publishes the CLI and attaches the skill asset; post-release
  checks are `npx @playpulse/cli@0.0.5 --version`,
  `playpulse health --json`, and installing the skill from the tag.

## PlayPulse v0.0.4 — self-serve in production (2026-12-15)

0.0.4 makes the 0.0.3 signup funnel truthful and operable in production:
a timed signup gate instead of a manual claim, an identity runbook with an
explicit production decision, the last E3 key-sweep leftover, a dashboard
first run that tells a new customer what to do next, and signup abuse caps.
The money rail (XLM price validation, invoice settlement, money-rail health)
is parked to 0.1.0.

### Added

- **Grace-expired key sweep (#314)** — boot + hourly sweep flips keys past
  their rotation grace window to `revoked`/`expired` in bounded batches with
  one audit row each and frees their plan key-ceiling slot; `GET /v2/me/keys`
  reports `status: "expired"` distinctly; `GPLAY_KEY_SWEEP=off` disables the
  in-process scheduler; migration `007_api_key_revoked_reason.sql`.
- **Signup acceptance gate (#312)** — `npm run accept:signup` drives a real
  server and database from identity to first metered call, asserts the
  ledger debit, and reports `signup_to_first_call_seconds` against the
  120-second budget. Supports a configured WorkOS environment and a labelled
  `local-cli` identity path.
- **Identity (WorkOS) runbook (#313)** — `docs/deployment.html` gains a
  per-app identity table, an explicit 2026-12-15 decision that production
  signup stays off in 0.0.4 (WorkOS production is read-only without billing),
  a numbered operator checklist to turn it on, a four-case triage ladder and
  rotation steps for cookie password, API key and webhook secret.
- **Dashboard first-run panel (#318)** — a new org sees the key action and
  copy-paste REST/GraphQL calls with the deployment origin, honest empty
  states for usage/invoices, and a dismissible one-time credit-charge note.
- **Signup abuse caps (#319)** — per-network (`SIGNUP_IP_DAILY_CAP`),
  per-email-domain (`SIGNUP_DOMAIN_DAILY_CAP`, hashed) and per-org daily key
  creation (`KEY_CREATE_DAILY_CAP`) caps with `Retry-After`, recovery links,
  and `audit_events` rows (`signup.cap_refused`, `key.create_cap_refused`),
  documented in `docs/auth.html` and `docs/deployment.html`.

### Changed

- **Docs truth-up II (#320)** — `v2-plan/SAAS-LADDER.md` R2/R3 record the
  WorkOS production reality and the in-process refill schedule, `docs/roadmap.html`
  marks 0.0.3 shipped and 0.0.4 active, `docs/index.html` names the current
  milestone, and `TECHNICAL_DEBT.md` indexes identity provisioning, parked
  money-rail observability and parked signup abuse work.

## PlayPulse v0.0.3 — customer journey (2026-12-14)

0.0.3 makes the path from first look to funded API key coherent and
self-serve: one PlayPulse voice ("Pulse of apps"), a branded dashboard, a
plans-first pricing page, recoverable signup/quota dead ends, key lifecycle
and XLM top-ups in the dashboard, customer docs that match the code, and
auth pinned and observable in every deployment. Every entry below is
traceable to its milestone issue/PR; live verification against `gplayapiv2`
is recorded on [#295](https://github.com/srikanthlogic/PlayPulse/issues/295).

### Added

- **Brand tagline "Pulse of apps" (#285)** — replaces the
  "Google Play sentiment API" subtitle across all docs pages, package/README,
  Docker labels, `llms.txt`, demo snapshots and generated changelog chrome;
  retires the pre-rebrand "Google Play API"/"GPlay API" titles on the operator
  console, GraphiQL and Swagger.
- **Branded dashboard (#286)** — `/dashboard` now uses the docs palette,
  PlayPulse header/subtitle, favicon, navigation and footer; the page is
  server-side gated so anonymous visitors see one branded sign-in state with
  no account-form flash.
- **Self-serve key lifecycle (#289)** — `DELETE /v2/me/keys/:prefix` and
  `POST /v2/me/keys/:prefix/rotate` (optional `graceHours` 0–168, default 24)
  with org scoping, audit events, plan ceiling enforcement and allowlist
  inheritance; the dashboard gains per-key Rotate/Revoke actions with a
  one-time rotated secret reveal.
- **Dashboard XLM top-up and invoices (#290)** — replaces the "not available
  yet" stub with a working invoice form (amount/address/memo with copy
  buttons and the exact-memo warning), invoice history, and an explicit
  `503 TOPUPS_NOT_CONFIGURED` notice when the rail is absent.
- **402 recovery links (#291)** — both `ANONYMOUS_QUOTA_EXHAUSTED` and
  `INSUFFICIENT_CREDITS` problems now name the signup/top-up path in prose
  and a structured `links` object (`signup`, `pricing`, `topup`, `dashboard`,
  `billing`).
- **Auth-state visibility and fail-closed boot checks (#294)** — `/v2/health`
  and `/status(.json)` report `auth.mode`, effective storage driver,
  `workosConfigured`/`adminConfigured` and whether auth is enforced; storage
  off and unenforced auth degrade the status view; `/v2/readyz` keeps HTTP
  200 with a loud storage-off warning; boot refuses invalid
  `GPLAY_AUTH_MODE`, short WorkOS cookie passwords (<32), short admin tokens
  (<16) and `required` auth without storage.
- **Per-app auth configuration runbook (#293)** — all `fly*.toml` configs pin
  `GPLAY_STORE`/`GPLAY_AUTH_MODE` (production/staging `required`, v2
  verification `optional`), `.env.sample` gains the `GPLAY_ADMIN_TOKEN`
  placeholder, and `docs/deployment.html` documents required Fly secrets
  plus the live verification checklist per app.

### Changed

- **Pricing page rebuilt around plans first (#287)** — Free/Pro/Scale table
  and one signup CTA above the fold; credit costs (including the previously
  missing GraphQL row), billing/402 contract, headers, anonymous access and
  status notes tucked into `<details>`; honest availability copy for
  operator-arranged Pro/Scale; XLM pricing decision deferred out of 0.0.3
  with the placeholder rate clearly labeled beta.
- **Signup funnel without raw 503 cliffs (#288)** — browsers visiting
  `/auth/login` or `/auth/callback` without WorkOS get a branded 503 fallback
  page (API clients keep `503 WORKOS_NOT_CONFIGURED` problem+json); the
  per-network signup-cap 429 now includes recovery links/support guidance and
  a branded HTML page for browsers; stale signup docs corrected.
- **Customer docs truth-up (#292)** — `/docs/endpoints.html` lists the full
  `/v2/me/*` surface and corrects `/v2/me/credits` to the current ISO-week
  spend; operator CLI table includes required `--org`/`--prefix` flags;
  `docs/billing.html` keeps the customer payment flow while the XLM rail
  runbook moves to `docs/deployment.html#xlm-topups`.
- **Dependency and CI hygiene (#247–#257, PR #300)** — merged Dependabot
  bumps (node 26-alpine image, graphql 17.1, actions cache 6 / login 4 /
  setup-node 7 / upload-artifact 7 / build-push 7, globals 17.15,
  npm-check-updates 23.1); cleared remaining advisories with
  `aquasecurity/trivy-action@0.35.0` and npm overrides (`npm audit` clean).

## PlayPulse v0.0.2 — operability & trust (2026-12-14)

0.0.2 makes what is already live observable and honest, and folds in the
late scraper-param exposure (#280). Every entry below is traceable to the
milestone issue that shipped it; live verification against `gplayapiv2` is
recorded on [#262](https://github.com/srikanthlogic/PlayPulse/issues/262) at
deploy time.

### Added

- **Public status page (#153)** — `GET /status` and `GET /status.json` render
  the same live upstream probe the operator console uses: overall status,
  API + upstream-scraper components, an optional `STATUS_INCIDENT` note.
  200 operational / 503 degraded; probe memoised 15 s so the page cannot
  become an upstream load generator. Mounted before auth/metering.
- **History cold-start seeding (#258)** — the first `history`/`changes` read
  for an app+locale with no snapshots seeds one baseline through the shared
  resilience path; v2 responses now carry `coverage`
  (`baselineAt`/`snapshots`/`firstObservation`/`lastObservation`) so
  "never observed" is distinguishable from "observed, unchanged".
  `?seed=false` opts out. Bulk backfill: `npm run history:seed`.
- **Secrets inventory & rotation runbook (#155)** — every Fly secret in
  `docs/deployment.html` with cadence, blast radius and per-class recipes.
  Verified end-to-end by rotating `GPLAY_IP_SALT` on staging `gplayapidev`
  (digest changed; `/healthz` + `/v2/readyz` green after the roll).
- **Log retention decision + triage runbook (#259)** — Fly Log Shipper →
  Axiom, 30-day retention, $0/month at current volume; APL queries by
  `requestId`/`orgId`/`keyId`/`statusCode`/`upstreamMs`. Redaction pinned by
  `test/logger.test.js`; the synthetic-504 live check is operator-only until
  the sink account exists.
- **Generic drift-alert webhook (#266)** — critical integrity events
  (schema drift, breaker open) now POST as JSON to `ALERT_WEBHOOK_URL`
  (any incoming-webhook channel a human reads) alongside the legacy
  Telegram channel, under the same one-alert-per-kind throttle.
- **Egress pool production runbook (#266)** — `EGRESS_PROXY_URLS`
  enablement documented end-to-end (Fly secret, `/v2/health` verification
  of `proxyEnabled`/`blockRate`); decision thresholds unchanged.
- **Dedicated unit suites + coverage gate (#265)** — module-by-module suites
  for previously indirect-only code (`apiKeyGen`, `plans`, `reviewUtils`,
  `health`, `gplayClient`, `provision`, `refillScheduler`, `workosRoutes`,
  GraphQL cost/depth/IDE, `store/postgres`, ETag middleware); CI fails below
  a 70% line-coverage floor (76.8% at release).
- **Scraper 1.6 search params (#280)** — `price` filter (`all|free|paid`)
  on REST + cursor search and GraphQL `search(price:)`; `fullDetail` on
  list/developer/similar/search (REST + GraphQL), typed booleans only;
  suggest now forwards `country`/`lang`. Cursor `fullDetail` remains
  accepted-but-stripped upstream (iterators don't support it).

### Changed

- **Admin health agrees with the breaker (#229)** — `/v2/admin/health`
  reports `degraded` whenever the upstream breaker is open, even when the
  live probe (which bypasses the breaker) succeeds. `status` and
  `breaker.state` can no longer disagree.
- **Admin console usage drilldown (#229)** — opening an org renders a per-day
  calls/credits panel from `GET /v2/admin/usage?org=…&groupBy=day`.
- **HTTP 0.0.x release line documented (#261)** — roadmap rewritten around
  the shipped SaaS rungs (R0–R3) with 0.0.2 active; deployment env table
  completed for the since-0.0.1 vars (XLM, WorkOS, refill scheduler, log
  drain) plus the Neon backup/restore procedure; `generatechangelog
  --check` wired into both CI gates.
- **`TECHNICAL_DEBT.md` is a live index (#260)** — open debt links to live
  issues (#263–#266); closed rows keep their resolving issue/commit. The
  2026-02-11 prose draft is superseded.
- **CORS narrowed on authenticated surfaces (#266)** — `/v2/me/*` and
  `/v2/admin/*` reflect only same-origin or `CORS_ALLOWED_ORIGINS` origins;
  the public surface (incl. `/v2/graphql`) keeps the wildcard. Non-browser
  callers and bearer auth are unaffected.
- **Dependency majors (#263)** — express 5.3, express-rate-limit 8.7,
  eslint 10 (one gated bump at a time). Behaviour diffs fixed at the call
  sites: Express 5 `req.query` getter (normalized query materialized in the
  defaults middleware), rate-limit v8 IPv6 key generation
  (`ipKeyGenerator`), ESLint 10 dead-assignment findings. Four unused ESLint
  plugins removed (none were referenced by the flat config).
- **`lib/index.js` split (#264)** — 838-line router monolith is now a
  135-line assembler over per-resource routers in `lib/routes/`; paths,
  validation order, dual-mount behaviour and problem+json output unchanged
  (generated OpenAPI verified semantically identical).

### Fixed

- **Duplicate history/changes routes (#258)** — `/apps/:appId/history` and
  `/changes` were registered twice, so the legacy handler shadowed the
  schema-validated v2 one and `/v2` answered `{ results }`.
- **Usage `org` selector fails closed (#229)** — a repeated/structured
  `?org` (array/object) previously fell through to aggregate mode and
  returned every org's rows; it now answers 400 `INVALID_ORG`.

---

## PlayPulse v0.0.1 — first AGPL release (fresh version cycle)

- **Rebrand:** `google-play-api` is now **PlayPulse** (Google Play
  sentiment API). The GitHub repository is renamed to
  `srikanthlogic/PlayPulse` (old URLs redirect); deployment artifacts move
  to `ghcr.io/srikanthlogic/playpulse`. Fly app names and the `/v2/` API
  surface are unchanged.
- **License changed MIT → AGPL-3.0-only** (`LICENSE`, `package.json`
  `AGPL-3.0-only`). Upstream MIT notices are preserved in `NOTICE`. The
  final MIT release is **v1.6.1** (frozen branch `google-play-api-mit`) and
  remains available under MIT.
- **Distribution:** npm publishing dropped (`"private": true`; the
  npm-publish workflows are removed). Releases ship as Docker/GHCR images
  deployed to Fly.io.
- The site redesign, PlayPulse branding and agent-first documentation
  (`/llms.txt`) shipped in the v1.6.1 line; this release resets the
  version numbering to a fresh 0.x cycle under the new license.

---

## Pre-PlayPulse history (google-play-api, MIT)

## [Unreleased] — v2 SaaS foundation

### Added
- **Changelog page (#159)**: `docs/changelog.html` is now generated from this
  file by `scripts/generate-changelog.mjs` (run it after editing; `--check`
  fails CI on a stale page), linked from the docs footer/index. The page
  also codifies the versioning + deprecation policy: `/v2/` is SemVer,
  `/api/` is frozen behind `Deprecation`/`Sunset` headers (16 Aug 2027).
- **Free self-signup via WorkOS AuthKit** (not configured ⇒ `503
  WORKOS_NOT_CONFIGURED`, API surface unaffected): `/auth/login` +
  `/auth/callback` sealed-session flow, `/dashboard` (balance, usage, key
  create/list), just-in-time org provisioning at first login with the first
  weekly grant, per-IP provisioning caps, and a signature-verified
  `/webhooks/workos` lifecycle endpoint (user deletion / last-member removal
  suspends the org's keys). Dashboard sessions authenticate `/v2/me/*` only —
  never `/v2/admin`, and API keys never open the dashboard.
- **Weekly credits**: free plan now grants 5,000 credits every ISO week
  (accumulating, balance cap 20,000, truncated grants recorded in the ledger
  note). `scripts/weekly-refill.mjs` + in-process scheduler
  (`GPLAY_REFILL_SCHEDULER=off` disables); `GET /v2/me/credits` reports
  `weeklyCredits`/`balanceCap`/`spentThisWeek` (replaces the monthly fields).
- **Admin governance**: `GET /v2/admin/overview` (signups, active orgs/keys,
  granted-vs-burned 7d/30d, anon spend, top orgs/endpoints, low balances),
  idempotent campaign grants via `POST /v2/admin/orgs/bulk-credits`, and
  `GET /v2/admin/usage.csv`. Credit adjustments are clamped at zero balance.
- **`POST /v2/me/keys`** — create an API key for your org (secret shown once,
  plan ceiling enforced, audited).
- **`/llms.txt`** agent guide (auth, credit costs, error recovery, quickstart).
- **Security hardening**: HSTS + Permissions-Policy, hash-based CSP on
  `/admin` and `/dashboard`, 256kb body limits, pino header redaction,
  fail-closed `GPLAY_IP_SALT` at boot when storage is enabled, 304 responses
  cost 0 credits, and GraphQL charging per expensive root field
  (`max(2, count)`, cap 20/query) instead of a flat per-query price.
- **Self-service reads** under `/v2/me/` (API key required, scoped to
  `req.auth.orgId`): `GET /v2/me/credits` (balance, plan allowance, month
  spend, active key count), `GET /v2/me/usage` (rollups by endpoint/day/key,
  default last 30 days) and `GET /v2/me/keys` (prefix + last four only, never
  the hash or secret). Usage ranges over 366 days return
  `400 about:blank#INVALID_RANGE`.
- **GraphQL endpoint** at `POST /v2/graphql` (GraphiQL IDE served to browsers on GET)
  - Full read parity with the v2 REST surface: `app`, `apps` (batch as an
    `AppOk | AppError` union), `search`/`developerApps` (cursor pages),
    `list`, `similar`, `reviews` (with the REST `userdata`/`replies`
    privacy rules), `developer`, `suggest`, `dataSafety`, `permissions`,
    `availability`, `categories`, `collections`
  - Resolvers share the REST resilience stack (cache → retry → timeout →
    breaker) via the extracted `lib/gplayClient.js`, and reuse the zod
    contract validators for upstream-integrity monitoring
  - Error contract mirrors RFC 9457: errors carry
    `extensions.{httpStatus, code, type, retryAfter}`; 5xx messages redacted
  - Query depth limit (default 10, `GRAPHQL_MAX_DEPTH`) rejects over-deep
    documents with HTTP 400 before execution
  - Rate limited with the same limiter as `/api/`; CORS allows POST
- Docs microsite page `docs/graphql.html` (nav link on every page) plus
  GraphQL sections on the errors and throttling pages and a README section
- Bruno `GraphQL` folder in the unit collection covering every GraphQL
  query (app, batch-adjacent lists, search, list, similar, reviews privacy,
  developer, developer apps cursor page, suggest, data safety, permissions,
  availability, categories) plus depth limit, error contract and the
  GraphiQL page
- `test/graphql.test.js`: 29 node:test cases over the endpoint (schema shape,
  pagination, privacy rules, error taxonomy, depth limit, IDE)

### Fixed
- **WorkOS webhook verification** now implements WorkOS's actual signing
  scheme (`WorkOS-Signature: t=<epoch-ms>,v1=<hex>`, hex HMAC-SHA256 over
  `<t>.<rawBody>` keyed with the secret as-is) instead of Svix-style headers;
  real WorkOS deliveries previously failed signature checks with 401.

### Changed
- **Scraper 1.6 spec expansion (#232):** the 1.1→1.6 scraper delta is now part
  of the documented contract. Zod schemas declare the new fields (optional +
  passthrough): App `summaryHTML`/`recentChangesHTML`/`offersIAP`/`developerId`,
  Review `scoreText`, Permission `permission`/`group`, DataSafety
  `securityPractices[].descriptionHTML`. `?fields=` accepts the HTML twins
  (previously 400 despite being in payloads). New inputs: reviews `score`
  (1–5) and `device` server-side filters on REST, the NDJSON/CSV export, and
  GraphQL (`score`, `device: ReviewDevice`); permissions `?short=true`
  returns unique permission-name strings (route no longer spreads raw
  `req.query`; unknown params on `/v2` permissions now 400 like every other
  route). GraphQL `App`/`Review`/`Permission` types gained the matching
  fields. Reviews CSV export now emits `scoreText`, `url`, and the real
  `version` field (was the always-empty `appVersion`). The export endpoint
  now honors its validated `sort` param (previously ignored), and the
  OpenAPI permissions 200 response is a `oneOf` covering both the entry list
  and the `short=true` string list. Additive only.
- **Scraper refresh:** `@mradex77/google-play-scraper` 1.1.0 → 1.6.0 (latest
  published). Re-evaluated against the original `google-play-scraper` 10.1.4:
  the fork is kept — it provides `apps`, `availability`, `searchIterator` /
  `developerIterator` and camelCase `dataSafety` that this API calls and the
  original lacks, ships typed errors and zod-validated parsing, and carries
  only two runtime deps (`lru-cache`, `zod`) with 0 audit vulnerabilities.
  1.2–1.6 adds search continuation/exact-match fixes, reviews server-side
  filters, permission groups, HTML markup twins for summary/description, and
  `scoreText`/`url` on reviews. No endpoint or schema changes required.
- `lib/index.js`: the resilience-wrapped `gplay` proxy moved to
  `lib/gplayClient.js` (shared with the GraphQL resolvers); review
  post-processing moved to `lib/reviewUtils.js`; `PERMISSION_TYPE_NAMES`
  moved to `lib/constants.js` — no behavioral change to REST

### Added — v2 SaaS substrate (E1: PostgreSQL/Neon)
- API-key authentication for `/v2/`: `Authorization: Bearer gpa_<prefix>_<secret>` or `X-API-Key`, controlled by `GPLAY_AUTH_MODE` (`off`, `optional`, `required`).
- Credit ledger with atomic deduction per successful request, RFC 9457 `402 insufficient-credits` responses, and `X-Credits-*` response headers.
- Per-plan quotas: free (10 req/min, 1,000 credits/month, 2 keys), pro (60 req/min, 50,000 credits/month, 10 keys), scale (300 req/min, 500,000 credits/month, 50 keys).
- `scripts/apikey.mjs` operator CLI with `create`, `list`, `revoke` and `grant`.
- Docs pages for [Auth & API keys](docs/auth.html) and [Pricing & credits](docs/pricing.html), linked from every docs page nav.
### Notes
- `/api/` (v1) is unchanged: no keys, no credits, same legacy response shape.

## [1.6.1] - 2026-02-11

### Fixed
- **Privacy bug**: `userImage` field was not being properly filtered when `userdata=false` query parameter was used in reviews endpoint. Changed `_userImage` to `userImage` in `lib/index.js` destructuring pattern (line 198).
- **Test runner**: Modified `test.js` to automatically start and stop the server before/after running Newman tests, eliminating `ECONNREFUSED` errors.

### Changed
- **DataSafety tests**: Updated Postman collection tests to handle current Google Play Store data format where Wikipedia app now returns empty `privacyPolicyUrl` and `securityPractices` arrays.

### Tests
- All 99 assertions now passing (28 in GPlayAPIUnitTests + 71 in GooglePlayAPI collection)
- Fixed 3 privacy-related test failures
- Fixed 2 DataSafety test failures (Wikipedia app data changes)

## [1.6.0] - 2025-12-02

### Added
- Rate limiting middleware (`express-rate-limit@^7.4.1`) applied to all endpoints
  - Configurable via environment variables (`RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX_REQUESTS`, `RATE_LIMIT_SKIP_SUCCESSFUL_REQUESTS`, `RATE_LIMIT_SKIP_FAILED_REQUESTS`)
  - Default: 100 requests per IP every 15 minutes (900000 ms)
  - Memory store (upgradable to Redis)
  - Standard headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`
  - Custom 429 handler with `Retry-After` header and detailed JSON error message
- Environment variables added to `.env.sample`
- Comprehensive rate limiting documentation in `README.md`
- CORS middleware (`cors@^2.8.5`) with `origin: '*'` for public API access
- Proper preflight OPTIONS handling (`optionsSuccessStatus: 204`)
- Security headers middleware (X-Content-Type-Options, X-Frame-Options: DENY, etc.)
- Body parsers: `Express.json()` and `Express.urlencoded()` with 10MB limits
- Global 404 handler and error handler middleware

### Changed
- Updated `google-play-scraper` to `^10.1.2` (fixes 400 Bad Request errors from Google Play)
- Updated `express` to `^4.22.1`, `morgan` to `^1.10.1`, `eslint-plugin-import` to `^2.32.0`, `npm-check-updates` to `^17.1.18`
- Fixed JSON static imports in `server.js` and `test.js` for Node.js v22 compatibility using `fs.readFileSync`
- Updated test script flag removal
- Bumped project version to `1.6.0` (minor release: dependency updates and bug fixes)
- Updated Dockerfile label to `1.6.0`
- Removed duplicate `app.use` for static OpenAPI and Swagger UI routes
- Moved conditional `morgan` logging middleware earlier (after CORS/security)
- Updated `app.listen` callback to arrow function with template literal log

### Fixed
- Google Play API Response code 400 (Bad Request) errors by updating scraper
- Test suite execution failures due to ESM JSON import syntax

### Security
- Ran `npm audit fix` (reduced from 10 to 4 vulnerabilities in devDependencies)
- Remaining: newman-related (moderate/high); recommend `npm audit fix --force` if breaking changes acceptable

### Tests
- Executed full Postman test suite (GooglePlayAPI and GPlayAPIUnitTests)
- 83 requests, 99 assertions, 2 minor failures (datasafety for Wikipedia app)
- HTML reports generated via newman-reporter-htmlextra

### Build
- Docker image built successfully: `google-play-api:1.6.0`

### Notes
- Rate limiting positioned after CORS, before body parsers and security headers for seamless integration
- Compatible with existing error handling and middleware stack