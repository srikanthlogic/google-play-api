# PlayPulse endpoint quick reference

All paths are under `https://gplayapiv2.fly.dev/v2`. Full schemas and exact
parameter constraints live in <https://gplayapiv2.fly.dev/openapi.json>; this
page is a map, not a substitute. Unknown query parameters are 400 on `/v2/`.

| Method | Path | Cost | Purpose and key parameters |
| --- | --- | --- | --- |
| GET | `/apps/{appId}` | 1 | App details. `country`, `lang`, `fields`. |
| GET | `/apps/search` | 1 | Cursor search. `q` (required), `pageSize`, `cursor`, `price`, `fullDetail`, `country`, `lang`. |
| GET | `/suggest` | 1 | Autocomplete. `q` (required), `country`, `lang`. |
| GET | `/apps/{appId}/similar` | 1 | Similar apps. `country`, `lang`, `fullDetail`. |
| GET | `/apps/{appId}/reviews` | 1 | One reviews page. `sort` (`helpful`/`rated`/`newest`), `score` (1-5), `device`, `num` (1-200), `nextPaginationToken`, `userdata`, `replies`, `country`, `lang`. |
| GET | `/apps/{appId}/reviews/export` | 5 flat | Stream all matching reviews as NDJSON (default) or `format=csv`. `sort`, `score`, `device`, `userdata`, `country`, `lang`. |
| POST | `/apps/batch` | 1 per app | Details for up to 20 ids. Body `{"appIds": [...], "concurrency": 1-20}`; query `fields`, `country`, `lang`. |
| GET | `/apps/{appId}/permissions` | 1 | Requested permissions. `short=true` returns unique names. |
| GET | `/apps/{appId}/datasafety` | 1 | Data-safety section. `country`, `lang`. |
| GET | `/apps/{appId}/availability` | 1 | Country availability. `countries=US,DE` (max 30). |
| GET | `/apps/{appId}/history` | 0 | Snapshot timeline. `country`, `lang`, `seed`. |
| GET | `/apps/{appId}/changes` | 0 | Field-level changes since a date. `since=YYYY-MM-DD`, `country`, `lang`, `seed`. |
| GET | `/developers/{devId}` | 1 | A developer's apps (first page). `pageSize`, `fullDetail`, `country`, `lang`. |
| GET | `/developers/{devId}/apps` | 1 | Developer catalog with `pageSize` + `cursor`. |
| GET | `/apps?category=&collection=&num=&start=` | 1 | Charts/lists. `num`/`start` capped at 200 results. |
| GET | `/categories` | 0 | Category keys. |
| GET | `/collections` | 0 | Collection keys. |
| GET | `/health` | 0 | Cache/coalesce/breaker/retry/egress stats. `probe=true` performs a live upstream fetch. |
| POST | `/graphql` | max(2, fields) | GraphQL reads. Depth limit 10; REST-only export is not available. |
| GET | `/me/credits` | 0 | Plan, balance, weekly allowance/spend, cap, active key count. |
| GET | `/me/usage` | 0 | `from`, `to` (`YYYY-MM-DD`), `groupBy` (`endpoint`/`day`/`key`). |
| GET | `/me/keys` | 0 | Keys: prefix, last four, name, status, grace window. |
| POST | `/me/keys` | 0 | Create a key; the secret is returned once. Body `{"name": "..."}` optional. |
| DELETE | `/me/keys/{prefix}` | 0 | Revoke immediately. |
| POST | `/me/keys/{prefix}/rotate` | 0 | Replacement key + grace window. Body `{"graceHours": 0..168}` (default 24). |
| POST | `/me/topup` | 0 | Create/reuse an XLM invoice. Body `{"credits": <positive integer>}`. |
| GET | `/me/invoices` | 0 | Recent top-up invoices with exact string amounts. |

## Response shapes that matter

- List endpoints wrap results: `{ "results": [...] }`.
- Single resources are bare objects.
- Errors are `application/problem+json`; the CLI maps them to exit codes.
- Amounts are strings (`amountStroops`, `amountXlm`) — never parse them as
  floating point.

## Conditional and idempotent requests

- `If-None-Match: "<etag>"` on any JSON read; `304` is empty and free.
- `Idempotency-Key` on `POST`; a retried request is charged once.
- `X-Request-Id` is honored if supplied, otherwise generated.

## GraphQL roots

`app`, `apps`, `search`, `developerApps`, `list`, `similar`, `reviews`,
`developer`, `suggest`, `dataSafety`, `permissions`, `availability`,
`categories`, `collections`. Use introspection for exact arguments and fields.

Human docs: <https://gplayapiv2.fly.dev/docs/endpoints.html>,
<https://gplayapiv2.fly.dev/docs/graphql.html>.
