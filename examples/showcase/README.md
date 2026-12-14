# Showcase outputs

Live-run artifacts from the demo customer agents in `../agents/`.
Start at the [demo page](https://gplayapiv2.fly.dev/docs/demo.html) or the
per-customer GitHub Pages sites (links in `../agents/README.md`).

- `sentiment-watch-acme.md` — Acme Fintech Support (PhonePe watch)
- `competitor-benchmark-brightcart.md` — BrightCart Growth (Flipkart vs similar)
- `rating-drop-investigator-medipal.md` — MediPal Product (Practo investigation)
- `telemetry.jsonl` — every API attempt from the final runs (no keys, no reviewer identity)
- `telemetry-summary.md` — per-agent attempts/credits/latency + demo org balances
- `observability-report.md` — live probes + server-log correlation + gaps found (#238)
- `perf-baseline.md` / `perf-after.md` / `perf-compression-on.md` — perf probe runs (scripts/perf-probe.mjs)
- Set 2: `orbital-market-map.*`, `sentinel-release-watch.*`, `trustlens-compliance.*` (report + dashboard + CSV where applicable); telemetry-summary.md covers both sets
