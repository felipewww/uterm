# Architecture

```
Electron Renderer (Vue 3 + xterm.js)  ── IPC (contextIsolation, restricted preload, zod-validated) ──  Electron Main
   sessions · terminals · activity · voice bar · audio playback                    │
                                                                                    ├─ PtyManager ── node-pty ── claude / codex / kiro-cli (native, on the host)
                                                                                    ├─ AgentAdapters (Claude, Codex) → AgentObserver
                                                                                    ├─ HookServer (Unix socket, 0600) ← hooks/*/hook.mjs  ┐ structured
                                                                                    ├─ Codex rollout tailer (read-only)                    ┘ channel
                                                                                    ├─ EventBus → SessionManager (runtime state), Activity, VoicePolicy, persistence
                                                                                    ├─ AudioQueue (global, priority) → SpeechRouter → system voice · TtsClient (optional Chatterbox server) · cloud
                                                                                    ├─ NativeStt (Whisper via ONNX, in-process) · cloud STT
                                                                                    ├─ SecretStore (API keys, OS-encrypted)
                                                                                    └─ SQLite (node:sqlite, one file in the app's data folder)
```
The PTY channel (bytes in/out of the real CLI) and the structured channel (hooks/transcripts → events) never mix: no
screen scraping is used for semantics.

## Layout
`desktop/src/main` (backend), `src/preload` (bridge), `src/renderer` (Vue), `src/shared` (types, IPC schemas).
`services/tts` is a small FastAPI app: the optional Chatterbox server.
`hooks/` holds the forwarder (`claude/hook.mjs`, shared by Codex), JSON templates and the installer.

## Key decisions
- **UI framework:** the brief's stack says Vue 3 while its diagram says "React UI"; Vue 3 was used.
- **Claude hooks via `--settings`** (not `~/.claude/settings.json`): zero interference with user config, hooks apply only to
  uTerm-launched processes, and unmanaged sessions can't leak events (no `ECHO_TERM_SESSION_ID` ⇒ the script exits).
- **Correlation:** the PTY gets `ECHO_TERM_SESSION_ID` (internal UUID) in its environment; hook envelopes carry it, so two
  sessions in the same directory never mix. Claude's native id is pre-assigned with `--session-id`; Codex's is read from the rollout.
- **Reorder buffer + turn tracker** (see technical-validation.md) because async hooks are unordered.
- **Voice policy is a pure function**: `SPEECH_MATRIX[mode][kind]`, foreground = selected session **and** focused window.
  The queue re-evaluates policy before synthesis, between chunks, and whenever selection/focus/settings change.
  Background items are prefixed with the session title. Questions/permissions/blockers (1) > finals (2) > progress (3);
  higher priority interrupts; a cut-off final is replayed once; progress expires and is dropped at turn end; dedupe by message id.
- **Speech text is deterministic:** `<voice>…</voice>` wins; otherwise fenced code, diffs, shell lines, stack frames, tables, bare
  paths and URLs are removed and the prose is cut at a sentence boundary (default 400 chars). Permission requests are
  spoken generically ("I need your permission to run a command") — raw commands are never read.
- **Transcript safety:** text goes in via bracketed paste with ESC stripped; never into `WAITING_FOR_PERMISSION`/`WAITING_FOR_INPUT`
  (unless the user presses Send a second time); auto-submit only from `IDLE`; each draft is bound to the session selected
  when recording started. Nothing ever answers a permission prompt.
- **Persistence:** runtime state (`STARTING…CLOSED`) is memory-only, so a restart can't show dead processes as running. If the SQLite file
  cannot be opened the app falls back to an in-memory repository, shows a warning, and terminals keep working. Complete conversations are not stored.
