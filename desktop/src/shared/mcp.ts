/** MCP (Model Context Protocol) servers that uTerm gives to the agents it launches: uTerm's own, and the ones you add. */
import type { AgentType } from './types'

/** The agents that can use MCP servers. Plain terminals have no agent. */
export const MCP_AGENTS = ['claude', 'codex', 'kiro'] as const satisfies readonly AgentType[]
export type McpAgent = (typeof MCP_AGENTS)[number]

/** Only HTTP: uTerm runs no program for you. Your servers live elsewhere (a service, a container, another machine) and uTerm only hands their address to the agents. */
export type McpTransport = 'http'

/** A server you added. Its environment variables and headers (which may hold keys) are kept apart, in the encrypted key store. */
export interface McpServer {
  id: string
  /** Letters, digits, `_` and `-`: it becomes part of the tool names the agent sees. */
  name: string
  enabled: boolean
  transport: McpTransport
  url: string
  /** The agents that get it. */
  agents: McpAgent[]
  /** How many headers are saved (their values never leave the main process). */
  secretCount: number
}
export interface McpServerInput {
  id?: string
  name: string
  enabled: boolean
  transport: McpTransport
  url: string
  agents: McpAgent[]
  /** The request headers (for example `Authorization`). Replaces the saved ones when present; absent keeps what is saved. */
  secrets?: Record<string, string>
}

/** What uTerm's own server can do. `write` tools change things in uTerm and are off until you allow them. */
export interface McpToolInfo { name: string; title: string; description: string; write: boolean }
export const INTERNAL_TOOLS: McpToolInfo[] = [
  { name: 'uterm_about', title: 'About this session', description: 'What uTerm is, and which session the agent is running in.', write: false },
  { name: 'list_sessions', title: 'List sessions', description: 'Your sessions: title, agent, folder and whether each is running.', write: false },
  { name: 'get_session_history', title: 'Read a session history', description: 'The recent prompts, replies and tool calls of a session.', write: false },
  { name: 'list_diagrams', title: 'List diagrams', description: 'Your diagrams and data models, with their zooms.', write: false },
  { name: 'get_diagram', title: 'Read a diagram', description: 'The steps and arrows (or the tables and relations) of one diagram.', write: false },
  { name: 'list_database_connections', title: 'List database connections', description: 'The saved connections (never the passwords).', write: false },
  { name: 'get_database_schema', title: 'Read a database schema', description: 'The schemas, tables and columns of a saved connection.', write: false },
  { name: 'create_flow_diagram', title: 'Create a flow diagram', description: 'A new diagram of steps and arrows, laid out for you.', write: true },
  { name: 'create_data_model', title: 'Create a data model', description: 'A new ER diagram: tables, columns and relations.', write: true },
  { name: 'get_project', title: 'Read the project', description: 'Project sessions only: folders, repositories and associated resources.', write: false },
  { name: 'get_project_context', title: 'Read the project context', description: 'Project sessions only: the context document.', write: false },
  { name: 'list_documents', title: 'List documents', description: 'Project sessions only: the knowledge base.', write: false },
  { name: 'search_documents', title: 'Search documents', description: 'Project sessions only: full-text search.', write: false },
  { name: 'read_document', title: 'Read a document', description: 'Project sessions only: one Markdown document.', write: false },
  { name: 'get_backlinks', title: 'Read backlinks', description: 'Project sessions only: what links to a document and from it.', write: false },
  { name: 'get_graph', title: 'Read the knowledge graph', description: 'Project sessions only: how documents and diagrams are linked.', write: false },
  { name: 'write_document', title: 'Write a document', description: 'Project sessions only: creates or replaces a document.', write: true },
  { name: 'list_tasks', title: 'List tasks', description: 'Your tasks (of the session\u2019s project, or the ones of no project).', write: false },
  { name: 'get_task', title: 'Read a task', description: 'Description, checklist, related resources and notes.', write: false },
  { name: 'create_task', title: 'Create a task', description: 'A new task in the session\u2019s project.', write: true },
  { name: 'update_task', title: 'Update a task', description: 'Fields, status, priority, dates and who it waits for.', write: true },
  { name: 'add_task_note', title: 'Add a note to a task', description: 'A note in its history, optionally rescheduling the follow-up.', write: true },
  { name: 'update_checklist', title: 'Change a checklist', description: 'Adds, ticks, rewrites or removes checklist items.', write: true },
  // meetings: only those the user opened to agents; what these write stays with the meeting until the user accepts it
  { name: 'list_meetings', title: 'List meetings', description: 'Meetings you made available to agents.', write: false },
  { name: 'get_meeting', title: 'Read a meeting', description: 'What it holds and the analyses already saved.', write: false },
  { name: 'search_transcript', title: 'Search a transcript', description: 'Lines containing some words.', write: false },
  { name: 'get_transcript', title: 'Read a transcript', description: 'The lines between two times.', write: false },
  { name: 'list_meeting_events', title: 'List marks and captures', description: 'Bookmarks, notes, screenshots and clips.', write: false },
  { name: 'get_meeting_image', title: 'See a screenshot', description: 'A screenshot or a still of a clip.', write: false },
  { name: 'save_meeting_analysis', title: 'Save an analysis', description: 'A Markdown document kept with the meeting.', write: false },
  { name: 'suggest_tasks', title: 'Suggest tasks', description: 'Proposals you accept or dismiss in the meeting.', write: false }
]

export interface McpInternal {
  enabled: boolean
  /** Lets the agents use the tools that create things (see `write`). */
  allowWrite: boolean
  /** Tools switched off one by one. */
  disabledTools: string[]
}
export const DEFAULT_MCP_INTERNAL: McpInternal = { enabled: true, allowWrite: false, disabledTools: [] }

export interface McpState {
  internal: McpInternal
  servers: McpServer[]
  /** Where the internal server listens now, or null when it is off. */
  url: string | null
  /** Whether uTerm's server is registered in Kiro's own list (the only way to reach Kiro). */
  kiro: 'registered' | 'absent' | 'unavailable'
  /** Servers of yours that Kiro did not get because its list already has an entry of that name that is not uTerm's. */
  kiroSkipped: string[]
}

export const MCP_NAME = /^[A-Za-z0-9_-]{1,40}$/
/** The name uTerm's own server goes by in every agent. A server of yours cannot take it. */
export const INTERNAL_NAME = 'uterm'
