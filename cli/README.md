# @playpulse/cli

`playpulse` is the command-line client for the [PlayPulse API](https://gplayapiv2.fly.dev/v2) — Google Play app data, reviews, history, and account management.

The 0.0.5 release ships authentication plus the `/v2` read surface: apps, reviews, exports, developers, charts, history, GraphQL, and health. Account commands land in the same release cycle.

## Install and run

```bash
npm install -g @playpulse/cli
playpulse --version

# or without installing
npx @playpulse/cli@0.0.5 --help
```

From this repository, the root alias proxies to the `cli/` workspace:

```bash
npm run playpulse -- --help
```

## Authentication

```bash
playpulse login --api-key "$GPLAY_API_KEY"
playpulse login --api-key - < key.txt   # read the key from stdin
playpulse login                          # interactive prompt, no echo
playpulse logout
```

`login` writes the config with `0600` permissions in a `0700` directory:

- `$XDG_CONFIG_HOME/playpulse/config.json` when `XDG_CONFIG_HOME` is set
- otherwise `~/.config/playpulse/config.json`

The full key is never printed or logged. Output shows at most a short prefix such as `gpa_abcd…`.

## Configuration precedence

Highest wins:

| Setting | Order |
| --- | --- |
| Base URL | `--base-url` → `PLAYPULSE_BASE_URL` → config file → `https://gplayapiv2.fly.dev/v2` |
| API key | `--api-key` → `PLAYPULSE_API_KEY` → `GPLAY_API_KEY` → config file |
| Timeout | `--timeout` → `PLAYPULSE_TIMEOUT_MS` → config file → `30s` |

The base URL accepts either an origin (`https://gplayapiv2.fly.dev`) or a `/v2`-suffixed base and normalizes to exactly one `/v2`. `.env` files are **not** loaded automatically.

## Account commands

`/v2/me/*` needs an API key (`playpulse login`). Create the first key in the dashboard; afterwards `me keys create` issues more.

| Command | What it does |
| --- | --- |
| `playpulse me credits` | plan, balance, weekly allowance/spend, cap, active key count |
| `playpulse me usage [--from] [--to] [--group-by endpoint\|day\|key]` | usage rollups |
| `playpulse me keys list` | prefix, name, status (including `expired`), created, grace window, last four |
| `playpulse me keys create [--name]` | create a key; the secret is shown exactly once |
| `playpulse me keys revoke <prefix> [--yes]` | revoke a key (interactive confirmation unless `--yes`) |
| `playpulse me keys rotate <prefix> [--grace-hours 0-168]` | rotated replacement with a 24h default grace |
| `playpulse me topup --credits <n>` | XLM invoice with exact address, memo, and amount |
| `playpulse me invoices` | invoice status, credits, amount, memo, tx hash, timestamps |

The full secret from `keys create` / `keys rotate` is printed once and never stored by the CLI. In `--json` mode the reveal is the API payload on stdout and the one-time warning goes to stderr, so piping to a file still works. XLM and stroop amounts are printed exactly as the API sends them (strings, never floats).

Top-ups require sending **exactly** the amount shown to the printed address with **exactly** the printed memo. A different or missing memo cannot be matched to the account. `me topup` reports `503 TOPUPS_NOT_CONFIGURED` honestly when the deployment has not enabled the XLM rail.

```bash
playpulse me credits
playpulse me keys create --name ci
playpulse me keys rotate abcd234567 --grace-hours 48
playpulse me topup --credits 500
playpulse me invoices --json
```

## Read commands

All read commands accept the global options above and `--json`.

| Command | What it reads |
| --- | --- |
| `playpulse apps get <appId> [--country] [--lang] [--fields]` | one app listing |
| `playpulse apps search <query> [--page-size] [--cursor] [--all] [--price] [--full-detail]` | cursor search |
| `playpulse apps suggest <query>` | search suggestions |
| `playpulse apps similar <appId> [--full-detail]` | similar apps |
| `playpulse apps batch <appId...> [--concurrency] [--fields]` | up to 20 app details in one request |
| `playpulse apps permissions <appId> [--short]` | requested permissions |
| `playpulse apps datasafety <appId>` | data safety section |
| `playpulse apps availability <appId> --countries US,DE` | storefront availability (max 30) |
| `playpulse apps history <appId> [--no-seed]` | stored snapshot timeline |
| `playpulse apps changes <appId> --since YYYY-MM-DD` | field-level changes |
| `playpulse reviews <appId> [--sort] [--score] [--device] [--num] [--pagination-token] [--userdata] [--replies]` | review page |
| `playpulse reviews export <appId> [--format ndjson\|csv] [--output <path\|->]` | streaming export |
| `playpulse developers get <devId> [--page-size]` | developer page |
| `playpulse developers apps <devId> [--page-size] [--cursor] [--all]` | developer cursor |
| `playpulse categories` / `playpulse collections` | valid category / collection keys |
| `playpulse lists --category <key> --collection <key> [--num] [--start]` | top chart |
| `playpulse graphql --query <document\|@file\|-> [--variables <json\|@file>]` | GraphQL query |
| `playpulse health [--probe]` | API and upstream health |

Flags map 1:1 to OpenAPI parameters and are validated locally, so an invalid value exits `2` before any request. On paginated endpoints `--cursor` continues from a previous response, and `--all` follows `nextToken` while printing page and credit progress to stderr.

`reviews export` defaults to NDJSON and streams the response: `--output -` (the default) writes to stdout, a path writes a temporary file and renames it on success, and an interrupted stream leaves the destination untouched. Identity fields appear only with `--userdata`.

```bash
playpulse apps get com.spotify.music --country US --json | jq '.score'
playpulse apps search "podcast app" --page-size 10
playpulse reviews export com.spotify.music --format csv --output reviews.csv
playpulse graphql --query '{ app(appId: "com.spotify.music") { title score } }' --json
```

## Output

- Human-readable by default; color only on a TTY (honours `NO_COLOR`).
- `--json` prints only the API payload on stdout, so it can be piped to `jq`. Diagnostics, progress, and credit-spend notes go to stderr.
- `--quiet` keeps human output minimal.
- Errors surface the RFC 9457 `status`, `code`, `title`, `detail`, `requestId`, `retryAfter`, and recovery `links`, with actionable guidance.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | success |
| `1` | unexpected error or unclassified API failure |
| `2` | usage or validation error |
| `3` | authentication or authorization failure (401/403) |
| `4` | insufficient credits or quota (402) |
| `5` | rate limited (429) |
| `6` | network, upstream availability, or timeout failure |

HTTP status mapping is locked by `test/errors.test.js` and `test/http.test.js`: 400/422 → 2, 401/403 → 3, 402 → 4, 429 → 5, 408/502/503/504 → 6.

## Development

From the repository root:

```bash
npm run generateoas        # parity test reads api/openapi/swagger.json
npm run test:cli           # unit + parity + local-server e2e
npm run test:cli:coverage  # c8, 70% line floor for cli/
npx eslint .
```

- `test/*.test.js` unit suites run the CLI in-process with a fake `fetch`.
- `test/parity.test.js` fails when a registered CLI route, query param, body field, or enum drifts from the generated OpenAPI document.
- `test/e2e.test.js` boots the real API on an ephemeral localhost port with storage/auth off, then drives `bin/playpulse.js` for `--version`, `--help`, `health --json`, an exit-2 bad flag, and a real problem+json 401. No database or external network needed.

Node 22 or newer is required.
