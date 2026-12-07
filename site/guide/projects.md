# Projects and knowledge base

A **project** joins three things: a folder on your computer, a knowledge base written in Markdown, and the agents working on it.
It is not a code editor. It works without an account and without a network.

<Shot name="projects.png" alt="A project's sidebar and its knowledge graph" caption="Documents, diagrams and models of a project, and how they connect." />

## Create one

uTerm opens on **Projects**, the first icon of the left bar, on the project you used last. Press **+**, give it a name and choose its folder (it may hold several repositories). In its settings you can also give it an icon or initials and a colour, which its sidebar takes.
uTerm keeps the project's documents in its own data folder, starting with `CONTEXT.md`: nothing is created inside your project folder.

`CONTEXT.md` is where the project starts: its agents read it first and the graph is centred on it. You write it; it cannot be
renamed or deleted. Link your other documents from it.

Each project has its own tabs: agent sessions, terminals, documents, diagrams, database queries, the graph and statistics. Switching
projects stops nothing, and the tabs come back after a restart. The sidebar keeps agents and terminals in lists of their own;
double-click one (or its tab) to rename it.

## The knowledge base

Plain `.md` files, so any other editor can open them.

- Editor with preview, or the preview alone; saved as you type. Paste an image to attach it. **Ctrl/Cmd+F** finds in the document.
- Tables, checklists (`- [ ]`, `- [x]`), code blocks and images are drawn. Footnotes, math, Mermaid and raw HTML are not.
- `[[name]]` links to another document; type `[[` for suggestions. `[[folder/name]]` and `[[name|text]]` work too.
- Type `@` (or `@.`) to search the documents, diagrams and data models, and insert a link to the one you pick.
- A link in red does not exist yet: click it to create the document.
- **Links** shows what points to the open document.
- Renaming or moving a document inside uTerm updates the links to it.

If a file changes outside uTerm while you are editing it, you choose which version stays.

## The knowledge graph

**Knowledge graph**, in the project's sidebar, draws how documents and diagrams connect: arrows go from the document that has the
link to what it points at, and `CONTEXT.md` is marked. Double-click opens a node. Drag nodes to arrange them: their places, and your
zoom, are kept on this computer. **Ctrl/Cmd+F** searches names and the text inside documents. The panel in the corner shows or hides
each kind of node.

## Agents

The project folder is only a reference for the agents: uTerm does not list or edit its files. A session started in a project runs
in that folder and is told what the project is, which repositories it holds, to read their READMEs, and given the context document.
Through uTerm's [MCP server](./mcp) it can search, read and write the documents, follow links and read the project's diagrams and
database schemas. It also reads the history of the project's other sessions (you can turn that off in the project settings). It does not reach
other projects through that server. This does not restrict what the agent can read on disk with
its own tools.

## Tasks

**Tasks** in the project's sidebar opens a board with this project's [tasks](./tasks); **+** beside it creates one here.

## Sync (optional)

On by default for a new project when you are signed in or have a sync folder; turn it off in the project settings. Documents, the context document, folders, associated diagrams and the project's tasks go to your cloud account, your
shared folder, or both. Attachments are a separate switch (up to 4 MB each).

On the other computer the project appears with its documents. Choose a folder there to see files and start agents.

Never synced: source code, agent sessions and their histories, database connections and passwords, folder paths and open tabs.

A file changed in two places is never overwritten: you are asked. Removing a project from one computer sends its documents there to the
system trash, leaves your project folder alone and keeps the synced copy.

## Statistics

The chart button at the top of the project's sidebar shows your time and the agents' time on it: today, this week, a calendar of the last six months, the hours of a day and the split by agent. It counts time in the project's sessions and terminals (not editing documents or diagrams), is recorded on this computer only, and never keeps what was typed.

The chart button at the top of the list of projects shows the same figures for all of them together, split by project.
