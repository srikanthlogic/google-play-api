# @playpulse/cli

`playpulse` is the command-line client for the [PlayPulse API](https://gplayapiv2.fly.dev/v2) — Google Play app data, reviews, history, and account management.

The 0.0.5 release ships this foundation first (`login`, `logout`, `version`, `help`); the read and account commands are built on the same config/HTTP/output modules.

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

```bash
npm run test:cli     # from the repository root
npx eslint .
```

Node 22 or newer is required.
