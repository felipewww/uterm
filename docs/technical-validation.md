# Technical validation (Milestone 0)

Everything below was **executed on this machine** (Ubuntu 25.10, Ryzen 7 / 16 threads, 32 GB, GTX 1650 (4 GB; unused until the GPU test below),
Docker 29.4, Node 22.23) unless it is explicitly listed under *Not tested*. Versions: Claude Code 2.1.328,
Codex CLI 0.169.0, Electron 45.4, node-pty 1.1.0, xterm.js 6.0, whisper.cpp (official image, `small.en`),
Chatterbox 0.1.7 (`ChatterboxTurboTTS`, PyTorch 2.6.0 CPU, Python 3.11).

## 1. Real CLIs in node-pty + xterm.js — PASS
- Claude Code and Codex both run inside node-pty (`tests/smoke/agent-smoke.cjs`) and Claude renders correctly in
  xterm.js inside the Electron app (colors, box drawing, bracketed paste, resize, footer, scrollback).
- Gotcha: Claude shows a folder-trust dialog on first use of a directory; uTerm never answers it for you.
- Gotcha (Ubuntu): Electron's SUID sandbox helper must be `root:4755`, otherwise Electron aborts. `dev.sh` falls back to
  `--no-sandbox` for development only and prints the manual `sudo` command; we never run sudo for you.

## 2–3. Claude hooks and MessageDisplay — PASS (with one important finding)
Hooks are injected per process with `claude --settings <file>`, so `~/.claude/settings.json` is untouched. Observed live:
`SessionStart, UserPromptSubmit, PreToolUse, MessageDisplay, PostToolUse, Stop, SessionEnd` all arrive with
`session_id`, `transcript_path`, `cwd`. `MessageDisplay` carries `message_id, index, final, delta`; in the captured turns
each short message arrived as one batch (`index 0, final true`). Multi-batch streaming was **not** observed live (short
messages); aggregation of multiple/out-of-order/duplicate/empty-final batches is covered by unit tests.

**Finding — async hooks arrive out of order.** Even by hook-process start time, `PreToolUse` started ~17 ms *before* the
`MessageDisplay` of the sentence preceding it, and `Stop` can be received before the last `MessageDisplay`. Design
consequences (all implemented and tested against the recorded fixture `tests/fixtures/claude-turn.json`, replayed in several
shuffled arrival orders):
1. Hook scripts stamp a monotonic start time; main re-sorts events in a 200 ms window (`ReorderBuffer`).
2. Classification can't rely on "tool use follows message". A completed message is a *candidate*: it becomes **progress** on
   the next message, on tool activity, or after a 1 s grace period; it becomes **final** when `Stop.last_assistant_message`
   matches. The same text is never spoken twice.
3. `--session-id <uuid>` pre-assigns the native session id for new sessions (confirmed equal to hook `session_id`).

## 4. Codex intermediate assistant messages — PASS via transcript tailing
Codex 0.169 writes `~/.codex/sessions/YYYY/MM/DD/rollout-*-<id>.jsonl`. Assistant messages are
`response_item` / `message` / `role=assistant` with `phase: "commentary"` (progress) or `"final_answer"`; `task_complete`
carries `last_agent_message`; prompts are `item_completed` / `UserMessage`. uTerm tails the file read-only (polling,
byte offset) and never replaces the interactive CLI. The native session id comes from `session_meta`; for new sessions the
rollout is discovered by creation time + `cwd`. Captured and scrubbed as `tests/fixtures/codex-turn.jsonl`.
Codex hooks exist (`~/.codex/hooks.json`) but **require a one-time trust review via `/hooks`**; uTerm installs only
`SessionStart`, `PermissionRequest`, `Stop` entries (idempotent merge, backup, clean uninstall — verified against a temp
`CODEX_HOME`) and does not use `--dangerously-bypass-hook-trust`.

## 4b. Kiro CLI — PASS via session-log tailing (kiro-cli 2.34, Linux)
Run live (`tests/smoke/kiro-smoke.cjs`, real `kiro-cli chat` in a PTY, one no-tool prompt, scratch directory):
- Starting a session creates `~/.kiro/sessions/cli/<id>.json|.jsonl|.lock|.history` within ~2.5 s. `<id>.json` carries `session_id`,
  `cwd`, `created_at`, `title`; `.lock` carries the process pid. New sessions are discovered by creation time + `cwd`, like Codex.
- `<id>.jsonl` is one `{version, kind, data}` per line: `Prompt`, `AssistantMessage` (content blocks `thinking`/`text`/`toolUse`) and
  `ToolResults`. A turn ends on an `AssistantMessage` without `toolUse`; text before a tool call is progress. Parsed by
  `KiroTranscriptParser`; checked against two real logs (8-message tool session: 1 prompt, 7 progress, 7 tools, 1 final) and a
  synthetic fixture (`tests/fixtures/kiro-session.jsonl`, same structure, invented content).
- `kiro-cli chat --resume-id <id>` reuses the same session files (no new `.json`) and restores the conversation: Resume tails from the end.
- No workspace-trust prompt appeared in a scratch directory.
- **Not detectable:** permission prompts and cancelled turns are not written to the log. Kiro hooks (custom agent config) and ACP
  (`kiro-cli acp`) exist but were not used: a custom agent would change the user's Kiro behaviour, and ACP replaces the CLI UI.
  `~/.kiro` is read-only for uTerm.
- Speech instructions: Kiro has no system-prompt flag, so a NEW session is started as `kiro-cli chat "<instructions + ask for a greeting>"` (first message; resumed sessions already carry it). Run live: Kiro answered with a one-line greeting (it even used a `[happy]` tag) and the Activity hides the priming message (marker `[uTerm voice setup]`). Imported/resumed Kiro conversations that were not started by uTerm do not get the instructions.
- Detection: `kiro-cli` is looked up in PATH **and** the usual install folders (`~/.local/bin`, `/opt/homebrew/bin`, …) because a
  GUI-launched app does not inherit the shell PATH (matters on macOS). Covered by unit tests; not run on macOS.

