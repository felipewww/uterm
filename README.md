<p align="center">
  <img src="docs/images/icon.png" alt="uTerm" width="160">
</p>

<h1 align="center">uTerm</h1>

<p align="center">
  <a href="https://felipewww.github.io/uterm/"><img alt="Read the documentation" src="https://img.shields.io/badge/%F0%9F%93%96%20Read%20the%20documentation-felipewww.github.io%2Futerm-8f9bff?style=for-the-badge"></a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-5ac8ff?style=flat-square"></a>
  <img alt="Linux and macOS" src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS-6fb0ff?style=flat-square">
  <img alt="Electron and Vue 3" src="https://img.shields.io/badge/Electron%20%2B%20Vue%203-8f9bff?style=flat-square">
  <img alt="local-first" src="https://img.shields.io/badge/local--first-b58cff?style=flat-square">
</p>

<h3 align="center">A local-first desktop workspace for talking to your coding agents, by keyboard or by voice.</h3>

uTerm runs the **real, interactive [Claude Code](https://www.anthropic.com/claude-code), [Codex CLI](https://github.com/openai/codex),
[Kiro CLI](https://kiro.dev)** and [GitHub Copilot CLI](https://github.com/features/copilot/cli) in embedded terminals and adds named, resumable sessions, folders, a structured activity feed,
spoken updates when an agent finishes or needs you, and voice input. It is a workspace around the CLIs, not a replacement:
uTerm never answers a permission prompt for you and never puts a chat UI between you and the agent.

> 📖 **Full documentation, guides and install steps: [felipewww.github.io/uterm](https://felipewww.github.io/uterm/)**

## Features
- **Projects:** a folder, a knowledge base in Markdown with `[[links]]` and a graph, and the agents working on it. Every project starts at its `CONTEXT.md`, which its agents read first; through uTerm's MCP server they search, read and write the documents. Works without an account; sync is optional.
- **Tasks:** your own work and follow-ups across projects: My Focus, board and list, Markdown descriptions, checklists and history; agents reach them through MCP. Works without an account; sync is optional.
- **Meetings:** record system audio and microphone (mute your mic whenever you like), mark moments, transcribe on your computer with the voices told apart, or import a Teams transcript. Recordings never go to the cloud; the ones you mark are copied to your shared folder.
- **Sessions:** several agents at once, each in its own terminal; resume and import existing conversations; nested folders; live state (working, needs input, error); several Claude accounts; plain shell terminals.
- **Voice input:** Whisper runs inside the app (offline, nothing to install). Record, review the text, send.
- **Spoken replies:** per-session modes (silent, essential, balanced, conversational). Default voice is the system one (`say` on macOS, `espeak-ng` on Linux); optionally a [Chatterbox](https://github.com/resemble-ai/chatterbox) server by URL, or Google Gemini / OpenAI with your own API key.
- **Docker:** the right-hand panel lists your containers with CPU, memory and image size, starts, stops and deletes them (one or several, showing the commands first), lets you keep them in groups you name, and follows the logs of up to six side by side in a Logs tab.
- **Project statistics:** your time and the agents' time on each project: today and this week, a calendar of how strong each day was, the hours through the day and where it went, by agent. Recorded on this computer only (times, never what was typed).
- **Diagrams:** flows per project (start, step, decision, end, note), with any step able to open a diagram of its own, as many levels deep as you want. Duplicate a diagram with everything inside it. Stored in the local database.
- **Databases:** connect to PostgreSQL or MySQL with user and password (kept in the encrypted key store, never in the database or the logs). A tree of schemas, tables and columns; query tabs that survive a restart and can be renamed; a SQL editor with completion of tables and columns (after `FROM`, `WHERE`, `AND`, with aliases), Ctrl+Enter to run the statement under the cursor (it ends at `;`) or the selection, and Ctrl+D to duplicate a line. A SQL tab per schema (`+SQL`), create a schema or database from the connection's menu, create a table, a table editor (click a table: columns, types, keys, foreign keys, defaults; review the `ALTER`s, then apply), and deleting tables one by one or several selected, after a confirmation that names the connection and the database, and **Export to a data model**: right-click a schema and uTerm reads its tables, columns, keys and foreign keys and draws them as a data model in Diagrams. Results in a full-width strip: 100 rows by default (up to 1000 with your own `LIMIT`), sort by column, pin a result and reload it, export to CSV. Double-click a cell to edit it, review the `UPDATE`s, then run them in one transaction (plain `SELECT` from one table with a primary key; never on a read-only connection). Per-connection history. Light on purpose: no SSH tunnels, no heavy queries.
- **MCP:** every agent starts knowing it runs inside uTerm and, optionally, with uTerm's own MCP server: it can read your sessions, their history, your diagrams and the schemas of your saved databases (never a password), and, only if you allow it, create diagrams and data models. Add other MCP servers by address (they run elsewhere: uTerm starts no program for them; headers with keys are kept encrypted) for Claude Code, Codex and Kiro, switch any of them off, and restart a running agent on the same conversation to pick up a change. Local only; permission prompts stay with you.
- **ChatGPT:** ask ChatGPT to write documents, diagrams and tasks into the projects you choose, through OpenAI's Secure MCP Tunnel, which ships inside the app. Off by default; it deletes nothing. [Setup](https://felipewww.github.io/uterm/guide/chatgpt).
- **Activity feed:** prompts, progress, tool calls, approvals and results, read from hooks and session logs, never from the screen.
- **English coach** (optional) and a **cloud cost estimate**, both off by default.

## Install
Download the package for your system from the [Releases](https://github.com/felipewww/uterm/releases) page (or from the [site](https://felipewww.github.io/uterm/guide/install)), and run the commands below from the folder where you saved it. To make the packages yourself, see [Build](#build); they are then written to `desktop/release/`.

| Platform | Package | How to install |
|---|---|---|
| Linux | `uTerm-2.6.0.AppImage` or `.deb` | `chmod +x` and run the AppImage, or `sudo apt install ./uterm-desktop_2.6.0_amd64.deb` (rebuilt with the same version: `sudo dpkg -i` instead). Close uTerm first |
| macOS (Apple Silicon) | `uTerm-2.6.0-arm64-mac.zip` | Unzip, move `uTerm.app` to `/Applications`, then `xattr -cr /Applications/uTerm.app && codesign --force --deep --sign - /Applications/uTerm.app` (the build is unsigned) |

Linux, after building (close uTerm first):
```bash
cd desktop/release
sudo dpkg -i uterm-desktop_2.6.0_amd64.deb   # installs or replaces; then open uTerm from the app menu
./uTerm-2.6.0.AppImage                       # or run it without installing
```

You also need at least one agent CLI installed and logged in (Claude Code, Codex, Kiro or GitHub Copilot). On Linux, `sudo apt install espeak-ng` gives the default voice.

## Run from source
Requires Node.js ≥ 22 and `build-essential` (for node-pty). No Docker.
```bash
git clone https://github.com/felipewww/uterm.git
cd uterm
./scripts/setup.sh    # checks prerequisites, installs dependencies and the agent hooks
./scripts/dev.sh      # starts the app; same data and engines as the installed one
```
Diagnostics: `./scripts/doctor.sh`. If Electron aborts with a SUID-sandbox error, `dev.sh` falls back to `--no-sandbox` and prints the manual fix.

## Build
```bash
cd desktop
npm run package        # Linux: release/*.AppImage and release/*.deb
npm run package:mac    # macOS zips, arm64 and x64. Run it on a Mac
```
Cross-building the macOS zip from Linux works with:
```bash
npm run build && MAC_ARCH=arm64 npx electron-builder --mac --config build/mac-config.cjs -c.npmRebuild=false
```
Notes:
- The Whisper model (~77 MB) is bundled into both packages. Fetch it first with `./scripts/fetch-stt-model.sh` if `desktop/build/models` is empty.
- Output goes to `desktop/release/` and is not tracked by git.
- macOS builds are **unsigned and not notarized**, hence the `xattr`/`codesign` step above.

## Use it
- **＋** creates a session or imports an existing conversation. Right-click a session for more actions.
- **Record:** `Ctrl+Shift+Space` (`⌘⇧Space` on a Mac). **Send** the reviewed text: `Ctrl+Enter` (`⌘Enter`), from anywhere in the window.
- **Agents settings** (the gear in the Agents list) → **Voice** has three tabs. *Output* picks the speech engine and voice, *Input* the transcription engine and microphone, *Behavior* the voice modes. The other panes are General, English coach and Status. The system's **Settings** (the gear in the bar at the edge) has General, Colors, MCP, Usage and System; Meetings has its own settings too.
- **API keys** (OpenAI, Gemini) are typed in Agents settings → Voice and stored encrypted by the OS (Keychain, keyring). They never go to the database, the logs or the agents. Costs shown are estimates; your provider's dashboard has the real bill.

## Optional: cloud sync

Sign in (Google) to keep the diagrams you choose in step between your own computers. It is off until you sign in, and only the diagrams you pick are sent; terminals, agent history, database connections, passwords and code never are. The server is part of uTerm Pro, a separate private project; the app only needs its address (the account tile at the top of the right bar). If your computers cannot reach the cloud, they can sync through a **shared folder** (a network drive, or a Mac mounted with sshfs): no account, no internet. A computer can use both and pass changes between them. The protocol is in [docs/cloud-sync.md](docs/cloud-sync.md).

## Optional: Chatterbox server
More natural voices and voice cloning, run by you in Docker (about 6 GB of RAM on CPU, or an NVIDIA GPU):
```bash
docker compose up -d tts          # http://127.0.0.1:18090
./scripts/tts-gpu.sh              # GPU flavour (--cpu to go back); ./scripts/stop.sh to stop
```
Then choose **Chatterbox server** in Agents settings → Voice → Output and enter the URL. On a Mac it runs on CPU only and can be slow.

## Data
One SQLite file: `~/.config/echo-term-desktop/data/uterm.db` on Linux, `~/Library/Application Support/uTerm/data/uterm.db` on macOS. Coming from the old Docker/MySQL version: `cd desktop && npm i --no-save mysql2 && cd .. && node scripts/import-mysql.mjs`.

## Development
```bash
cd desktop && npm run typecheck && npm run lint && npm run test
```
`desktop/` is the Electron app, `services/tts` the optional voice server, `hooks/` the agent hook forwarder, `docs/` the design notes ([architecture](docs/architecture.md), [design system](docs/design-system.md)). Add an agent by implementing `AgentAdapter` (`desktop/src/main/agents`). See [CONTRIBUTING.md](CONTRIBUTING.md).

## Status
Young software. Developed on Linux; the macOS build (Apple Silicon) has been used by its author but is unsigned. Windows is not supported. [`docs/technical-validation.md`](docs/technical-validation.md) lists what was measured and what was **not** tested. Bug reports with `./scripts/doctor.sh` output are welcome.

## Privacy and security
No telemetry. Ports bind to `127.0.0.1`, recordings stay in memory, cloud features are opt-in. What leaves your machine, and how to report a vulnerability: [SECURITY.md](SECURITY.md).

## License
[MIT](LICENSE). Third-party components: [THIRD_PARTY.md](THIRD_PARTY.md). uTerm is independent and not affiliated with Anthropic, OpenAI, Google or Amazon.
