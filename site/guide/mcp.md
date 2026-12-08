# MCP

## uTerm's own server

Every agent starts knowing it runs inside uTerm. Optionally it also gets uTerm's MCP server, so it can **read your sessions and their history, your diagrams, your [tasks](./tasks), and the schemas of your saved databases**, and in a project its documents. Each session has its own token; the server only listens on `127.0.0.1`.

Tools that create or change things work only when you allow writing, and each tool can be switched off.

| Tasks | |
|---|---|
| `list_tasks`, `get_task` | read |
| `create_task`, `update_task`, `add_task_note`, `update_checklist` | write |

A project's session reaches only that project's documents and tasks; other sessions reach the tasks with no project. Nothing deletes a task.

## ChatGPT

ChatGPT can work in the projects you choose: see [ChatGPT](./chatgpt).

## External servers

You can add your own MCP servers. They are **HTTP only**: uTerm does not run other programs for you, the rest is external. They work with Claude Code, Codex and Kiro (for Kiro, uTerm writes its own `mcp.json` entries and keeps track of which ones it owns).

## Accent

The MCP pane has its own green accent so it reads apart from the rest.
