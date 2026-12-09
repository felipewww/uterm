# Agents: sessions and voice

<Shot name="agents.png" alt="The Agents module with a session list and an embedded terminal" caption="Named sessions on the left, the real CLI in the terminal." />

uTerm runs the **real, interactive** Claude Code, Codex CLI, Kiro CLI and GitHub Copilot CLI in embedded terminals, and adds a workspace around them. It never replaces the CLI with a chat, never reads the terminal to guess meaning, and never answers a permission prompt for you.

## Sessions

- Several agents at once, each in its own terminal.
- Named, resumable sessions; import an existing conversation with **＋**.
- Nested folders, and live state: working, needs input, error.
- Several Claude accounts, and plain shells next to the agents.
- Closing a tab in a group keeps its group, so reopening puts it back in place.
- Right-click a session for more actions.

## Activity feed

Prompts, progress, tool calls, approvals and results, read from hooks and session logs, never from the screen.

## Voice

<Shot name="voice.png" alt="The voice recorder with the transcribed text ready to review" caption="Record, review the text, then send." />

- **Input:** Whisper runs inside the app, offline, nothing to install. Record, review the text, send.
- **Spoken replies:** per-session modes (silent, essential, balanced, conversational). The default voice is the system one (`say` on macOS, `espeak-ng` on Linux). You can use a Chatterbox server or a cloud voice instead.
- An agent that finishes or needs you can tell you out loud, so you can look away from the screen.

## Optional

- **English coach:** off by default.
- **Cloud cost estimate:** off by default.
