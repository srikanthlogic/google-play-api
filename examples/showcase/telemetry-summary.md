# Telemetry summary — demo agent runs

Generated from telemetry.jsonl (33 attempts). Balances fetched live at generation.

| Agent | Attempts | Credits (headers) | Errors | Retries | p50 | p95 | Max |
|---|---|---|---|---|---|---|---|
| competitor-benchmark | 11 | 25 | 0 | 0 | 513ms | 13938ms | 13938ms |
| observability-check | 10 | 2 | 3 | 0 | 339ms | 499ms | 499ms |
| rating-drop-investigator | 7 | 3 | 0 | 0 | 426ms | 589ms | 589ms |
| sentiment-watch | 5 | 3 | 0 | 0 | 432ms | 517ms | 517ms |

**Total: 33 attempts, 33 header-credits** (export calls dominate latency, not count).

## Demo org balances after the runs

- `acme-fintech-support` (plan scale): balance 499,973 of 2,000,000 cap, spent this week 27, keys 1
- `brightcart-growth` (plan scale): balance 499,975 of 2,000,000 cap, spent this week 25, keys 1
- `medipal-product` (plan scale): balance 499,997 of 2,000,000 cap, spent this week 3, keys 1

Notes:
- `X-Credits-Charged` on error responses advertises would-be cost while the ledger deducts 0 (see observability-report.md) — observability-check header sums therefore overstate its 2 probe credits; ledger deltas are in org balances above.
- No retries were needed in final runs; the client retry path (429/504 + Retry-After) is exercised only if the upstream produces those statuses.
- Per-call detail (path, status, latency, credits, attempt) is in telemetry.jsonl; no keys, org ids, or review text are stored there.
- sentiment-watch was re-run after its session landed Hinglish stopword improvements (themes now surface content words like bank/money/paisa instead of function words like hai).
