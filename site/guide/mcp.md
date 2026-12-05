# MCP

## uTerm's own server

Every agent starts knowing it runs inside uTerm. Optionally it also gets uTerm's MCP server, so it can **read your sessions and their history, your diagrams, and the schemas of your saved databases**. Each session has its own token; the server only listens on `127.0.0.1`.

## External servers

You can add your own MCP servers. They are **HTTP only**: uTerm does not run other programs for you, the rest is external. They work with Claude Code, Codex and Kiro (for Kiro, uTerm writes its own `mcp.json` entries and keeps track of which ones it owns).

## Accent

The MCP pane has its own green accent so it reads apart from the rest.
