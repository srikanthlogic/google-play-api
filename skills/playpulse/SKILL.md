---
name: playpulse
description: Use PlayPulse for Google Play app data — app details, listings and metadata, star ratings, user reviews, permissions, data safety, availability, search suggestions, charts, developer catalogs, and rating/metadata change history. Reach for it when you need to find an app, read recent or unhappy reviews, export reviews for sentiment analysis, benchmark competitors, investigate a rating drop, or watch an app over time. Works through the REST /v2 API, GraphQL, or the playpulse CLI.
version: 0.0.5
compatibility: playpulse >= 0.0.5
license: AGPL-3.0-only
---

# PlayPulse — Google Play data for agents

PlayPulse turns public Google Play data into structured JSON: app listings,
ratings, reviews, permissions, data-safety labels, availability and change
history. The API returns review **text**; sentiment scoring is your job, not
the API's.

Canonical sources of truth:

- Machine-readable contract: <https://gplayapiv2.fly.dev/openapi.json>
- Agent guide: <https://gplayapiv2.fly.dev/llms.txt>
- Human docs: <https://gplayapiv2.fly.dev/docs/>
- Dashboard (humans only): <https://gplayapiv2.fly.dev/dashboard>

## Pick a surface

| Surface | Use it when |
| --- | --- |
| REST `/v2` | Default. Simple reads, streaming exports, conditional polling. |
| GraphQL `/v2/graphql` | One request needs several related reads (app + reviews + similar). |
| `playpulse` CLI | A shell/agent can install Node tooling; it handles auth, retries, and output modes. |

Never build new work against `/api/` — that mount is frozen, deprecated, and
uses the legacy error shape.

## Credentials

- Send `Authorization: Bearer $PLAYPULSE_API_KEY` (or `X-API-Key`). The CLI
  reads `PLAYPULSE_API_KEY`, then the legacy alias `GPLAY_API_KEY`, then
  `--api-key`, then its config file. Flag wins over environment.
- Never print, log, or commit a key. The CLI masks keys in output; the server
  stores only a scrypt hash of the secret.
- A human creates the first key in the dashboard (sign up at `/auth/login`).
  The full secret is shown exactly once.
- Rotate without downtime: `POST /v2/me/keys/{prefix}/rotate` issues a
  replacement and keeps the old key working for a grace window (default 24h,
  `graceHours` 0-168). Revoke with `DELETE /v2/me/keys/{prefix}`.
- Anonymous callers get 100 credits/day per IP. That pool is tiny; if the task
  is more than a couple of calls, ask the human for a key.
- Missing or rejected key (`401 UNAUTHORIZED`, `403 KEY_REVOKED`): stop and
  report. Do not loop on auth failures.

## Cost, rate limits, and recovery

Every response carries `X-Credits-Charged` with the amount actually deducted
(`0` on errors and `304`). Errors are never charged. Every response also
carries `X-Request-Id`, echoed in problem bodies as `requestId`.

- 1 credit: app details, search, suggest, similar, permissions, data safety,
  one reviews page, availability, lists, developer apps.
- Batch: 1 credit per requested app (max 20 ids per call).
- Reviews export: 5 credits flat, however much you stream.
- GraphQL: `max(2, expensive root fields)`; each aliased `app(...)` counts
  separately, capped at 20 per query.
- Free (0): `/v2/me/*`, history, changes, categories, collections, health.
- `304 Not Modified` is free.

Plans: Free 5,000 credits/week (cap 20,000), 10 req/min, 2 keys; Pro
50,000/week, 60/min, 10 keys; Scale 500,000/week, 300/min, 50 keys. See
<https://gplayapiv2.fly.dev/docs/pricing.html>.

All errors are RFC 9457 `application/problem+json` with
`{type, title, status, detail, code?, retryAfter?, requestId?, links?}`.

