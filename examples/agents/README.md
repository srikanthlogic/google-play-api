# Demo agents — sample customers on the PlayPulse API

Three fictional-but-realistic customers, three agents, all run live against
the v2 verification instance (`https://gplayapiv2.fly.dev/v2`) with real
Scale-plan demo orgs loaded with 500,000 credits each. Each customer also
has **their own GitHub repo, their own OpenCode session** (pinned to
`opencode-go/muse-ember-1.1-free` via that repo's `opencode.json`), and a
**GitHub Pages showcase** rendered from the agent's live report.

| Demo customer (org) | Agent | What it does | Repo | Live showcase |
|---|---|---|---|---|
| `acme-fintech-support` | `sentiment-watch.mjs` | PhonePe 1–2★ watch: themes, reply coverage, support queue (3 credits/run) | ~~acme-fintech-support-agent~~ (removed) | [preserved snapshot](../../docs/demo/acme-fintech-support.html) |
| `brightcart-growth` | `competitor-benchmark.mjs` | Flipkart vs similar apps: streamed exports (10k reviews/app), local score distributions (25 credits/run) | ~~brightcart-growth-agent~~ (removed) | [preserved snapshot](../../docs/demo/brightcart-growth.html) |
| `medipal-product` | `rating-drop-investigator.mjs` | Practo rating-drop investigation: history/changes vs low-star themes (3 credits/run) | ~~medipal-product-agent~~ (removed) | [preserved snapshot](../../docs/demo/medipal-product.html) |
| (operator) | `observability-check.mjs` | Probes health, per-org usage, and 401/400/404 shapes; feeds the observability report | — | `../showcase/observability-report.md` |

OpenCode sessions (one per customer repo, Muse Ember 1.1 Free —
each verified its repo with a dry-run on creation):

- Acme Fintech Support: `ses_d8e5dc71dffeCWxeJxFlknSBYj`
- BrightCart Growth: `ses_d8e5dc714ffebxDx1l91CMbeQd`
- MediPal Product: `ses_d8e5dc711ffe6znaXAmvV7hdC4`

## Running

No dependencies — Node >= 22 built-ins only.

```bash
export ACME_FINTECH_SUPPORT_KEY=gpa_<prefix>_<secret>   # respective org key
node examples/agents/sentiment-watch.mjs --dry-run       # plan only, no API calls
node examples/agents/sentiment-watch.mjs                 # live run -> examples/showcase/
```

Shared contract in `client.mjs` (mirrors <https://gplayapiv2.fly.dev/llms.txt>):
check balance first; 402 = stop and report (never retry-loop); 429/504 =
honour `Retry-After` with bounded backoff; POSTs send `Idempotency-Key`;
every attempt is appended to `examples/showcase/telemetry.jsonl`
(path, status, latency, credits from `X-Credits-Charged` — no keys or
reviewer identity anywhere).

## Demo set 2 (`set2/`)

Bigger-budget follow-ups, each with its own repo + Muse Ember session + Pages showcase (see `/docs/demo.html`):

| Demo customer (org) | Agent | Repo / showcase |
|---|---|---|
| `orbital-market-intelligence` | `set2/orbital-market-map.mjs` | [orbital-market-intelligence-agent](https://github.com/srikanthlogic/orbital-market-intelligence-agent) · [Pages](https://srikanthlogic.github.io/orbital-market-intelligence-agent/) |
| `sentinel-devstudio` | `set2/sentinel-release-watch.mjs` | [sentinel-devstudio-agent](https://github.com/srikanthlogic/sentinel-devstudio-agent) · [Pages](https://srikanthlogic.github.io/sentinel-devstudio-agent/) |
| `trustlens-compliance` | `set2/trustlens-compliance.mjs` | [trustlens-compliance-agent](https://github.com/srikanthlogic/trustlens-compliance-agent) · [Pages](https://srikanthlogic.github.io/trustlens-compliance-agent/) |

Sessions: `ses_d8d83a867ffeVm55z1U6q8CBxK` (Orbital), `ses_d8d83a85dffeUbIwC7w111LYyJ` (Sentinel), `ses_d8d83a85afferilIIan8mWg2HX` (TrustLens) — all Muse Ember 1.1 Free, all dry-run verified.

## Outputs

`examples/showcase/` holds the committed run artifacts:
`sentiment-watch-acme.md`, `competitor-benchmark-brightcart.md`,
`rating-drop-investigator-medipal.md`, `telemetry.jsonl`,
`telemetry-summary.md`, and `observability-report.md`
(findings also filed as issue #238).

`build-showcase.mjs` renders any agent report + its telemetry slice into a
standalone `index.html` for a customer repo's GitHub Pages site.
