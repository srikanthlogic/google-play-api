# Sentinel DevStudio — release watch (exhaustive low-star paging)

Generated: 2026-12-14T00:14:50.589Z · budget 2400 pages · page size 100 · concurrency 2

Balance before: 999527 (plan scale)

Pages fetched this session (cumulative across resumes): 2401

| App | Score | Reviews mined | Pages | Top versions | Reply coverage (sample) |
|---|---|---|---|---|---|
| com.phonepe.app | 1★ | 39300 | 393 | (unknown) ×7908, 25.02.12.0 ×4278, 25.12.12.0 ×1122 | 253/300 |
| com.phonepe.app | 2★ | 34800 | 348 | (unknown) ×6601, 25.02.12.0 ×855, 4.1.27 ×605 | 229/300 |
| com.flipkart.android | 1★ | 107700 | 1077 | (unknown) ×16680, 9.16 ×15661, 9.4 ×6254 | 119/300 |
| com.flipkart.android | 2★ | 87100 | 871 | (unknown) ×8204, 8.32 ×3376, 8.10 ×3121 | 181/300 |
| com.practo.fabric | 1★ | 100 | 1 | (unknown) ×22, 6.48.7 ×21, 6.48.10 ×17 | 78/100 |
| com.practo.fabric | 2★ | 100 | 1 | (unknown) ×21, 6.8 ×9, 6.48.2 ×4 | 87/100 |
| com.spotify.music | 1★ | 100 | 1 | 9.2.8.2987 ×53, (unknown) ×20, 9.2.6.2785 ×5 | 30/100 |
| com.spotify.music | 2★ | 0 | 0 |  | — |
| com.whatsapp | 1★ | 0 | 0 |  | — |
| com.whatsapp | 2★ | 0 | 0 |  | — |
| com.instagram.android | 1★ | 0 | 0 |  | — |
| com.instagram.android | 2★ | 2900 | 29 | (unknown) ×827, 451.0.0.53.80 ×281, 450.0.0.50.77 ×273 | 0/300 |
| com.application.zomato | 1★ | 3800 | 38 | (unknown) ×631, 20.0.4 ×585, 20.0.1 ×551 | 138/300 |
| com.application.zomato | 2★ | 2600 | 26 | (unknown) ×206, 19.8.6 ×166, 19.8.1 ×156 | 78/300 |
| com.netflix.mediaclient | 1★ | 5800 | 58 | (unknown) ×1424, 9.81.0 build 5 64424 ×285, 9.87.1 build 9 74620 ×267 | 0/300 |
| com.netflix.mediaclient | 2★ | 1600 | 16 | (unknown) ×320, 9.87.1 build 9 74620 ×67, 9.81.0 build 5 64424 ×62 | 0/300 |

## Complaint themes per app (all mined low-star text)

### com.phonepe.app (n=74100)

`good` ×1339, `phonepe` ×816, `phone` ×746, `payment` ×554, `pay` ×536, `account` ×529, `bad` ×515, `money` ×508

### com.flipkart.android (n=194800)

`delivery` ×2106, `flipkart` ×1836, `good` ×1748, `order` ×1734, `service` ×1226, `customer` ×1092, `product` ×1032, `worst` ×858

### com.practo.fabric (n=200)

`doctor` ×83, `practo` ×53, `consultation` ×47, `appointment` ×39, `support` ×34, `time` ×32, `doctors` ×28, `service` ×28

### com.spotify.music (n=100)

`songs` ×31, `music` ×29, `song` ×26, `premium` ×26, `ads` ×25, `don't` ×16, `listen` ×16, `want` ×16

### com.whatsapp (n=0)

—

### com.instagram.android (n=2900)

`account` ×871, `instagram` ×774, `good` ×296, `suspended` ×262, `any` ×208, `time` ×196, `it's` ×188, `all` ×186

### com.application.zomato (n=6400)

`order` ×1671, `delivery` ×1498, `zomato` ×1300, `food` ×1128, `customer` ×1019, `good` ×932, `service` ×897, `support` ×744

### com.netflix.mediaclient (n=7400)

`netflix` ×1543, `watch` ×806, `movies` ×704, `it's` ×527, `can't` ×506, `even` ×467, `shows` ×446, `movie` ×417

## How to read this

- Version concentration: if one version dominates the low-star counts, that release is the regression candidate — check its date against the review dates in the app's raw data (state file).
- Reply coverage is sampled from the first 3 pages per score (replies=true); full-coverage paging would slow the run for a vanity metric.
- This run is resumable: state (tokens + aggregates) lives outside the repo, so a second run continues paging instead of re-spending credits.

## Credits

Balance before: 999527 → after: 997126; pages this session are metered 1 credit/page (see telemetry).