| Status and code | What to do |
| --- | --- |
| `400 VALIDATION_ERROR` | Fix the request against `/openapi.json`. Unknown query params and unknown `fields` names are 400s. Do not retry unchanged. |
| `401 UNAUTHORIZED` | Stop. Check the key env var; a human can create or rotate a key. |
| `402 INSUFFICIENT_CREDITS` | Stop and report the balance from `GET /v2/me/credits`. Point the human at `links.topup`, `links.dashboard`, `links.billing`. Do not retry until funded. |
| `402 ANONYMOUS_QUOTA_EXHAUSTED` | Stop. The body links `signup` and `pricing`; tell the human to create a free account or supply a key. |
| `403 KEY_REVOKED` | Stop. Create a new key from the dashboard or `POST /v2/me/keys`. |
| `404` | App not found or not in this storefront. Try another `country=` if the task is localization-related; otherwise report not-found. |
| `429 RATE_LIMITED` | Wait `Retry-After` seconds, then retry with backoff. |
| `504 UPSTREAM_TIMEOUT` | Wait `Retry-After`, use bounded exponential backoff, then report. |
| `503 TOPUPS_NOT_CONFIGURED` | The deployment has no XLM receiving account. Report; do not retry. |

Safe retries: send `Idempotency-Key` on `POST` (`/apps/batch`, `/me/keys`,
`/me/keys/{prefix}/rotate`, `/me/topup`). A retried request is charged once.
The CLI always adds one to `POST` unless you supply it.

Conditional reads: send `If-None-Match` with the returned strong `ETag`.
A `304` is empty and free — the correct way to poll.

## Request rules that prevent 400s and wasted credits

- **Localize explicitly** when the task mentions a storefront: `country`
  (ISO 3166-1 alpha-2, default `US`) and `lang` (ISO 639-1/BCP-47, default
  `en`). Invalid values are 400 on `/v2/`.
- **Project** with `?fields=title,score,url` on app details. Unknown fields are
  400 with the whitelist. Projection saves bandwidth only — the server still
  fetches the upstream payload, so it does not save a credit.
- **Reviews privacy defaults**: `userName`/`userImage` are omitted unless
  `userdata=true`; developer replies are omitted unless `replies=true`. Do not
  request them without a clear need.
- **Paginate with cursors**, not offsets: `pageSize` + `cursor` for
  `/apps/search` and `/developers/{devId}/apps`; `nextToken` in the response
  goes back as `cursor=`. Reviews use `nextPaginationToken`.
- **Batch** up to 20 app ids in one `POST /apps/batch` call
  (`{"appIds": [...], "concurrency": 1-20}`). Read per-app `status` — partial
  failures are normal and do not fail the request.
- **Export, don't page-loop**, for bulk review work: one
  `/reviews/export` stream costs 5 credits total. Page-by-page review calls at
  1 credit each burn far more.
- **Chart calls** return at most 200 results; fetch in slices instead of
  assuming one page is complete.
- **No sentiment field.** Score `review.text` yourself; the API only delivers
  the text, score, device, date and replies.

## Task recipes

1. **Find an app.** Search first, then read details:
   ```bash
   playpulse apps search "podcast app" --json
   playpulse apps get com.spotify.music --country US --lang en --json
   ```
2. **Today's unhappy users.** Filter at the source:
   ```bash
   playpulse reviews com.spotify.music --score 1 --sort newest --num 50 --json
   ```
3. **Bulk sentiment export.** Stream once, score locally:
   ```bash
   playpulse reviews export com.spotify.music --format ndjson --output reviews.ndjson
   ```
   Add `--score`/`--device`/`--sort` to export only the slice you need.
4. **Why did the rating drop?** Read field-level changes since the suspected
   release date, then the low-score reviews from the same window:
   ```bash
   playpulse apps changes com.spotify.music --since 2026-01-01 --json
   playpulse reviews com.spotify.music --score 1 --sort newest --json
   ```
5. **Competitor benchmark.** Start from similar apps, then compare scores and
   recent review themes; use developer catalogs for portfolio context:
   ```bash
   playpulse apps similar com.spotify.music --json
   playpulse developers apps com.spotify.ab --page-size 50 --json
   ```
