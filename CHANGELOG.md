# Changelog

What changed in each version of uTerm, newest first. The format follows [Keep a Changelog](https://keepachangelog.com), and versions follow
[Semantic Versioning](https://semver.org): a new feature raises the second number, a fix the third, and the first is for a change that
breaks how existing data or setups work.

The text of a version is what its GitHub Release shows (`scripts/release-notes.sh`), so keep each heading as `## [x.y.z] - YYYY-MM-DD`.

## [2.6.0] - 2026-12-09

### Added
- **GitHub Copilot CLI** as a fourth agent, next to Claude Code, Codex and Kiro: sessions you can name and resume, import of the
  conversations you already have, activity and permission requests read from its session log, uTerm's own MCP server, and your own MCP
  servers. uTerm does not touch your Copilot configuration.
- **ChatGPT access** through OpenAI's Secure MCP Tunnel: ChatGPT can write documents, diagrams and tasks into the projects you choose. The
  tunnel program ships inside the app. Off by default; it deletes nothing. See [the guide](https://felipewww.github.io/uterm/guide/chatgpt).
- **Meetings, forgotten recordings:** an alarm (a sound, a notice and a notification of the system) when nothing is heard for a time you
  choose, from 20 to 900 seconds; **I'm here** and **Don't ask again** on the recording bar; an optional stop by itself after 2 to 20
  alarms nobody answers, and a **stopped by uTerm** flag on those meetings.
- **Meetings home:** numbers, search, meetings grouped by date, and time per day and per project.
- **Markdown links** written the standard way, `[title](file.md)`, now draw their arrow in the graph, like `[[ ]]`, and are rewritten when a
  file is moved or renamed.
- **Diagrams:** the default line shape for all diagrams, left button to select several elements and right button to move the canvas,
  edits applied to every selected element, text style (size, bold, italic, color), transparency of fills and borders, and resizing by one
  side.

### Changed
- **Tasks is the first module and the home of uTerm.** My Focus fills the whole area, and the numbers at the top filter the list.
- **Settings by module.** The settings of the system (theme, volume, colors, MCP, usage, database) stay in the bar at the edge; the Agents,
  Meetings and Tasks settings open from the gear of each module, as dialogs.
- Meetings sound detection looks at loudness over a fraction of a second, not at the highest peak, so the hiss of an open microphone
  no longer counts as someone being there.
- The New session dialog fits four agents on a row, and the settings icon is a gear.

### Fixed
- Dashed and dotted borders of diagram elements no longer show a thin solid line under them.
- Selecting with a box in a diagram no longer selects the arrows connected to the elements.

### Not tested
- The macOS package has never been run, and the Copilot integration has only been used with Copilot CLI 1.0.123 on Linux. The macOS build is
  unsigned.

## [2.5.0] - 2026-12-07
### Added
- Meetings: sync through a shared folder (never the cloud), speakers told apart, Teams transcripts, and muting the microphone in a recording.

## [2.4.0] - 2026-12-07
### Added
- **Meetings:** record the computer's audio and your microphone, review, transcribe, and bookmark, screenshot and clip.
- **Tasks:** personal tasks and follow-ups across projects.

## [2.3.0] - 2026-12-06
### Added
- **Projects** with a knowledge base, and cloud sync of diagrams (Google account, a shared folder, or both).

## [2.1.1] - 2026-12-05
### Added
- Logo in the left bar, macOS icon and a project site.

## [2.1.0] - 2026-12-05
### Added
- Databases: creating schemas and tables, foreign keys, deleting tables, and a new editor look.

## [2.0.0] - 2026-12-04
### Added
- **Databases:** a module for PostgreSQL and MySQL with a schema tree, query tabs, a SQL editor with completion, and cell editing.
- Diagrams as a module of their own, with data models (entity-relationship) and the right panel in every module.

## [1.1.0] - 2026-12-01
### Added
- Personal tab and a Docker tab with container logs; a fix for the Linux dock icon.

## [1.0.1] - 2026-11-26
### Changed
- Flat colors for tab groups.

## [1.0.0] - 2026-11-26
### Added
- Colors, a calmer design, busy-terminal marks and asynchronous key storage.

## [0.1.1] - 2026-11-23
### Added
- Expressive tags for Gemini and OpenAI voices, per-provider voice style and a single Test with an editable phrase.

## [0.1.0] - 2026-11-20
### Added
- First version: real, interactive agent CLIs in embedded terminals, a structured activity feed, voice in and out, and a local database.
