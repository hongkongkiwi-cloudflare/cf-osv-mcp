---
name: cf-osv-mcp
description: Query open-source package vulnerabilities from OSV.dev via CLI or remote Cloudflare Worker MCP server. Use when checking packages, versions, purls, git commits, or advisory IDs (OSV, GHSA, CVE) for known vulnerabilities.
---

# cf-osv-mcp

Stateless vulnerability lookup tooling backed by the [OSV.dev API](https://api.osv.dev/v1) (`api.osv.dev`), available both as a local Node CLI (`osv-mcp` / `cf-osv-mcp`) and as an authenticated Streamable HTTP MCP server on Cloudflare Workers.

## CLI Usage

Build the CLI once (requires Node 24+ and pnpm):

```bash
pnpm install
pnpm run build:cli
```

Run directly via the built binary (`./dist/cli.js`), `pnpm exec osv-mcp`, or globally linked `osv-mcp` / `cf-osv-mcp`.

### Query a single package, purl, or git commit

```bash
# Package + ecosystem + version
osv-mcp query --package lodash --ecosystem npm --version 4.17.20

# Package URL (purl) — cannot be combined with --package or --ecosystem
osv-mcp query --purl pkg:npm/lodash@4.17.20

# Git commit hash — cannot be combined with --version
osv-mcp query --commit 6879efc2c1596d11a6a6ad296f80063b558d5e0f
```

### Batch query multiple packages or commits

Provide a JSON array of query objects (or `{"queries": [...]}`) using `--json`, `--file`, or `--stdin`:

```bash
# Inline JSON
osv-mcp batch --json '[{"package_name":"lodash","ecosystem":"npm","version":"4.17.20"},{"purl":"pkg:pypi/requests@2.31.0"}]'

# From a file (use `-` for stdin)
osv-mcp batch --file queries.json

# From stdin
cat queries.json | osv-mcp batch --stdin
```

Each query object accepts the same fields as `query_vulnerability`: `package_name`, `ecosystem`, `version`, `purl`, `commit`.

### Get full advisory details by ID

```bash
osv-mcp get GHSA-35jh-r3h4-6jhm
osv-mcp get --id CVE-2021-23337
```

### Inspect MCP tool schemas

```bash
osv-mcp tools
```

### Exit codes

- `0`: Success (formatted JSON printed to stdout).
- `1`: Tool validation error or OSV API error (message printed to stderr).
- `2`: Invalid CLI usage or malformed JSON input.

## MCP Server Usage

The Cloudflare Worker exposes a stateless Streamable HTTP MCP endpoint:

- `GET /health` — Unauthenticated liveness probe (`{"ok":true,"service":"osv-mcp"}`).
- `POST /mcp` — JSON-RPC 2.0 MCP endpoint, protected by `Authorization: Bearer <MCP_AUTH_TOKEN>`.

### Client Configuration

```json
{
  "mcpServers": {
    "osv": {
      "type": "http",
      "url": "https://<worker-name>.<your-subdomain>.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer <MCP_AUTH_TOKEN>"
      }
    }
  }
}
```

### Exposed MCP Tools

| Tool | Purpose | Key Parameters |
| --- | --- | --- |
| `query_vulnerability` | Query vulnerabilities for one package version, purl, or commit | `package_name` + `ecosystem` (+ optional `version`), `purl`, or `commit` |
| `query_vulnerabilities_batch` | Batch query multiple packages/commits in one call | `queries`: array of query objects |
| `get_vulnerability` | Fetch full OSV advisory record by ID | `id` (OSV, GHSA, or CVE identifier) |

### Validation Rules

- Provide at least one of `purl`, `package_name` + `ecosystem`, or `commit`.
- `commit` and `version` cannot be combined.
- `purl` cannot be combined with `package_name` or `ecosystem`.
