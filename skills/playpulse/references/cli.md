# `playpulse` CLI reference

Install with `npm install -g @playpulse/cli`. Node 22 or newer is required.
The agent skill installs separately with `npx skills add srikanthlogic/PlayPulse --skill playpulse`.
The CLI sends the same requests as the REST API, adds an `Idempotency-Key` to
`POST`, maps problems to stable exit codes, and never prints a full key.

## Global options and environment

| Option | Meaning |
| --- | --- |
| `--base-url <url>` | API origin or `/v2` path. Default `https://gplayapiv2.fly.dev/v2`. |
| `--api-key <key>` | Key for this invocation. Use `-` with `login` to read stdin. |
| `--timeout <duration>` | Request timeout (`30`, `500ms`, `2m`). Default 30s. |
| `--header <name:value>` | Extra request header; repeatable. |
| `--json` | Print only the API payload on stdout; human diagnostics stay on stderr. |
| `--quiet`, `-q` | Minimal human output. |
| `--no-color` | Disable color (`NO_COLOR` is also honored). |
| `--help`, `-h` | Command help. |
| `--version`, `-V` | CLI version. |

Key precedence: `--api-key` > `PLAYPULSE_API_KEY` > `GPLAY_API_KEY` > stored
config. `PLAYPULSE_BASE_URL` and `PLAYPULSE_TIMEOUT_MS` mirror the flags.

Exit codes: `0` success, `1` unexpected/unclassified, `2` usage/validation,
`3` auth (401/403), `4` credits/quota (402), `5` rate limited (429),
`6` network/upstream/timeout (408/502/503/504).

## Session

| Command | Notes |
| --- | --- |
| `playpulse login` | Store a key for later commands. `--api-key` or stdin with `-`. |
| `playpulse logout` | Remove the stored key; safe to repeat. |
| `playpulse version` | Print the CLI version. |
| `playpulse help [command]` | Same as `--help` for a command path. |

## Apps

| Command | Flags |
| --- | --- |
| `playpulse apps get <appId>` | `--country --lang --fields` |
| `playpulse apps search <query>` | `--page-size --cursor --all --price --full-detail --country --lang` |
| `playpulse apps suggest <prefix>` | `--country --lang` |
| `playpulse apps similar <appId>` | `--full-detail --country --lang` |
| `playpulse apps batch <appId...>` | `--concurrency --fields --country --lang` |
| `playpulse apps permissions <appId>` | `--short --country --lang` |
| `playpulse apps datasafety <appId>` | `--country --lang` |
| `playpulse apps availability <appId>` | `--countries` |
| `playpulse apps history <appId>` | `--no-seed --country --lang` |
| `playpulse apps changes <appId>` | `--since --no-seed --country --lang` |

## Reviews

| Command | Flags |
| --- | --- |
| `playpulse reviews <appId>` | `--sort --score --device --num --pagination-token --userdata --replies --country --lang` |
| `playpulse reviews export <appId>` | `--format --output --userdata --score --device --sort --country --lang` |

`reviews export` defaults to NDJSON on stdout; `--output <path>` replaces the
file atomically only after a successful stream. The whole export costs 5
credits regardless of size — never page-loop instead.

## Catalogs

| Command | Flags |
| --- | --- |
| `playpulse developers get <devId>` | `--page-size --full-detail --country --lang` |
| `playpulse developers apps <devId>` | `--page-size --cursor --all --country --lang` |
| `playpulse categories` | none |
| `playpulse collections` | none |
| `playpulse lists` | `--category --collection --num --start --full-detail --country --lang` |

## Account

`/v2/me/*` needs an API key (create the first one in the dashboard).

| Command | Flags |
| --- | --- |
| `playpulse me credits` | none |
| `playpulse me usage` | `--from --to --group-by` |
| `playpulse me keys list` | none |
| `playpulse me keys create` | `--name` |
| `playpulse me keys revoke <prefix>` | `--yes` |
| `playpulse me keys rotate <prefix>` | `--grace-hours` |
| `playpulse me topup` | `--credits` |
| `playpulse me invoices` | none |

`keys create` and `keys rotate` print the secret once; the CLI never stores
it. `keys revoke` asks for confirmation unless `--yes` is passed (and refuses
to prompt on a non-interactive terminal). XLM/stroop amounts are printed
exactly as strings.

## Other

| Command | Flags |
| --- | --- |
| `playpulse graphql` | `--query --variables` |
| `playpulse health` | `--probe` |

## Examples

```bash
playpulse apps search "habit tracker" --page-size 20 --json
playpulse reviews com.spotify.music --score 1 --sort newest --num 50
playpulse reviews export com.spotify.music --format csv --output reviews.csv
playpulse apps batch com.spotify.music com.duolingo --concurrency 5
playpulse me usage --from 2026-01-01 --to 2026-01-31 --group-by day
playpulse me keys create --name ci --json > key.json
playpulse me topup --credits 500
playpulse graphql --query @query.graphql --variables '{"appId":"com.spotify.music"}'
```

Every request is a single HTTP call; retries are never hidden. Add
`--header 'If-None-Match: "<etag>"'` for a free `304`, and read stderr for the
problem `detail`, `requestId`, and recovery hint.

Base URL and API docs: <https://gplayapiv2.fly.dev/docs/>.