6. **Ongoing watch.** Poll one app with a conditional request (`304` is free),
   and diff `changes` since the last successful poll:
   ```bash
   playpulse apps get com.spotify.music --header 'If-None-Match: "etag-from-last-poll"' --json
   playpulse apps changes com.spotify.music --since 2026-01-01 --json
   ```

## CLI quick reference

Install the skill itself with the Agent Skills CLI (it discovers the
`skills/playpulse` folder; pin the release tag for reproducibility):

```bash
npx skills add srikanthlogic/PlayPulse --skill playpulse
```

Install the CLI and authenticate once:

```bash
npm install -g @playpulse/cli
export PLAYPULSE_API_KEY=...      # or: playpulse login --api-key "$PLAYPULSE_API_KEY"
playpulse --version
playpulse health --json
```

| Task | Command |
| --- | --- |
| App details | `playpulse apps get <appId>` |
| Cursor search | `playpulse apps search "<query>" [--all]` |
| Suggest | `playpulse apps suggest "<prefix>"` |
| Similar apps | `playpulse apps similar <appId>` |
| Batch details | `playpulse apps batch <appId>...` |
| Permissions / data safety | `playpulse apps permissions <appId>` · `playpulse apps datasafety <appId>` |
| Availability | `playpulse apps availability <appId> --countries US,DE` |
| History / changes | `playpulse apps history <appId>` · `playpulse apps changes <appId> --since YYYY-MM-DD` |
| Reviews | `playpulse reviews <appId> --score 1 --sort newest` |
| Export | `playpulse reviews export <appId> --format ndjson --output reviews.ndjson` |
| Developer catalog | `playpulse developers get <devId>` · `playpulse developers apps <devId>` |
| Charts | `playpulse lists --category GAME --collection TOP_FREE` |
| Keys and credits | `playpulse me credits` · `playpulse me keys list` · `playpulse me keys create --name ci` |
| Usage / invoices | `playpulse me usage --group-by day` · `playpulse me invoices` |
| Top up | `playpulse me topup --credits 500` |
| GraphQL | `playpulse graphql --query @query.graphql` |

Every command accepts `--json` (payload only on stdout), `--base-url`,
`--api-key`, `--timeout`, `--header`, and `--no-color`. Exit codes are stable:
`0` success, `1` unexpected/unclassified, `2` usage/validation, `3` auth,
`4` credits/quota, `5` rate limited, `6` network/upstream/timeout. Read the
code instead of grepping stderr.

## Fallback HTTP calls

If the CLI is unavailable, call REST directly:

```bash
curl -sS -H "Authorization: Bearer $PLAYPULSE_API_KEY" \
  "https://gplayapiv2.fly.dev/v2/apps/com.spotify.music?country=US&lang=en"

curl -sS -H "Authorization: Bearer $PLAYPULSE_API_KEY" \
  "https://gplayapiv2.fly.dev/v2/apps/com.spotify.music/reviews?score=1&sort=newest&num=50"

curl -sS -H "Authorization: Bearer $PLAYPULSE_API_KEY" \
  -H 'Idempotency-Key: 3f1c2a9e' -H 'Content-Type: application/json' \
  -d '{"appIds": ["com.spotify.music", "com.whatsapp"]}' \
  "https://gplayapiv2.fly.dev/v2/apps/batch"
```

GraphQL:

```bash
curl -sS https://gplayapiv2.fly.dev/v2/graphql \
  -H "Authorization: Bearer $PLAYPULSE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"query":"{ app(appId: \"com.spotify.music\", country: \"US\", lang: \"en\") { title score } }"}'
```

Validate parameters against `/openapi.json` before writing client code. On
`/v2/`, any unknown query parameter is a 400.

## References

- [Endpoint quick reference](references/endpoints.md)
- [CLI command and flag reference](references/cli.md)

## License and attribution

This skill is distributed with PlayPulse under AGPL-3.0-only (see the
repository `LICENSE` and `NOTICE`). Google Play data remains subject to
Google's terms; PlayPulse serves publicly available metadata and review text.
Never place customer data or API keys in skill files or examples.
