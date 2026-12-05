# Deploy the MCP endpoint

The server is a Cloudflare Pages Function. It runs on the same Pages project as `www.oairoute.com`.

## Why this is needed

A POST to `https://www.oairoute.com/mcp` currently returns `405 Method Not Allowed`. That means the Function is not part of the active deployment — the path is falling through to the static site. Deploy it before announcing the endpoint.

## Steps

1. Copy [`src/mcp.js`](./src/mcp.js) to `functions/mcp.js` in the Pages project that serves `www.oairoute.com`.
2. Keep the `functions/` directory at the project root. Cloudflare Pages picks up `functions/**` as Functions; it is not a static file.
3. Deploy the project.
4. Verify the initialize handshake:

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

   Expect HTTP 200 and a `result` with `serverInfo.name = "oairoute-docs"`.

5. Verify the tool list:

   ```bash
   curl -sS -X POST https://www.oairoute.com/mcp \
     -H 'Content-Type: application/json' \
     -H 'Accept: application/json, text/event-stream' \
     -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
   ```

6. Verify a tool call:

   ```bash
   curl -sS -X POST https://www.oairoute.com/mcp \
     -H 'Content-Type: application/json' \
     -H 'Accept: application/json, text/event-stream' \
     -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_docs","arguments":{}}}'
   ```

## Requirements

- `https://docs.oairoute.com/llms.txt` and `https://docs.oairoute.com/llms-full.txt` must be reachable.
- No secrets or environment variables are required.
- The handler is stateless. Do not add a Durable Object unless you need sessions.

## Rollback

Remove `functions/mcp.js` and redeploy. The path falls back to the static site.
