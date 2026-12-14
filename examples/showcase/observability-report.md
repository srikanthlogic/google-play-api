# Observability check — live probes

Generated: 2026-12-13T22:57:34.202Z. Base: https://gplayapiv2.fly.dev/v2.

| Probe | Result | Status | Latency | Evidence |
|---|---|---|---|---|
| GET /health?probe=true (no key) | ok | 200 | 507ms | cache hits/misses/stale 6/10/0, breaker closed, retries attempted 0 |
| acme-fintech-support GET /me/credits | ok | 200 | 378ms | balance 499976, plan scale, spentThisWeek 24 |
| acme-fintech-support GET /me/usage (default 30d by endpoint) | ok | 200 | 302ms | {"from":"2026-11-14","to":"2026-12-13","groupBy":"endpoint","rows":[{"bucket":"/v2/apps/com.phonepe.app","calls":4,"credits":4},{"bucket":"/v2/apps/com.phonepe. |
| brightcart-growth GET /me/credits | ok | 200 | 314ms | balance 499975, plan scale, spentThisWeek 25 |
| brightcart-growth GET /me/usage (default 30d by endpoint) | ok | 200 | 331ms | {"from":"2026-11-14","to":"2026-12-13","groupBy":"endpoint","rows":[{"bucket":"/v2/apps/com.flipkart.android","calls":1,"credits":1},{"bucket":"/v2/apps/com.fli |
| medipal-product GET /me/credits | ok | 200 | 340ms | balance 499997, plan scale, spentThisWeek 3 |
| medipal-product GET /me/usage (default 30d by endpoint) | ok | 200 | 343ms | {"from":"2026-11-14","to":"2026-12-13","groupBy":"endpoint","rows":[{"bucket":"/v2/apps/com.practo.fabric","calls":1,"credits":1},{"bucket":"/v2/apps/com.practo |
| invalid key GET /apps/com.phonepe.app | error (expected where noted) | 401 | 279ms | UNAUTHORIZED Malformed API key. Expected gpa_<prefix>_<secret>. |
| unknown query param → expect 400 | error (expected where noted) | 400 | 336ms | VALIDATION_ERROR Unknown query parameter(s): bogusparam (supported: fields, country, lang) |
| missing app → expect 404 | error (expected where noted) | 404 | 444ms | HTTP_404 App not found (404) |

## Telemetry from these probes

Attempts: 10; X-Credits-Charged headers sum to 2 (error probes advertise the would-be cost in this header but deduct 0 from the ledger — verified by balance before/after on an isolated 400 retest: unchanged); retries: 0.

## Gaps found (server-log correlation via `flyctl logs --app gplayapiv2 --no-tail`)

Evidence: 100 buffered log lines (~50 requests; each request logs twice —
one pino JSON line and one morgan combined line). Status counts in the
buffer: 200×50, 401×2, 400×2, 404×1 (our probes, identifiable by path).

1. **No request correlation.** Pino request lines carry only
   `{level, time, pid, hostname, url, baseUrl, params, statusCode, msg}` —
   no request-id, no latency/duration, no credits charged, no org or key
   identity, and the words "requestId" appear nowhere. Client telemetry
   (this run's telemetry.jsonl) therefore cannot be joined to server logs
   except approximately by timestamp + path + status. The morgan line adds
   client IP/status/bytes/UA but duplicates the pino line.
2. **No per-customer attribution in logs.** None of the demo org names
   (`acme-fintech-support`, `brightcart-growth`, `medipal-product`) or key
   prefixes appear in any log line. Per-customer truth lives only in the
   DB ledger, surfaced via `/v2/me/usage` (which worked well: per-org
   rollups matched balances exactly) — operators triaging "which customer
   hit this error" cannot answer from logs.
3. **`X-Credits-Charged` on errors advertises the would-be cost.**
   The 400 and 404 probes returned `X-Credits-Charged: 1`, so header-based
   telemetry sums to 2 — but an isolated retest showed the ledger balance
   unchanged (errors deduct 0, as documented). Agents summing headers
   will overcount error spend; the header should be 0/absent on errors,
   or docs should say it is the pre-validation cost.
4. **Tiny, fast-rotating log buffer.** 100 lines ≈ 50 requests on the
   verification instance; one 4-app benchmark (11 calls, 46s) already
   pushed earlier probe lines out of the buffer. Two machines also means
   health counters (`/v2/health`: cache/retry/breaker, `uptimeSec: 6`
   after a restart) are per-machine and reset on auto-stop — no aggregate
   view from outside.
5. **History cold-start (product gap, hit by the investigator agent).**
   Listing-history snapshots only accrue when an app is fetched through
   PlayPulse: a first `changes?since=` investigation returns empty even
   when the listing genuinely changed weeks ago. Rating-drop correlation
   needs a seeded baseline (weekly free 304 polling) before it can answer.
6. **Export privacy surface differs from paged reviews.** Paged reviews
   omit `userName` by default, but export rows included `userName` and
   `userImage` with no explicit opt-in flag in our call. Agents must strip
   identity fields themselves (the demo agents never write them out);
   worth an explicit docs callout.

Positives worth keeping: `/v2/me/credits` and `/v2/me/usage` are exact
and free; problem+json shapes were consistent across 401/400/404 probes;
`X-Export-Cap` advertised the 10,000-row cap before streaming; export
latency (p95 ≈ 14s for 10k rows) is visible client-side from headers +
timing alone.

