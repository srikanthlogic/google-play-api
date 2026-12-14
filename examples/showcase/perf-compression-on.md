# Perf probe results

Base: https://gplayapiv2.fly.dev/v2
Generated: 2026-12-13T23:34:37.583Z

| Scenario | ms | Status | X-Cache | Credits | Extra |
|---|---|---|---|---|---|
| details cold-ish com.phonepe.app | 805 | 200 | MISS | 1 |  |
| details cold-ish com.flipkart.android | 429 | 200 | MISS | 1 |  |
| details cold-ish com.practo.fabric | 430 | 200 | MISS | 1 |  |
| details warm com.phonepe.app | 742 | 200 | HIT | 1 |  |
| details warm com.flipkart.android | 273 | 200 | HIT | 1 |  |
| details warm com.practo.fabric | 271 | 200 | HIT | 1 |  |
| reviews score=1 num=50 | 489 | 200 | MISS | 1 |  |
| reviews score=1 num=50 (warm) | 268 | 200 | HIT | 1 |  |
| search spot | 566 | 200 | MISS | 1 |  |
| list TOP_FREE FINANCE | 539 | 200 | MISS | 1 |  |
| similar phonepe | 927 | 200 | MISS | 1 |  |
| concurrency 20× details (2 rounds of 10 apps) | 1189 | 0 | - | - | 18/20 ok |
| batch 20 apps concurrency=1 | 1220 | 200 | MISS | 10 |  |
| batch 20 apps concurrency=3 | 998 | 200 | MISS | 10 |  |
| batch 20 apps concurrency=5 | 853 | 200 | MISS | 10 |  |
| batch 20 apps concurrency=10 | 1005 | 200 | MISS | 10 |  |
| export com.flipkart.android (first 2000 rows) | 1795 | 200 | - | 5 | TTFB 604ms, 2000 rows, 1114 rows/s |
