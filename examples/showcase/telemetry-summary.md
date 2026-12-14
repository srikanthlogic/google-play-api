# Telemetry summary — demo agent runs (sets 1 + 2)

Generated from telemetry.jsonl (4364 attempts). Balances fetched live at generation; set-1 keys were revoked at retirement.

| Agent | Attempts | Credits (headers) | Errors | Retries | p50 | p95 | Max |
|---|---|---|---|---|---|---|---|
| competitor-benchmark | 11 | 25 | 0 | 0 | 513ms | 13938ms | 13938ms |
| observability-check | 10 | 2 | 3 | 0 | 339ms | 499ms | 499ms |
| orbital-market-map | 386 | 425 | 7 | 0 | 1276ms | 7205ms | 31073ms |
| rating-drop-investigator | 7 | 3 | 0 | 0 | 426ms | 589ms | 589ms |
| sentiment-watch | 5 | 3 | 0 | 0 | 432ms | 517ms | 517ms |
| sentinel-release-watch | 2908 | 2875 | 27 | 9 | 567ms | 1254ms | 45002ms |
| trustlens-compliance | 1037 | 826 | 250 | 119 | 1601ms | 45001ms | 74807ms |

**Total: 4364 attempts, 4159 header-credits.** Header sums overstate error-probe spend (see observability report: errors advertise would-be cost in the header but deduct 0 in the ledger — fixed server-side after set 1, see PR #240).

## Demo org balances

- `acme-fintech-support (set 1, retired)`: key revoked at retirement (2026-12-13) — balance no longer readable by design
- `brightcart-growth (set 1, retired)`: key revoked at retirement (2026-12-13) — balance no longer readable by design
- `medipal-product (set 1, retired)`: key revoked at retirement (2026-12-13) — balance no longer readable by design
- `orbital-market-intelligence (set 2)` (plan scale): balance 998,208 of 2,000,000 cap, spent this week 1,787, keys 1
- `sentinel-devstudio (set 2)` (plan scale): balance 997,126 of 2,000,000 cap, spent this week 2,401, keys 1
- `trustlens-compliance (set 2)` (plan scale): balance 990,924 of 2,000,000 cap, spent this week 5,880, keys 1

Notes:
- Set 2 runs were re-run after fixes found mid-flight (reviews cursor token was always null before PR #242; orbital list num cap; trustlens availability parsing). Telemetry is the honest union of attempts, including failures/retries.
- Sentinel's budget is page-based (1 credit/page, cap 2,400/run); its state checkpointed between runs, so credits were not re-spent on completed pages.
- No keys, org ids, or reviewer identity in telemetry.jsonl.