## 5. Native session id capture and resume — PASS (Claude), partial (Codex)
- Claude: id pre-assigned; the app was restarted, the persisted session showed `CLOSED` (runtime state is never persisted),
  and **Resume** ran `claude --resume <id>` in the stored directory and restored the same conversation.
- Codex: new-session id capture is covered by the fixture test; `codex resume <SESSION_ID>` was verified from `--help`
  (accepts a UUID) but **not executed live**.
- Duplicate protection: a native conversation can't run in two sessions (unit-tested).

## 6–7. Whisper.cpp in Docker — PASS (historical: replaced by the in-app Whisper, see the next section)
Official image (pinned by digest) with `whisper-server`; `small.en` (465 MB) downloaded into a persistent volume by
`setup.sh`. 9.6 s of audio transcribed in **1.8 s (RTF 0.19)**, 3 runs, accurate ("24 tests" for "twenty four"); container RSS **≈650 MB**.
The renderer converts recordings to 16 kHz mono WAV, so no ffmpeg is needed in the STT image.

## 8–10. Chatterbox Turbo on CPU — WORKS, but SLOWER THAN REAL TIME
Measured with `node scripts/benchmark-audio.mjs` (default voice, 6 torch threads, 3 runs after warm-up):

| Text | Audio | Wall (best) | RTF (gen/audio) |
|---|---|---|---|
| 31 chars | 1.76 s | **4.5 s** | 2.54 |
| 76 chars | 4.08 s | 9.3 s | 2.28 |
| 171 chars | 9.68 s | 20.8 s | 2.15 |

- Model load: 63 s on first start (includes ~GBs of download), 8–11 s afterwards. Memory: **≈4.2 GiB** resident.
- Voice profile creation (conditioning from a reference clip): 1.9 s, then cached. Voice switching adds **no measurable
  latency** (default 8.5 s → cloned 7.9 s → default 9.0 s → cloned 7.7 s for the same sentence) and each synth call assigns that
  voice's own conditioning under a lock, so voices never leak between sessions. Cloned output differs from default (verified).
- **The ~2 s time-to-first-audio target is NOT met**: best case ≈4.5 s for a very short sentence, and RTF > 1 means longer
  text cannot stream without gaps. Increasing torch threads 6 → 12 gave no improvement.
- Per the brief, **Turbo remains the selected model** and nothing was silently swapped. Mitigations already in place:
  sentence-level chunking with a short first chunk and pipelined synthesis, a 400-character default speech limit, `<voice>`
  summaries, and progress expiry so stale updates are dropped. If this is unacceptable day-to-day, next steps to evaluate
  *(not done)*: Chatterbox **Nano** (`from_pretrained(nano=True)`, advertised ≈3× real time on 8 cores), Kokoro, or the optional GPU compose profile.

### GPU run (GTX 1650, 4 GB) — measured
Same model and code, `TTS_DEVICE=cuda`, CUDA 12.4 torch wheels, container started with plain device mapping plus the driver libraries
(`libcuda`, `libnvidia-ptxjitcompiler`, `libnvidia-nvvm`, `libnvidia-gpucomp`, `libnvidia-ml`); without the ptxjit library the vocoder fails with
`CUFFT_INTERNAL_ERROR`. Model load 14 s, 2.6 GiB VRAM idle, ~3.0 GiB peak. Results: 98 chars → 2.5 s for 5.7 s of audio (RTF 0.45); 211 chars → 6.2 s for
13.9 s of audio (RTF 0.45). The same ~12-14 s clips took 23-29 s on CPU (RTF 2.0-2.1). CPU profile: ~85% of the time is the T3 token loop (≈14 tokens/s,
real time needs 25); the S3Gen vocoder is ~3 s and watermarking is negligible. Dynamic int8 quantisation of `nn.Linear` gave no gain (GPT-2 uses `Conv1D`).
Quality was not assessed by ear.

## End-to-end checks that passed in the running app
Create session → real Claude → prompt injected with bracketed paste → hooks → reorder → normalization → activity panel
(progress + result) → state IDLE; app restart → session listed as closed → resume; conversational mode → final result
synthesized by Chatterbox and played (`spoken_messages` row stored); events persisted in MySQL (the database at that time; it is SQLite now) and history reloaded.
Bugs found and fixed through this testing: IPC handlers registered after the window loaded; `sessions:select` payload shape
(which also left the renderer deaf to events); window close with live agents left a windowless zombie process.

## Cloud voice (OpenAI, Gemini) — implemented, NOT run against the real APIs
Written from the providers' public documentation and covered by unit tests with a mocked `fetch` (request shapes, key in a header, WAV wrapping of Gemini's 16-bit PCM, error mapping, model discovery, usage totals, cost estimates, router and self-test). Nothing was called with a real key from this development environment: the first real calls are the **Test** buttons in Settings → Cloud voice. Model names (e.g. `gemini-2.5-flash-preview-tts`) and list prices change; both are editable/estimated in the app. Gemini/OpenAI transcription of 16 kHz WAV uploads was not exercised.

## Standard setup without Docker (SQLite, in-app Whisper, system voice, key store) — PARTLY verified
- **Verified on Linux:** unit tests (secret store with a fake cipher, router fallbacks, SQLite stores); the built app started against a copy of the
  real data and loaded the 10 sessions, 347 events, folders and settings imported from the old MySQL by `scripts/import-mysql.mjs`; the Settings → Voice screen
  rendered; saving and removing an API key went through Electron `safeStorage` (keyring available here); keys from an old `.env` moved into the store on first launch;
  Whisper (ONNX) transcribed a sample correctly in about 2 s on this CPU.
