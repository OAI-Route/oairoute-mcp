# Claude Code

```bash
claude mcp add --transport http oairoute-docs https://www.oairoute.com/mcp
```

Check that it is registered:

```bash
claude mcp list
```

Remove it:

```bash
claude mcp remove oairoute-docs
```

If the endpoint is not deployed yet, the command will register but calls will fail with 405. See [DEPLOY.md](../DEPLOY.md).
