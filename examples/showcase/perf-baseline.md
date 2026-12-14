# Perf probe results

Base: https://gplayapiv2.fly.dev/v2
Generated: 2026-12-13T23:19:07.339Z

| Scenario | ms | Status | X-Cache | Credits | Extra |
|---|---|---|---|---|---|
| details cold-ish com.phonepe.app | 7210 | 200 | MISS | 1 |  |
| details cold-ish com.flipkart.android | 511 | 200 | MISS | 1 |  |
| details cold-ish com.practo.fabric | 967 | 200 | MISS | 1 |  |
| details warm com.phonepe.app | 357 | 200 | HIT | 1 |  |
| details warm com.flipkart.android | 332 | 200 | HIT | 1 |  |
| details warm com.practo.fabric | 353 | 200 | HIT | 1 |  |
| reviews score=1 num=50 | 435 | 200 | MISS | 1 |  |
| reviews score=1 num=50 (warm) | 370 | 200 | HIT | 1 |  |
| search spot | 602 | 200 | MISS | 1 |  |
| list TOP_FREE FINANCE | 561 | 200 | MISS | 1 |  |
| similar phonepe | 1043 | 200 | MISS | 1 |  |
| concurrency 20× details (2 rounds of 10 apps) | 2202 | 0 | - | - | 18/20 ok |
| batch 20 apps concurrency=1 | 1296 | 200 | MISS | 10 |  |
| batch 20 apps concurrency=3 | 1153 | 200 | MISS | 10 |  |
| batch 20 apps concurrency=5 | 946 | 200 | MISS | 10 |  |
| batch 20 apps concurrency=10 | 892 | 200 | MISS | 10 |  |
| export com.flipkart.android (first 2000 rows) | 3108 | 200 | - | 5 | TTFB 561ms, 2000 rows, 644 rows/s |
