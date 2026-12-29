---
name: cf-osv-mcp
description: Query open-source package vulnerabilities from OSV.dev via CLI or remote Cloudflare Worker MCP server. Use when checking packages, versions, purls, git commits, or advisory IDs (OSV, GHSA, CVE) for known vulnerabilities.
---

# cf-osv-mcp

Stateless vulnerability lookup tooling backed by the [OSV.dev API](https://api.osv.dev/v1) (`api.osv.dev`), available both as a local Node CLI (`osv-mcp` / `cf-osv-mcp`) and as an authenticated Streamable HTTP MCP server on Cloudflare Workers.

## Installation

Requires Node 24+ and `pnpm`:

```bash
git clone https://github.com/hongkongkiwi/cf-osv-mcp.git
cd cf-osv-mcp
pnpm install
pnpm run build:cli
```

Run directly via `./dist/cli.js`, `pnpm exec osv-mcp`, or link globally for `osv-mcp` / `cf-osv-mcp`.

## Configuration & Environment Variables

| Variable | Required | Context | Description |
| --- | --- | --- | --- |
| `MCP_AUTH_TOKEN` | Yes | Worker secret / `.dev.vars` | Bearer token required for `POST /mcp`. Server fails closed (`401`) when unset. |
| `CLOUDFLARE_ACCOUNT_ID` | For deploy | Local / CI | Cloudflare account ID (not hardcoded in `wrangler.toml`). |
| `CLOUDFLARE_API_TOKEN` | For deploy | Local / CI | Scoped Cloudflare API token for `wrangler deploy`. |

The local CLI calls `https://api.osv.dev/v1` directly and requires no environment variables or authentication.

## CLI Usage

Binary names: `osv-mcp`, `cf-osv-mcp`

```bash
# Query a single package + ecosystem + version
osv-mcp query --package lodash --ecosystem npm --version 4.17.20

# Query by Package URL (purl) — cannot be combined with --package or --ecosystem
osv-mcp query --purl pkg:npm/lodash@4.17.20

# Query by git commit hash — cannot be combined with --version
osv-mcp query --commit 6879efc2c1596d11a6a6ad296f80063b558d5e0f

# Batch query from inline JSON, file, or stdin
osv-mcp batch --json '[{"package_name":"lodash","ecosystem":"npm","version":"4.17.20"},{"purl":"pkg:pypi/requests@2.31.0"}]'
osv-mcp batch --file queries.json
cat queries.json | osv-mcp batch --stdin

# Fetch full advisory details by OSV / GHSA / CVE ID
osv-mcp get GHSA-35jh-r3h4-6jhm
osv-mcp get --id CVE-2021-23337

# Print MCP tool definitions as JSON
osv-mcp tools
```

Exit codes:
- `0`: Success (formatted JSON printed to stdout).
- `1`: Tool validation error or OSV API error (stderr).
- `2`: Invalid CLI usage or malformed JSON input.

## MCP Server Usage

### Endpoints

- `GET /health` — Unauthenticated liveness probe (`{"ok":true,"service":"osv-mcp"}`).
- `POST /mcp` — Stateless Streamable HTTP JSON-RPC 2.0 endpoint protected by `Authorization: Bearer <MCP_AUTH_TOKEN>`.

### Client Configuration

```json
{
  "mcpServers": {
    "osv": {
      "type": "http",
      "url": "https://<worker-name>.<your-subdomain>.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer <MCP_AUTH_TOKEN>"
      },
      "timeoutMs": 30000
    }
  }
}
```

### curl Example

```bash
# Health check
curl -s https://<worker-name>.<your-subdomain>.workers.dev/health

# JSON-RPC tools/call
curl -s -X POST https://<worker-name>.<your-subdomain>.workers.dev/mcp \
  -H "Authorization: Bearer $MCP_AUTH_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_vulnerability","arguments":{"id":"GHSA-35jh-r3h4-6jhm"}}}'
```

### Local Development & Deploy

```bash
echo 'MCP_AUTH_TOKEN=local-dev-token' > .dev.vars
pnpm dev
pnpm run check

# Deploy to Cloudflare Workers
export CLOUDFLARE_ACCOUNT_ID=<your-account-id>
export CLOUDFLARE_API_TOKEN=<scoped-token>
pnpm deploy
pnpm exec wrangler secret put MCP_AUTH_TOKEN
```

## Tools

| Tool | Purpose | Key Parameters |
| --- | --- | --- |
| `query_vulnerability` | Query vulnerabilities for one package version, purl, or commit | `package_name` + `ecosystem` (+ optional `version`), `purl`, or `commit` |
| `query_vulnerabilities_batch` | Batch query multiple packages or commits in one call | `queries`: array of query objects |
| `get_vulnerability` | Fetch full OSV advisory record by ID | `id` (OSV, GHSA, or CVE identifier) |

Validation rules:
- Provide at least one of `purl`, `package_name` + `ecosystem`, or `commit`.
- `commit` and `version` cannot be combined.
- `purl` cannot be combined with `package_name` or `ecosystem`.
