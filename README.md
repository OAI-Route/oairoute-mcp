# OAIRoute Docs MCP

A remote [Model Context Protocol](https://modelcontextprotocol.io) server for the OAIRoute documentation. It lets a coding agent list pages, read a page, or search the full text without scraping the site.

- **Transport:** Streamable HTTP
- **Endpoint (after deployment):** `https://www.oairoute.com/mcp`
- **Stateless:** one POST, one JSON-RPC response. `GET` and `DELETE` return `405`.
- **Data source:** `https://docs.oairoute.com/llms.txt` and `llms-full.txt`

## Tools

| Tool | What it does | Arguments |
|---|---|---|
| `list_docs` | List every documentation page with its Markdown path | none |
| `get_doc` | Read one page by Markdown path | `path`, e.g. `api/text/chat-completions.md` |
| `search_docs` | Keyword search across the full documentation | `query`, `limit` (1–10, default 5) |

## Install

### Claude Code

```bash
claude mcp add --transport http oairoute-docs https://www.oairoute.com/mcp
```

### Codex

```bash
codex mcp add oairoute-docs --url https://www.oairoute.com/mcp
```

### Cursor

Add to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "oairoute-docs": {
      "url": "https://www.oairoute.com/mcp"
    }
  }
}
```

### VS Code

Add to `.vscode/mcp.json`:

```json
{
  "servers": {
    "oairoute-docs": {
      "type": "http",
      "url": "https://www.oairoute.com/mcp"
    }
  }
}
```

### OpenCode

Add to `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "oairoute-docs": {
      "type": "remote",
      "url": "https://www.oairoute.com/mcp",
      "enabled": true
    }
  }
}
```

## Verify

```bash
curl -sS -X POST https://www.oairoute.com/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-06-18",
      "capabilities": {},
      "clientInfo": { "name": "probe", "version": "1.0" }
    }
  }'
```

A deployed server returns HTTP 200 with a JSON-RPC `result` whose `serverInfo.name` is `oairoute-docs`.

## Deploy status

The source is in this repository. **The current `www.oairoute.com` deployment does not include the function yet** — a POST to `/mcp` returns 405. Follow [DEPLOY.md](./DEPLOY.md) before announcing the endpoint.

## How it works

- The function fetches `llms.txt` and `llms-full.txt` from `docs.oairoute.com` and caches the full text in memory for 10 minutes per isolate.
- `get_doc` only allows paths under `api/`, `guide/`, `integrations/` and `support/`, and rejects `..`.
- Search scores distinct query terms first, then title hits, then occurrence count.

## Limits

- Maximum request body: 64 KB
- Search limit: 1–10 (default 5)
- Read-only: the server does not call the model API and needs no secret.

## Registry

`server.json` follows the official MCP Registry schema for a remote server:

- Name: `io.github.oai-route/oairoute-docs`
- Remote: `https://www.oairoute.com/mcp` (`streamable-http`)

## License

MIT — see [LICENSE](./LICENSE).
