# TrustLens compliance matrix

Generated: 2026-12-14T01:10:19.072Z · 8 countries deep-dived, availability across 10

Balance before: 993275 (plan scale)

Discovered 60 apps to audit.

## Risk ranking (agent heuristic: avg permissions + 5 × missing data-safety labels)

| App | Risk | Avg permissions | Available in |
|---|---|---|---|
| BHIM Bharat's Own Payments App (`in.org.npci.upiapp`) | 33 | 3.3 | 10/10 |
| IPPB Mobile Banking (`com.iexceed.appzillon.ippbMB`) | 33 | 2.8 | 10/10 |
| Jar:Save Money in Digital Gold (`com.jar.app`) | 29 | 4.1 | 10/10 |
| True Balance - Loan App & UPI (`com.balancehero.truebalance`) | 28 | 3 | 9/10 |
| mPokket: Instant Loan App (`com.mpokket.app`) | 28 | 2.6 | 9/10 |
| Shriram One: FD, UPI, Loans (`com.shriram.one`) | 26 | 6 | 10/10 |
| PhonePe UPI, Personal Loan App (`com.phonepe.app`) | 24 | 9.4 | 10/10 |
| Airtel: Recharge, Bank & Loans (`com.myairtelapp`) | 24 | 14.3 | 10/10 |
| bob World New (`com.bankofbaroda.bobworlddmb`) | 24 | 9.4 | 10/10 |
| Navi: UPI, Payments, Insurance (`com.naviapp`) | 23 | 7.5 | 10/10 |
| Paytm: Secure UPI Payments (`net.one97.paytm`) | 23 | 7.5 | 10/10 |
| Google Pay: Secure UPI payment (`com.google.android.apps.nbu.paisa.user`) | 23 | 8.1 | 10/10 |
| boAt Wearables (`com.boAt.wristgear`) | 21 | 10.5 | 10/10 |
| FatakPay: Loans & Insurance (`com.fatakpay`) | 20 | 4.5 | 9/10 |
| YONO SBI: Banking, UPI & Pay (`com.sbi.lotusintouch`) | 19 | 9 | 10/10 |
| NoiseFit: Health & Fitness (`com.noisefit`) | 19 | 19 | 10/10 |
| Fitletic: Fitness & Community (`com.fit.fitletic`) | 19 | 4.4 | 10/10 |
| Man Matters: Hair, Beard, Skin (`com.mosaicwellness.manmatters`) | 18 | 8.3 | 10/10 |
| Oolka AI: Credit Score & Loans (`app.oolka.com`) | 16 | 6 | 10/10 |
| Groww Stocks, Mutual Fund, IPO (`com.nextbillion.groww`) | 16 | 10.5 | 10/10 |

Availability column backfilled in a separate pass after the main run (upstream availability lookups were error-prone under load during the audit; 60/60 succeeded on the backfill). "unknown" means the lookup failed, not that the app is unavailable.

## Deep-dive: highest-risk apps (export + 1★ paging)

### BHIM Bharat's Own Payments App — risk 33

Export sample: 10000 reviews (43.9% 1★). Paged 1★: 1000 reviews. Themes: `bhim` ×206, `cashback` ×170, `upi` ×144, `time` ×138, `payment` ×137, `worst` ×129

### IPPB Mobile Banking — risk 33

Export sample: 10000 reviews (38.7% 1★). Paged 1★: 1000 reviews. Themes: `worst` ×189, `working` ×156, `account` ×117, `time` ×112, `server` ×110, `bank` ×106

### Jar:Save Money in Digital Gold — risk 29

Export sample: 10000 reviews (14.7% 1★). Paged 1★: 1000 reviews. Themes: `money` ×433, `don't` ×191, `withdraw` ×167, `jar` ×160, `worst` ×140, `withdrawal` ×131

### True Balance - Loan App & UPI — risk 28

Export sample: 10000 reviews (8.1% 1★). Paged 1★: 1000 reviews. Themes: `loan` ×500, `good` ×160, `time` ×160, `bad` ×140, `worst` ×102, `don't` ×101

### mPokket: Instant Loan App — risk 28

Export sample: 10000 reviews (15.3% 1★). Paged 1★: 1000 reviews. Themes: `loan` ×437, `limit` ×285, `time` ×190, `bad` ×146, `credit` ×140, `worst` ×137

### Shriram One: FD, UPI, Loans — risk 26

Export sample: 10000 reviews (19.2% 1★). Paged 1★: 1000 reviews. Themes: `loan` ×170, `bad` ×137, `worst` ×128, `account` ×105, `cashback` ×91, `bank` ×89

### PhonePe UPI, Personal Loan App — risk 24

Export sample: 10000 reviews (9.5% 1★). Paged 1★: 1000 reviews. Themes: `phonepe` ×145, `phone` ×132, `money` ×116, `account` ×114, `bad` ×97, `customer` ×96

### Airtel: Recharge, Bank & Loans — risk 24

Export sample: 10000 reviews (62.5% 1★). Paged 1★: 1000 reviews. Themes: `airtel` ×559, `service` ×376, `network` ×308, `worst` ×283, `customer` ×230, `bad` ×171

### bob World New — risk 24

Export sample: 10000 reviews (38% 1★). Paged 1★: 1000 reviews. Themes: `new` ×230, `login` ×211, `worst` ×199, `old` ×192, `bob` ×145, `bank` ×133

### Navi: UPI, Payments, Insurance — risk 23

Export sample: 10000 reviews (5.3% 1★). Paged 1★: 1000 reviews. Themes: `good` ×191, `navi` ×117, `nice` ×92, `bad` ×68, `coins` ×65, `payment` ×61

### Paytm: Secure UPI Payments — risk 23

Export sample: 10000 reviews (5.5% 1★). Paged 1★: 1000 reviews. Themes: `paytm` ×313, `payment` ×130, `cashback` ×127, `customer` ×111, `worst` ×110, `good` ×94

### Google Pay: Secure UPI payment — risk 23

Export sample: 10000 reviews (5.6% 1★). Paged 1★: 1000 reviews. Themes: `good` ×207, `pay` ×83, `bad` ×74, `google` ×70, `money` ×67, `account` ×55

### boAt Wearables — risk 21

Export sample: 10000 reviews (30.6% 1★). Paged 1★: 1000 reviews. Themes: `watch` ×404, `boat` ×214, `connect` ×181, `otp` ×153, `working` ×151, `worst` ×106

### FatakPay: Loans & Insurance — risk 20

Export sample: 10000 reviews (16.9% 1★). Paged 1★: 1000 reviews. Themes: `loan` ×749, `amount` ×254, `customer` ×201, `account` ×177, `days` ×176, `bad` ×173

### YONO SBI: Banking, UPI & Pay — risk 19

Export sample: 10000 reviews (30% 1★). Paged 1★: 1000 reviews. Themes: `sbi` ×200, `yono` ×183, `worst` ×179, `bank` ×142, `account` ×129, `working` ×124

## Method & limits

- Risk score is TrustLens's own heuristic over PlayPulse data, not a PlayPulse rating.
- Permission counts use the short name-list mode; data-safety presence is structural (label returned or not), not a legal assessment.
- Availability is per-storefront at fetch time; a missing country can mean geo-restriction, not removal.

## Credits

Balance before: 993275 → after: 991764; spent this run ≈ 1511 credits (plan scale).
