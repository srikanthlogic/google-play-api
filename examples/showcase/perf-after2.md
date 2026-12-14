# Perf probe results

Base: https://gplayapiv2.fly.dev/v2
Generated: 2026-12-14T03:51:22.771Z

| Scenario | ms | Status | X-Cache | Credits | Extra |
|---|---|---|---|---|---|
| details cold-ish com.phonepe.app | 401 | 200 | HIT | 1 |  |
| details cold-ish com.flipkart.android | 447 | 200 | MISS | 1 |  |
| details cold-ish com.practo.fabric | 427 | 200 | MISS | 1 |  |
| details warm com.phonepe.app | 297 | 200 | HIT | 1 |  |
| details warm com.flipkart.android | 273 | 200 | HIT | 1 |  |
| details warm com.practo.fabric | 275 | 200 | HIT | 1 |  |
| reviews score=1 num=50 | 471 | 200 | MISS | 1 |  |
| reviews score=1 num=50 (warm) | 269 | 200 | HIT | 1 |  |
| search spot | 623 | 200 | MISS | 1 |  |
| list TOP_FREE FINANCE | 850 | 200 | MISS | 1 |  |
| similar phonepe | 1663 | 200 | MISS | 1 |  |
| concurrency 20× details (2 rounds of 10 apps) | 1230 | 0 | - | - | 18/20 ok |
| batch 20 apps concurrency=1 | 1418 | 200 | MISS | 10 |  |
| batch 20 apps concurrency=3 | 1034 | 200 | MISS | 10 |  |
| batch 20 apps concurrency=5 | 1000 | 200 | MISS | 10 |  |
| batch 20 apps concurrency=10 | 1048 | 200 | MISS | 10 |  |
| export com.flipkart.android (first 2000 rows) | 2079 | 200 | - | 5 | TTFB 476ms, 2000 rows, 962 rows/s |
