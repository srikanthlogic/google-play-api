# Perf probe results

Base: https://gplayapiv2.fly.dev/v2
Generated: 2026-12-13T23:33:34.119Z

| Scenario | ms | Status | X-Cache | Credits | Extra |
|---|---|---|---|---|---|
| details cold-ish com.phonepe.app | 519 | 200 | MISS | 1 |  |
| details cold-ish com.flipkart.android | 382 | 200 | MISS | 1 |  |
| details cold-ish com.practo.fabric | 449 | 200 | MISS | 1 |  |
| details warm com.phonepe.app | 275 | 200 | HIT | 1 |  |
| details warm com.flipkart.android | 274 | 200 | HIT | 1 |  |
| details warm com.practo.fabric | 261 | 200 | HIT | 1 |  |
| reviews score=1 num=50 | 409 | 200 | MISS | 1 |  |
| reviews score=1 num=50 (warm) | 277 | 200 | HIT | 1 |  |
| search spot | 478 | 200 | MISS | 1 |  |
| list TOP_FREE FINANCE | 958 | 200 | MISS | 1 |  |
| similar phonepe | 896 | 200 | MISS | 1 |  |
| concurrency 20× details (2 rounds of 10 apps) | 1165 | 0 | - | - | 18/20 ok |
| batch 20 apps concurrency=1 | 1174 | 200 | MISS | 10 |  |
| batch 20 apps concurrency=3 | 992 | 200 | MISS | 10 |  |
| batch 20 apps concurrency=5 | 874 | 200 | MISS | 10 |  |
| batch 20 apps concurrency=10 | 835 | 200 | MISS | 10 |  |
| export com.flipkart.android (first 2000 rows) | 2054 | 200 | - | 5 | TTFB 794ms, 2000 rows, 974 rows/s |
