# Meetings

Record a meeting from any app, mark the moments that matter, and go through it afterwards, alone or with an agent.
**Meetings stay on this computer**: they are never synced, and no agent reads one unless you allow it.

::: warning Ask first
Recording other people may need their consent, and your company may forbid it. uTerm shows no one else that it is recording.
:::

## Record

**Meetings** on the left bar → **New recording**. Choose **Both**, **System audio** or **Microphone**, and the devices. The two bars
show what each source hears before you start: speak, and play something in the meeting app.

While recording, a bar stays on screen in every module, with the time, the levels, pause and stop. It warns when a source stops
delivering, when there is only silence, and when the disk is filling up. If uTerm closes unexpectedly, what had reached the disk is kept.

- **Use headphones.** With speakers the microphone also hears the others.
- **Linux** needs PipeWire (`pw-record`).

## Mark moments

| | Default shortcut |
|---|---|
| Start or stop | `Ctrl/Cmd+Alt+R` |
| Bookmark | `Ctrl/Cmd+Alt+B` |
| Screenshot | `Ctrl/Cmd+Alt+S` |
| Start or end a video clip | `Ctrl/Cmd+Alt+V` |

Shortcuts work from other apps and can be changed in the settings of the Meetings sidebar. Notes (Markdown) are typed in the meeting.
Nothing is ever captured on its own: only when you press a button or a shortcut. The first screenshot or clip asks which screen or window;
the same one serves the rest of that meeting. To keep only a region, open the screenshot and drag over it.

## Review

The player shows both tracks with their volumes, speed, zoom and your marks. The screen follows the audio: the last screenshot, or the
clip of that moment. Everything has a time: click a mark or a line of the transcript to go there; **⧉** copies a link you can paste in a document.

## Transcribe

**Transcribe** runs Whisper on this computer, after the recording; lines say **You** (microphone) or **Others** (system audio). Pick the
language, and the model: **Base** comes with the app and is fast but weak for meetings; **Small** and **Large v3 turbo** are much better
and are downloaded once. Double-click a line to correct it. Export as Markdown, text or SRT. Speakers within "Others" are not told apart.

## Discuss with an agent

**Discuss** starts Claude Code, Codex or Kiro about the meeting; **Review with agent** also prepares a request for a summary, decisions,
open questions and action items, which you send. Both ask first, because what the agent reads goes to its provider.

The agent reads through uTerm's [MCP server](./mcp), only what it needs. What it writes stays under **Analyses** for you to edit, and the
tasks it proposes become [tasks](./tasks) only when you accept them. A project's agents reach that project's allowed meetings only.
Whether an agent can look at screenshots depends on the agent.

Saving an analysis to a project's knowledge base is your choice; uTerm warns when that project is [synced](./cloud).
