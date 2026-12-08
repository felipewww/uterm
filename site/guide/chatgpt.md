# ChatGPT

Ask ChatGPT to write things straight into uTerm: "write this up as a document in project X", "draw that flow", "make tasks out of it".

::: info Coming in the next version
Not in 2.5.0. To use it now, [run uTerm from source](./source).
:::

It goes through OpenAI's [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels). The tunnel program ships inside uTerm; no port is opened to the internet. It works only while uTerm is open.

## Set it up once

1. On OpenAI's [Tunnels page](https://platform.openai.com/settings/organization/tunnels), create a tunnel and copy its ID (`tunnel_…`). If it asks for a ChatGPT workspace, pick yours.
2. In [API keys](https://platform.openai.com/settings/organization/api-keys), create a key with the Tunnels **Read** and **Use** permissions.
3. In uTerm, **Settings → MCP → ChatGPT**: paste both under **Connection**, tick the projects to share and turn the switch on. It should say **Connected**.
4. In ChatGPT, under Plugins, **Add custom MCP server**: connection **Tunnel**, choose your tunnel, no authentication.

After that, the switch is all you need.

Whether ChatGPT may write through a custom server depends on your plan and may change; it worked on Plus when we tried.

## What it can do

- List and create projects.
- List, search, read and write Markdown documents.
- List and read diagrams; create flows and data models.
- List, read, create and update tasks, with notes and checklists.

## What it cannot

- See projects you did not tick (a project it creates is ticked).
- Delete anything. Before a document is overwritten, uTerm keeps the previous text.
- Reach meetings, agent sessions, databases or your source code.

::: warning
What ChatGPT reads goes to OpenAI. Share only the projects you are fine with sending there.
:::