- **Databases, 2.1:** structure changes go through the same main-process manager and the same zod-validated IPC. The pure planning lives in `src/shared/alter.ts` (the `ALTER` steps, their problems and which are risky) and `src/shared/reverse.ts`, so it is unit-tested without a server; `DbManager` only runs the steps (one transaction on PostgreSQL, one by one on MySQL) and `dropTables` (one `DROP TABLE`, every name quoted, `CASCADE` or foreign key checks off only when asked). The window drafts, reviews and asks for confirmation; it never builds SQL from free text.
- **Databases module (2.0):** the `pg` and `mysql2` drivers live only in the main process (`src/main/databases.ts`); the window talks to them through
  zod-validated IPC and never sees a password (it is in the encrypted key store under `db:<id>`). Light on purpose: 30 s per query, 100 rows shown
  (1000 with the query's own LIMIT), Stop cancels on the server, read-only connections are read-only on the server too. Editing a cell sends the table,
  the key and the new text; the main process checks the real primary key and runs one parameterized UPDATE per row in a single transaction, undoing
  everything if any touches other than one row. Query tabs persist (name and SQL only, never results) and history is per connection.
- **ChatGPT access:** `src/main/chatgpt/`. A second instance of uTerm's MCP server with its own tool set (`tools.ts`: project documents, diagrams and tasks, each call naming one of the allowed projects) and OpenAI's `tunnel-client-runtime` as a child process pointed at it (`bridge.ts`). The key and the local token reach it through its environment, not its command line; the key is kept in the encrypted store (`chatgpt:key`). The binary is pinned by version and SHA-256 in `build/fetch-tunnel-client.cjs` and packaged as a resource.
- **MCP (2.1):** `src/main/mcp/`. uTerm's own server is Streamable HTTP with JSON replies only, on 127.0.0.1 and a random port, written by hand (no SDK). Every call needs
  `Authorization: Bearer <token>` and a loopback `Host` (DNS-rebinding guard); each session has its own token, so a call is tied to the session that made it, and a token
  is forgotten when its session is deleted. Tools are read-only by default; the ones that create need "Allow tools that create", and each can be switched off. Agents get
  servers at launch, never by editing their config: Claude `--mcp-config`, Codex per-process `-c mcp_servers.…` (the token travels in `ECHO_TERM_MCP_TOKEN`, not in the arguments).
  Kiro has no such flag, so uTerm adds one `uterm` entry to `~/.kiro/settings/mcp.json` (never touching the others) that runs a small bridge script from uTerm's data folder.
  Servers you add are only an HTTP address plus headers (uTerm starts no program for them; they run elsewhere); the headers are kept in the encrypted key store (`mcp:<id>`).
  Claude and Codex get them as launch arguments. Kiro reads its own list, so uTerm adds an entry `{url, headers}` for each server given to Kiro, whose header values are `${UTERM_MCP_<NAME>_<HEADER>}` references (Kiro expands `${VAR}` in headers at runtime): the values travel only in the environment of the Kiro process uTerm starts, never in the file. uTerm keeps the list of names it wrote (`mcp/kiro-owned.json`) and changes or removes only those; an entry of the same name that is not uTerm's is left alone and reported. A running agent reads its servers only when it starts: the toolbar's
  Restart stops it and resumes the same conversation.
- **Recording shortcut** is an in-app (focused-window) shortcut; a global OS-level shortcut is a later option.
- **Audio is optional:** STT/TTS failures surface as toasts/status-bar state and never touch terminals.

- **One floating menu.** Every right-click / floating menu uses `FloatMenu.vue` (placement, stays inside the window, optional header) and `MenuItem.vue` (icon, label, hint, key, danger); the look is in `design/primitives.css` (`.menu*`). A new menu must use them, not its own markup.

## Tasks
`src/shared/tasks.ts` holds the pure rules (My Focus sections, card order as a fractional string rank, three-way merge, zod inputs);
`src/main/tasks/` stores them in SQLite (`tasks`, `task_events` for notes and history, `task_counters` for the readable numbers) and
sends the follow-up reminders; `src/main/mcp/taskTools.ts` gives agents the tools, scoped to the session's project. A task is identified
by a UUID; `PREFIX-NNN` is only its readable name. Tag colours are kept in the window's local storage.

## Meetings
`src/main/meetings/`: on Linux the main process records with `pw-record` (system monitor and microphone, 24 kHz mono each), encodes Opus
(`opusscript`) and writes Ogg page by page, so the window can reload or change module and a crash keeps what was written. On macOS the window
captures and hands over the samples. Time is milliseconds of recorded audio; a track that falls behind is padded with silence. Transcription
runs in a `utilityProcess` (`sttWorker.ts`) over windows of up to 30 s. Files are served to the player by `uterm-meet://`. The window only
captures the screen (`renderer/meetingCapture.ts`). `sync.ts` copies marked meetings through the shared folder only (`meetings/<id>/meeting.json` written after `files/`); task links, project and agent permission are local.

## Capability differences
| | Claude Code | Codex CLI |
|---|---|---|
| Native id | pre-assigned (`--session-id`) | read from rollout `session_meta` |
| Progress messages | `MessageDisplay` hook | rollout `phase: commentary` |
| Final result | `Stop.last_assistant_message` | `task_complete.last_agent_message` |
| Permission requests | `PermissionRequest` hook | hook only, needs one-time `/hooks` trust |
| Interactive questions | `AskUserQuestion` via `PreToolUse` | not exposed → visual only |
| Speech instructions | `--append-system-prompt` (optional setting) | `-c developer_instructions=…` per process (skipped if you set your own in config.toml); Kiro: sent as the first message of a new session |