- **Not verified:** everything on macOS (the Whisper model/ONNX/sharp packaging, `say` and `afconvert`, Keychain-backed `safeStorage`, speed on Apple Silicon);
  the system voice on Linux here (this machine has no `espeak-ng`, so the app reports it as unavailable); a live Chatterbox server through the new engine setting
  (the client code is unchanged and covered by its unit tests); the fallback to the system voice with a real dead server.

## Kiro CLI 3.x (macOS) — parser verified against real logs, live flow not re-run
- kiro-cli 3.5 stores sessions as `~/.kiro/sessions/<workspace hash>/sess_<id>/{session.json,messages.jsonl}` (2.x used `sessions/cli/<id>.json(l)`), so the 2.x-only
  adapter produced **no activity at all** on a Mac with 3.5. A 3.x parser and folder discovery were added (`kiroV3Transcript.ts`, `listKiroV3Sessions`).
- Checked: unit tests on a synthetic fixture with the same shape, and the parser run over two real 3.5 session logs (prompt, tool, approval, answer and turn-end events come out in order).
  3.x writes approval prompts (`pending_interaction`) and cancelled turns to the log, so those are now detected for Kiro 3.x.
- Not checked: a live Kiro 3.x session inside uTerm after the change, `--resume-id` with a `sess_` id (the flag exists in 3.5, resume was not run), and the 2.x layout on the newer adapter beyond its unit tests.

## Not tested (be skeptical of these)
- Microphone capture (`MediaRecorder` → WAV → STT) in the renderer and the recording shortcut: no human voice available;
  only the STT service and IPC transcription endpoint were exercised.
- Claude `PermissionRequest`, `Notification`, `AskUserQuestion`, `StopFailure`, `PostToolUseFailure` payloads live
  (implemented from the official docs, unit-tested with synthetic payloads).
- Codex hooks (trust flow), Codex permission detection, `codex resume` live, Codex App Server (docs only; not used).
- Kiro: tool-using turns live inside uTerm (only parsed from existing logs), the V3 engine (`--v3`/TUI), macOS paths, permission detection (not possible from the log).
- Multi-session background speaking with real audio, global mute, the listen-again buttons in Activity, VS Code button, window-focus transitions.
- AppImage/deb artifacts (only `electron-builder --linux dir` was built and launched), macOS, GPU profile.

## 1.0.0: key storage and busy terminals
- API keys use Electron's async `safeStorage`. Checked on Linux (gnome_libsecret) with dummy values: data written by the old sync API is read by the async one. The author confirmed their saved keys still show in the dev app on Linux. **Not tested:** macOS Keychain, KWallet, a locked keyring.
- A plain terminal is "busy" when its foreground process group is not the shell's. Tested with a real bash on Linux (`tests/busy.test.ts`). The author confirmed the green title in the dev app on Linux. **Not tested:** the macOS `ps` path.

## Docker tab
- Tested: parsing of `docker ps` output, the IPC input rules and the grouping logic; the panel rendered with fake data; `docker ps` on Linux returns the fields it reads. CPU/memory/image size parsing is tested on sample lines. **Not tested:** the figures in the running app, The delete dialog was rendered with fake data, and `docker inspect` was read from real containers. The deletion plan was computed (not run) for the real stopped containers. The author's first bulk deletion failed before reaching Docker (a Vue Proxy sent over IPC); fixed and checked with a fake that clones its arguments. **Never run by the developer:** start/stop/delete against a real container, dragging in the running app, macOS, very long lists.

## Docker logs tab
- Tested: the `docker logs` arguments, forwarding of both outputs, closing, and the name rule of the IPC input (unit tests with a fake process). On Linux the stream was run read-only against a real running container: the last lines arrived, the follow stayed open, and closing it worked (bytes counted, content not read). The tab was rendered with a fake Docker (1–3 panels, dark and light). **Not tested:** the tab in the running app, reconnection after a real restart, very chatty containers, maximize/close/copy by hand, macOS. The “open in system terminal” button of a log panel: only the command it builds is tested; **no terminal window was opened by the developer**, on Linux or macOS.

## Time record (statistics, step 1: recording only)
- Tested (unit): one row per minute and session, rows surviving a session delete, the working-agent sample (waiting, shells, closed and silent ones excluded), folder paths, the estimate from old events, and the schema 1 → 2 upgrade filling it once. The upgrade was run on a **copy** of a real database and the daily totals looked plausible.
- Limits: past days are an estimate (prompts and agent messages only; no plain terminals; the folder each session has today). A prompt a CLI submits by itself counts as yours. An interrupted agent whose state stays "working" stops counting after 2 minutes without output. The Logs tab is not counted.
- **Not tested:** recording in the running app (typing/click/scroll signals, the 20 s sample), macOS.

## Statistics: calculations and screen (step 2, not yet reachable in the app)
- Tested (unit): joining pauses of up to 5 minutes, no double counting of parallel sessions, comparisons with the same hour of yesterday and last week, minutes per hour, folder colours. The screen (`PersonalView.vue`) was rendered with **made-up data** in dark, light and narrow widths. Folder colours and the day ramp passed the palette validator (some light-theme hues are below 3:1, so every mark also has a name or a value as text).
- **Not tested:** with real recorded data, inside the app, tooltips and clicks by hand.

## Personal tab (step 3, wired)
- The whole app was rendered with a fake bridge fed by the rows of an upgraded **copy** of a real database (estimated days only). **Not tested:** the tab in the running app, and live recording: at the time of writing the real database held only estimated rows.
- Later: the built app was run on Linux in an isolated profile (headless): typing in a new plain terminal wrote one recorded (not estimated) row, and the Personal tab showed it. **Still not tested:** an agent session being recorded, click and scroll signals, macOS.

