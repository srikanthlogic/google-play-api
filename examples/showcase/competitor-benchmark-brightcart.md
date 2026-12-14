# Competitor benchmark — brightcart-growth

Sample customer agent run against the live PlayPulse API. Own app: `com.flipkart.android` (IN/en), plus the top 3 similar apps from /similar. Distributions are computed locally from streamed exports.
Generated: 2026-12-13T22:56:11.789Z

## Lineup

**own:** `com.flipkart.android`  
competitor: `com.meesho.supply`  
competitor: `com.phonepe.app`  
competitor: `in.startv.hotstar`

## Benchmark (export sample: newest reviews, up to the export cap)

| App | Store score | Ratings | Export n | Mean (sample) | % 1★ | % 5★ |
|---|---|---|---|---|---|---|
| Flipkart Online Shopping App (`com.flipkart.android`) | 4.349487 | 78937838 | 10000 | 4.13 | 14.5% | 66.3% |
| Meesho: Online Shopping App (`com.meesho.supply`) | 4.3700194 | 6260168 | 10000 | 4.12 | 19.0% | 72.9% |
| PhonePe UPI, Personal Loan App (`com.phonepe.app`) | 4.4265113 | 14435631 | 10000 | 4.38 | 9.4% | 73.6% |
| JioHotstar (`in.startv.hotstar`) | 4.297827 | 14482182 | 10000 | 2.69 | 50.9% | 35.1% |

## Complaint themes per app (1–2★ export rows)

### Flipkart Online Shopping App

`delivery` ×607, `flipkart` ×550, `order` ×486, `service` ×373, `customer` ×308, `worst` ×297, `product` ×291, `good` ×270, `time` ×229, `experience` ×228

### Meesho: Online Shopping App

`meesho` ×774, `order` ×745, `delivery` ×630, `hai` ×581, `product` ×572, `customer` ×484, `service` ×444, `bad` ×386, `return` ×367, `worst` ×363

### PhonePe UPI, Personal Loan App

`phonepe` ×162, `phone` ×142, `good` ×127, `hai` ×121, `money` ×118, `account` ×118, `pay` ×98, `customer` ×98, `bad` ×92, `payment` ×89

### JioHotstar

`ads` ×2126, `subscription` ×867, `worst` ×680, `many` ×668, `watch` ×612, `jio` ×599, `hotstar` ×573, `hai` ×566, `even` ×556, `after` ×520

## Reading the table

- Store score is the lifetime average; the export mean is this run's newest-reviews sample (cap noted per run in telemetry) — compare like with like across rows, not against the store score.
- % 1★ is the sharpest single number for "how unhappy are current users"; pair it with the themes row before quoting it in a deck.
- Total cost of this benchmark: 4 exports × 5 credits + details/similar ≈ 26 credits. Page-by-page reviews would have cost hundreds.

## Credits

Balance before: 500000 → after: 499975 (plan scale). Per-call telemetry in telemetry.jsonl.