## Linux dock (1.1.0)
- Cause found on Ubuntu GNOME (Wayland): the installed app identified its window as `uterm`, which only the development launcher declared (`StartupWMClass=uterm`), so a pinned icon ran `dev.sh` and failed (`npx: not found`). Now `desktopName` is `uterm-desktop` (installed) and the development run is `uterm-dev`.
- Verified: window names of the packaged build and of a development run, on Wayland and X11, and the `.desktop` file inside the built `.deb`. **Not tested:** pinning and clicking in the dock after installing, and the new development launcher started from the dock.

## Diagrams (phase 1: flows with zoom)

- Each open diagram is a tab in the centre; they are created from the "New" dialogs (Home cards, "+" buttons) and listed in the sidebar inside their project (drag to move, right-click to rename, duplicate, move or delete). Vue Flow canvas; model in `src/shared/diagrams.ts`, table `diagrams` (schema version 3, document stored as JSON), `SqliteDiagramStore`, IPC `diagrams:*` validated with zod. A diagram opened from a step belongs to that step (one per step) and takes its project; deleting or duplicating a diagram includes the diagrams inside it; deleting a step keeps its zoom, which re-attaches if the deletion is undone.
- Tested (unit): save/read, one zoom per step, trail, delete with children, duplicate with children, move between projects, damaged document opens empty.
- Checked in a plain browser page (not Electron) with a fake `window.echo`: render in carbon and light themes, add a box, name it, undo, connect two boxes by dragging, open a zoom and the breadcrumb; the sidebar cards (right-click menu, move by simulated drag and drop, rename in place) and the New dialogs were rendered the same way. **Not tested:** the installed/dev app itself, the real IPC round trip, large diagrams, ER diagrams (phase 2), export, macOS.

## Diagrams: element palette, colours, icons and tables (ER)

- The side palette lists elements by group (Workflow, Data, General, Cloud) with search; click adds at the centre, drag drops where released. Catalog and icons live in `src/renderer/diagramCatalog.ts`; the icons are drawn for uTerm (not the providers' official artwork) and take the element's colour. A saved diagram stores only the element id (`cloud-vm`), its colour id and its text, so the look can change later.
- Old `start`/`end` nodes open as the `terminal` element (green / grey). Any element can be recoloured (9 colours, dark and light) and renamed (double-click).
- Tables: name, columns (name, type, none/PK/FK), a connection dot on each side of every column, and arrow ends `1`, `N`, `0..1`, `0..N`. Deleting a column removes the arrows that were on it.
- Tested (unit): the migration of start/end, the save/read round trip of colours, columns and arrow ends, and that the IPC schema rejects ids and cardinalities that are not ours (`tests/diagrams.test.ts`).
- Checked in a plain browser page (not Electron, fake `window.echo`): the palette and 30+ elements rendered in dark and light; adding a table from the palette, adding and renaming a column, cycling its key, selecting an arrow and its ends, and that autosave sent the columns and ends. **Not tested:** dragging from the palette with a real mouse, drawing a relation between two columns by hand, large diagrams, the installed app, macOS.

## Diagrams: element style, resizing, decision shape

- Any element can be given a fill, a border (colour, width, none/solid/dashed/dotted), an icon colour and a text colour from the Style panel, over the colour preset; colours are `#rrggbb` and validated on save. Notes and steps can be resized by their handles and the text wraps inside; the size is saved. Decision is now a rounded diamond of equal sides with its text below (same layout as the service cards).
- Tested (unit): the schema accepts size and style and rejects non-hex colours and absurd sizes. Checked in a plain browser page with a fake `window.echo`: resizing a note by dragging the handle (200x100 to 152x172, saved), the wrapped text, the Style panel changing fill, border width and line (saved), a pre-styled EC2 element, and the decision rendering. **Not tested:** the native colour picker in the installed app, resizing a step, diagram export, macOS.

## Diagrams: copy, cut, paste, duplicate

- Ctrl/Cmd+C, X, V and D act on the selected elements and the arrows between them; pasting gives new ids and steps each paste 24px down and right. The clipboard lives for the run, so it works across diagrams and tabs, but it is not the system clipboard.
- Tested (unit): `cloneSelection` (new ids, only inner arrows, deep copy). Checked in a plain browser page: copy/paste, repeated paste and duplicate add the right elements, and the save has them. **Not tested:** multi-element selection with a real Ctrl-click (my script's Ctrl-click selected one element, so copying an arrow along with its elements is covered by the unit test only), macOS Cmd, the installed app.

## Diagrams: icon gallery, own elements, imported SVG

- **Where the icons come from:** drawn for uTerm (line paths on a 24 grid, `diagramCatalog.ts` and `diagramIcons.ts`); no icon library and no provider artwork. The palette now offers Workflow, Data and General; the old Cloud/AWS/Azure ids still draw (hidden group) so old diagrams keep their icon.
- **My elements:** a library (table `diagram_library`, schema version 4) of elements you make: gallery icon or imported SVG, name, colour, optional fill/border/icon/text colours. A diagram stores only the icon id, name and colours of what it uses, so editing or deleting a library element does not change diagrams. Gallery icons are `ic-<id>` elements; imported ones are `svg-<id>`.
- **Imported SVG:** sanitised before it is kept (drawing elements only; scripts, `foreignObject`, images, event handlers, external links and `url()` references removed; `<a>` wrappers unwrapped; max 100 KB; needs a viewBox or width/height) and shown through an `<img>` data URL, which cannot run scripts. It keeps its own colours (it does not take the element colour). **Deleting an imported icon makes diagrams that use it show a plain box.**
- Tested (unit): library save/update/remove and the IPC schema limits. Checked in a plain browser page: a hostile SVG (script, onload, foreignObject, external image, javascript link, external `use`) came out clean, creating two elements, adding them to a diagram and saving. **Not tested:** the sanitiser in unit tests (there is no DOM in the test environment), the real file picker in Electron, macOS, SVGs that rely on `<style>` blocks or text (those parts are dropped).

## Edge bars (show/hide the side panels)

- A narrow bar on each edge, like the tool windows of an IDE: left has Sessions, right has Activity, Commands, Computer and Docker. Clicking the icon of what is showing hides the panel, clicking another icon shows that one; the lit icon says what is open. Activity and Commands are disabled when they do not apply (agent vs plain terminal), like the tabs. The earlier hide buttons and folded strips were removed. Not remembered between runs.
- Checked by mounting the whole renderer in a plain browser page with a fake `window.echo`: toggling Sessions, hiding and switching the right panel, and the centre widening accordingly. **Not tested:** the real app, macOS, with live sessions in the panels.

## Data models (MER)

- a second kind of thing, "Data model" (an entity-relationship model, MER), with its own button in the New dialog and its own Home card, apart from Diagram. It has its own screen (not the flow canvas): tables with columns (name, type, PK, FK, NN, UQ, AI), relationships between columns (1:1, 1:N, N:M, each end optional or not; an older N:1 line is turned into 1:N when opened), with the circle on the line following whether the foreign key is NOT NULL, and ON DELETE / ON UPDATE per foreign key drawn in crow's-foot notation, a properties panel on the right, undo/redo and autosave. No colours, no zoom, no copy/paste (yet).
- Saved as plain structure in the same `diagrams` table (`kind = 'er'`, doc `{ tables, relations }`), so it can be exported later (JSON Schema, TypeScript types) without parsing any drawing. Nothing is exported today. The type of a column is free text and is not checked against any database.
- Connecting two columns makes a 1:N relationship and marks the target column FK (changing the type later does not unmark it). Deleting a column deletes the relationships on it.
- **Diagrams module:** diagrams and data models are a module of their own: a button on the left edge bar, their own sidebar with their own groups (folders with `scope = 'diagrams'`), and their own tabs and tab groups. The sessions module shows only terminals and agents. Database schema 5 adds the folder scope; folders that held diagrams are copied into the diagrams list and the diagrams move to the copies. Tested: folder scope rules and the migration (unit). Not tested: the real window (module switching, drag between groups, tab groups per module).
- **Domain tables:** a table can be marked as a domain (lookup) table: purple header with a `domain` tag, and a seed-data grid (rows as text, keyed by column id, up to 500 rows) saved with the table. Nothing generates or runs the seed yet; it is only stored for a future export. Values are not checked against the column types.
- Tested (unit): create/save/read back of a model, copy keeps the kind, relationship type from its ends, IPC schema limits (`tests/diagrams.test.ts`). Checked in a plain browser page (fake `window.echo`): the model renders, connecting two columns with the mouse, changing the relationship type, adding a column, toggling a flag, and the save carrying all of it. **Not tested:** the real app (IPC, database), macOS, large models, dragging tables onto each other.

## Databases module (PostgreSQL and MySQL)

- **What it is:** a module of its own, like Diagrams: a button on the left edge bar, its own sidebar (connections as containers that open into schemas, tables and columns), its own SQL tabs, and a color in Settings → Colors. Connect with host, port, database, user and password only; SSL is a switch (encrypts, does not verify the server's certificate); a connection can be read-only (the session itself is read-only on the server).
- **Where things live:** connections in the local database (schema 6, table `db_connections`, no password); the password in the encrypted key store under `db:<connection id>` (never returned to the window); drivers `pg` and `mysql2` run in the main process only, and the window sees results through zod-validated IPC.
- **Light by design:** a query stops after 30 seconds and returns at most 100 rows, or up to 1000 when the query has its own top-level LIMIT (the rest are left out, and the window says so; the server still sends them all, the app cuts them). Stop asks the server to cancel (`pg_cancel_backend`, `KILL QUERY`) from a second connection. A DELETE or UPDATE with no WHERE asks for a second click. Rows can be edited (see below); no SSH, no pagination yet.
- **Tested against real servers (not part of the suite, they need ports):** PostgreSQL 17 and MySQL 8.4 in throwaway containers: test, list schemas and tables, columns with primary keys, SELECT, UPDATE with affected rows, read-only refusing a write, Stop cancelling `pg_sleep` and `SLEEP`, a wrong password failing with a message. Found and fixed: Postgres dates shifting with the local time zone (now returned as the server wrote them); MySQL's `SLEEP` returning 1 when killed (now reported as cancelled); MySQL 8's `caching_sha2_password` refused over plain TCP (the app says to turn on SSL, and does not allow public key retrieval).
- **Tested (unit):** the "no WHERE" rule, table preview quoting, value conversion, connection input validation, the saved-connection store, the password's name in the key store.
- **Not tested:** the real window (module switching, the tree, the editor in the installed app, SSL against a managed cloud server, a server that drops the connection mid-session).

### Databases: completion, results strip, pins, tabs and history

- **Completion:** the SQL editor suggests keywords, schemas, tables and (after a dot) columns. The names come from one `information_schema` query per connection (capped at 20,000 columns), loaded when a SQL tab opens and refreshed by Reload tables. Tested live: that query on PostgreSQL 17 and MySQL 8.4.
- **Results strip:** the result of the tab on screen shows along the whole bottom of the window (under the list and the side panel), only when there is something to show; its height is dragged and not saved.
- **Pins:** a result can be pinned and stays while other queries run; Reload runs its query again on its connection and replaces what it shows; up to 12, not saved between runs (results can be large).
- **Tabs:** SQL tabs are named by double-click and kept in `localStorage` (the text and name, never the results); they come back after the first list of connections loads, and tabs of a deleted connection are dropped.
- **History:** every run (and failure) on a connection goes to the local database (schema 7, `db_history`): newest first, the same text run again moves up instead of repeating, 500 per connection, removed with the connection. The History button in the SQL tab lists it; clicking one puts its text in the editor.
- **Tested (unit):** the history store (order, repeat, limit, per connection, clear). **Not tested:** the real window (completion in the installed app, restoring tabs after a real restart, pins across connections). Queries are stored as typed, so a literal in a query (a token, a password) is kept in the history; the local database is not encrypted.

### Data model: lines of the selected table

- Selecting one table in an ER diagram lights every line that touches it (its own foreign keys and those pointing at it) in the accent color, thicker, with the key columns on both ends lit; the other lines fade to about a fifth. Selecting a line, several tables or nothing goes back to the normal look.
- **Not tested** in the real window; typecheck and lint only.

### Databases: deleting tables

- **Selecting:** Ctrl/⌘-click a table toggles it, Shift-click takes a range, in one schema at a time; plain click clears the selection and opens the editor; Esc clears it. A bar at the bottom of the list shows "N selected" with Delete…. Right-click a table: "Delete table…", or "Delete N selected tables…" when it is part of the selection. Views are not selectable for deletion.
- **Confirming:** a dialog shows the connection (name, driver, user@host:port), the database (MySQL) or schema (PostgreSQL, with its database), and the list of tables; the default button is Cancel (Esc and clicking outside also cancel). A tick "also delete what depends on them" (PostgreSQL `CASCADE`; on MySQL foreign key checks are off for that drop only) is off by default; when the server refuses because other tables point at these, the message says to tick it.
- **How:** one `DROP TABLE a, b` with every name quoted (all or none on PostgreSQL); a read-only connection refuses; open editors of the dropped tables are closed; the list and the suggestions are read again; History records it.
- **Tested live (PostgreSQL 17 and MySQL 8.4, not in the suite):** one and several tables, a name with odd characters, the refusal for a table that others point at, forced drop, a missing table in the list (nothing dropped on both), read-only refusal. **Not tested:** the selection and the dialog in the real window (seen in a headless browser).

### Databases: the table editor and creating tables

- **Opening it:** clicking a table in the list opens its editor in a tab (one tab per table); a SQL tab with its rows is now in the right-click menu ("Show rows"), not on the click. The tab is kept between runs.
- **Editing:** every column with name, type, PK, auto (identity / AUTO_INCREMENT), NN and default; add, drop (marked, can be undone) and rename columns; rename the table. Nothing runs until "Apply": the exact statements are shown, with a warning for each that loses data (drop column, change of type, SET NOT NULL, a new primary key) and a second click for those. PostgreSQL applies them in one transaction (all or nothing); MySQL cannot undo DDL, so they run in order and the message says how many were applied when one fails. Types and defaults you type are checked against a short list of shapes (no second statement can ride in a field); a default read from the database is never re-checked unless you change it.
- **Foreign keys:** listed under the columns (name, the table it points to, the column pairs, ON DELETE / ON UPDATE), and an `FK` mark on each column that is part of one. Add one (including composite), change one (it is dropped and made again), or drop one; the statements are in the same review. A key on a column you are dropping is flagged. Header text of the key is `ALTER … ADD CONSTRAINT … FOREIGN KEY`; the server decides if the data fits and says so.
- **New table:** right-click a schema (or a single-schema connection) → "New table…": columns, keys, defaults; shows the CREATE TABLE, runs it, or opens it in a SQL tab first.
- **Tested live (PostgreSQL 17 and MySQL 8.4, not in the suite):** reading a composite foreign key with its actions, changing its actions, dropping it; create, reading back, add/drop/rename/change type/null/default/identity, moving the primary key (MySQL first stops the auto counter, which it requires), renaming the table, a failing batch rolling back on PostgreSQL and stopping half-way on MySQL with the right message. **Tested (unit):** the generated statements and the checks. **Not tested:** the editor and the dialog in the real window (the layout was seen in a headless browser), indexes (not shown), a foreign key to a table in another schema from the list (it is listed only for the connection's known schemas), very wide tables.
- **Not done:** indexes and other constraints (unique/check), foreign keys in the New table dialog, reordering columns, dropping a table, charset/collation, a column's comment.

### Databases: creating a schema or database

- **What it does:** right-click a connection → "New schema…" (PostgreSQL) / "New database…" (MySQL), a name, Create. Runs `CREATE SCHEMA` / `CREATE DATABASE` with the name quoted (never pasted in), refuses on a read-only connection, and shows the server's own message when it says no (no permission, already exists). The list reloads and the new, empty schema shows. History records it. A MySQL database with no tables is now listed too (from `information_schema.schemata`).
- **Tested live (PostgreSQL 17 and MySQL 8.4, not in the suite):** create, a hostile name (`we"ird; DROP SCHEMA sales`) staying a literal name, "already exists" messages, read-only refusal, the empty database showing in the list. **Not tested:** the dialog and menu in the real window, a user without CREATE permission. **Not done:** choosing a charset/collation, dropping or renaming a schema.

### Databases: reading a schema into a data model

- **Choosing tables:** the menu opens a dialog listing the schema's tables (all picked at first): a filter, "Pick all / Clear" (of what the filter shows), the model's name, and "Also bring the tables they are related to" (one step through foreign keys, on when you narrowed the list). Verified in a headless browser; not in the real window.
- **What it does:** right-click a schema (or the connection, when it has one schema) → "Export … to a data model". The main process reads the tables (not views) with their columns, types, NOT NULL, defaults, primary and single-column unique keys, auto-increment and foreign keys, builds a new ER diagram (one relation per foreign key, parent 1 → child N, or 1:1 when the child column is unique; one per composite key) and opens it in Diagrams. Related tables are placed next to each other. Only read queries; nothing is written to the database. Up to 200 tables; foreign keys to other schemas are left out and counted in the message.
- **Tested live (PostgreSQL 17 and MySQL 8.4, not in the suite):** serial/identity, varchar/numeric/array/timestamp types, unsigned and auto_increment, unique and composite keys, views left out. **Tested (unit):** the model built from the rows (columns, relations and their kind, layout without overlap, composite and outside keys). **Not tested:** the menu and the opened diagram in the real window, very large schemas, enums/domains and check constraints (not carried over), a second export of the same schema (it makes another diagram).

### Databases: the statement under the cursor, and editing cells

- **Run:** Ctrl/Cmd+Enter (and the Run button) runs the selected text, or else the statement the cursor is in. A statement ends at a `;` that is not inside a string, a quoted name, a comment or a `$$` block; the one that will run is marked with a bar when the text has more than one. Tested (unit): the splitting and the choice of statement, including `;` inside text and comments, and a cursor between two statements.
- **Editing cells:** double-click a cell, type, Enter; the cell turns amber. "Review N changes" shows the UPDATEs, and "Run query" runs them. Only for a plain SELECT from one table (no JOIN, GROUP BY, DISTINCT, UNION or subquery) on a connection that is not read-only, with the table's whole primary key in the result; the key columns themselves are not editable. Otherwise the strip says "read-only" and why, on hover.
- **How it is written:** the window sends the table, the key and the new text; the main process checks the table's real primary key and columns, builds one parameterized UPDATE per row (`$1` / `?`: nothing typed is part of the SQL) and runs them in one transaction; an UPDATE that touches other than exactly one row undoes everything. After it saves, the query runs again so the grid shows what is in the database. Each save adds a line to the history.
- **Tested live (PostgreSQL 17 and MySQL 8.4, not in the suite):** changing text, dates and NULL, a hostile text staying literal, a key given as text finding its integer row, a value that changes nothing still counting as one row, a missing row undoing the whole batch (and the connection still working after), a table with no key, a column that is not there, a key given partially, a read-only connection refusing, and a value the column cannot take keeping the rest unchanged.
- **Tested (unit):** quoting and parameter order of the UPDATE, the review text, the input schema, what counts as an editable query. **Not tested:** the real window (typing in a cell in the installed app, long text, editing a result that was pinned).
- **Not done:** inserting or deleting rows, editing a join, editing a table without a key, editing the key. Edits waiting in a result are lost when a new run replaces that result (Reload warns first).

## MCP (agents know uTerm, uTerm's own MCP server, your servers)

- **What the agents are told:** a short, factual context (they run inside uTerm; only the user answers permission prompts; the session id; a `uterm` tool server may be listed). Given always, before the voice rules, to Claude (`--append-system-prompt`), Codex (`developer_instructions`, skipped when you have your own) and Kiro (first message of a new session). Claude and Codex also get it on resume; a resumed Kiro does not.
- **The server:** Streamable HTTP, JSON replies, loopback only, one token per session (plus an app token in a 0600 file for tools with no session). Tools: `uterm_about`, `list_sessions`, `get_session_history`, `list_diagrams`, `get_diagram`, `list_database_connections`, `get_database_schema` (read), `create_flow_diagram`, `create_data_model` (need "Allow tools that create"). Passwords are never returned; schema reads use the saved password inside the main process.
- **Settings:** Settings > MCP: switch uTerm's server and each of its tools, allow writing, add or edit servers of your own (an HTTP address + headers; never a command: uTerm runs no program for them, and an older saved command server is deleted on start) for Claude Code, Codex and/or Kiro, switch them off, remove them (two clicks). Their secrets are stored encrypted, shown only as a count, kept when you edit without retyping. For Kiro, uTerm writes the address and `${VAR}` header references into `~/.kiro/settings/mcp.json` (only entries it owns, tracked in its data folder; a same-name entry of yours is left alone and reported) and passes the values in the environment of the Kiro process. Kiro's docs say `${VAR}` is expanded in headers at runtime; not yet seen working in a real Kiro.
- **Restart:** a toolbar button restarts a running agent on the same conversation (stop, then start with `--resume`), because servers are read at start.
- **Tested (unit):** protocol (auth, DNS rebinding, versions, notifications, tool list by settings, session identity, errors), diagram building and layout, launch arguments for Claude and Codex (TOML/JSON quoting, token not in Codex's arguments, no `command` ever), the manager (servers per agent, secrets, name rules, Kiro file merge without touching other entries or a damaged file, 0600 files), and the Kiro bridge over real stdio (token from the environment, fallback to the files, empty server when uTerm is off).
- **Tested live:** a real Claude Code (2.1.337) connected with `--mcp-config`, called `uterm_about` and returned the session title. A real Codex (0.171) connected, listed the tool and tried to call it; it was stopped by its own approval policy (the test ran with approvals off, which is the point: nothing is auto-approved).
- **Not tested:** the Settings screen and the restart button in the real window; Kiro itself (the `~/.kiro/settings/mcp.json` entry, and whether Kiro passes the environment to the bridge; the bridge falls back to files if it does not); a user server of your own end to end; creating a diagram from a real agent and seeing it appear.

## Cloud sync (desktop/src/main/cloud here; the server is in the private uterm-pro repo)

Tested here: the API against a real MySQL 8.4 (12 unit and 39 end-to-end tests, run in uterm-pro: sign-in with PKCE, one-time codes, refresh rotation and reuse detection, device removal,
ownership isolation, atomic versioned saves including 20 simultaneous saves where exactly one wins, tombstones, the WebSocket handshake, channels,
catch-up, one resource channel per socket); the sync engine with two simulated computers and an in-memory cloud (21 tests: opt-in, offline, retry,
conflict, resolution, rename, removal, stop syncing); and the whole path end to end with two simulated computers over real HTTP and WebSocket
against the API and MySQL (`desktop/tests/live`, run on request). Not tested: Google itself (the dev sign-in stands in), a real Electron window
with the new interface, a production deployment, HTTPS/WSS, and more than one API instance.

**Shared folder** (`folderRemote.ts`, `folderRealtime.ts`): 12 tests of the folder itself (choosing a folder, versions, the 409, ten saves from two writers at the same moment where exactly one wins each time, a stale lock, removals and tombstones, a missing folder, unsafe ids) and 7 of the engine with two simulated computers sharing a folder (appearing and loading, live edit, conflict, offline and back, never replacing an unlinked local diagram, same content linking, sync now). The same 19 also ran on a real sshfs mount of a Mac from the Linux machine (all passed in under 8 s). Not tested: a process on the Mac writing at the same time, a real Electron window with the folder interface, SMB or NFS, clocks more than a minute apart.

**Cloud and folder at once (bridge):** `tests/syncBridge.test.ts` (6 tests, three simulated computers, also run on an sshfs mount of the Mac). The cloud side in these tests is a second folder, not the real API. Not tried: the bridge against the real API, the updated account window in Electron, and the upgrade of a database that already used the folder-only version.

## Projects and knowledge base (`desktop/src/main/projects`, `main/cloud/projectSync.ts`)

Verified by tests: indexing, rename with link rewriting, external changes, path and symlink escapes, preview without raw HTML,
MCP isolation between projects, folder sync between two installations (conflicts, missing folder, mass removal, attachments),
and a live run of two installations against the local API and MySQL, including a 3.5 MB attachment.

Checked by hand in the running app (Linux, isolated profile): create project, document preview, diagram tab, terminal in the
project folder, module switching, settings dialog, and that a Claude Code process receives the project context. Driven by a script
with real input events: `@` links, find in a document, graph drag and zoom persistence, graph search, renaming agents, statistics,
opening on Projects.

**Not tested:** macOS; Codex and Kiro receiving the context; an agent actually calling the project MCP tools; database query tab
inside a project; image paste in the interface; graph with hundreds of nodes; conflict dialog for documents in the
interface; the new API types in production (not deployed).

Known limits: starting
a session does not wait for a sync to finish; documents have no per-file sync badge.

## Tasks (`desktop/src/main/tasks`, `main/cloud/taskSync.ts`, `main/mcp/taskTools.ts`)

Verified by tests: card order, My Focus sections, history and numbering, reminders (once per date), MCP isolation between projects and
the write permission, sync between two installations through a shared folder (merge, conflict, removals, local projects, duplicate
numbers), and a live run of two installations against the local API and MySQL.

Driven by a script in the running app (Linux, isolated profile): My Focus, drag between columns, list selection, the project's board, the task dialog (description preview, checklist, notes, tags,
related items) and the filters.

**Not tested:** macOS; the desktop notification itself and clicking it; an agent actually calling the task tools; reordering checklist items by drag; thousands of tasks in the interface; a task sync against the production API (the `task` resource is deployed there).

## Meetings (`desktop/src/main/meetings`)

Verified on Linux (GNOME/Wayland, PipeWire 1.4.7) on 2026-12-07:
- Unit tests: two tracks on one time line with pause and a lost source, recovery with a truncated file, full disk, removal, muted start,
  shared-folder sync between two stores, voice grouping, reading `.vtt` / `.docx` and finding their offset.
- Real app on a virtual PipeWire device: record, bookmark, note, rename a mark while recording, indicator in another module, stop,
  playback of both tracks, seek, transcription (spoken sample recognised), voices told apart and named, search, project tab.
- Used by the author: recording on Linux and macOS, and transcription with the Fast model of a video with several people.
- Encoding cost: about 3 s of CPU for 10 minutes of one track.

**Not verified:** screen capture, video clips and their playback, cropping; global shortcuts actually firing (registration succeeded);
the Balanced and Accurate models, Portuguese, long recordings; muting in a real meeting; meeting sync over a real shared folder
between two computers; a transcript file really produced by Teams, and aligning one with real audio.

## ChatGPT access

Tested: the tool set and its project scoping, the backups, the token on the local server (`tests/chatgpt.test.ts`), and that the bundled tunnel-client-runtime 0.0.22 accepts the flags uTerm uses and is copied into a Linux package (`electron-builder --dir`). The macOS binaries are downloaded and checksum-verified, never run. A throwaway stdio server was written to from ChatGPT (Plus) through the tunnel. uTerm behind the tunnel was written to from ChatGPT with a separately downloaded full tunnel-client; The bundled runtime variant was then tried the same way by the owner and connected (Linux, run from source). Not tested: macOS.

## GitHub Copilot CLI

Checked against Copilot CLI 1.0.123 on Linux, with the real CLI: `--session-id` starts a session with the id given; the instructions folder in `COPILOT_CUSTOM_INSTRUCTIONS_DIRS` (`.github/instructions/*.instructions.md`; an `AGENTS.md` there was not applied) reaches the model; the MCP file is read and the server is called with its token; `user.message`, `assistant.message`, `tool.execution_start` and `permission.requested` are written to `events.jsonl` while it waits. Unit tests cover the log parser and the launch. Not tried: a Copilot session inside the running uTerm window, resuming from uTerm, importing, whether auto-approved tools also write `permission.requested`, macOS.
