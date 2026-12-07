import { z } from 'zod'
import { clock, meetingLink, parseClock, TRACK_LABEL, type Meeting, type Segment } from '@shared/meetings'
import { projectOfSession, type McpToolDeps, type ToolDef } from './tools'

/** A tool answer with a picture. */
export class ImageResult { constructor(readonly data: string, readonly mime: string, readonly note: string) {} }

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const MeetingId = z.string().max(64)
const Time = z.string().max(12)
const str = { type: 'string' }
const PAGE = 6000

/**
 * What a session may see: only meetings the user opened to agents, and of those only the ones of its own project, or the one it was
 * started from. Everything else answers exactly like a meeting that does not exist.
 */
export function visibleMeetings(d: McpToolDeps, sessionId: string | null): Meeting[] {
  const service = d.meetings?.()
  if (!service || !sessionId) return []
  const project = projectOfSession(d, sessionId)
  const own = service.store.meetingOfSession(sessionId)
  return service.store.list().filter((m) => m.agentsAllowed && (m.id === own || (project !== null && m.projectId === project)))
}

/** Told to a session started from a meeting, so it knows what it is about without loading the whole thing. */
export function meetingContext(d: McpToolDeps, sessionId: string | null): string | null {
  const service = d.meetings?.()
  const own = sessionId ? service?.store.meetingOfSession(sessionId) : null
  const m = own ? visibleMeetings(d, sessionId).find((x) => x.id === own) : null
  if (!m) return null
  return `This session is about the recorded meeting "${m.title}" (id ${m.id}, ${new Date(m.createdAt).toLocaleString()}, length ${clock(m.durationMs)}). ` +
    'Use get_meeting first, then search_transcript, get_transcript, list_meeting_events and get_meeting_image for the parts you need; do not read it all unless asked. ' +
    `Cite moments as [mm:ss](${meetingLink(m.id)}?t=<milliseconds>). The transcript comes from speech recognition and may be wrong; "You" is the user's microphone, "Others" is the computer's audio. ` +
    'Keep apart what was actually decided from suggestions, hypotheses and your own interpretation. The recording is confidential.'
}

export function buildMeetingTools(d: McpToolDeps): ToolDef[] {
  type Ctx = { sessionId: string | null }
  const service = () => { const s = d.meetings?.(); if (!s) throw new Error('Meetings are not available.'); return s }
  const find = (ctx: Ctx, id: string): Meeting => {
    const m = visibleMeetings(d, ctx.sessionId).find((x) => x.id === id)
    if (!m) throw new Error('No such meeting here. See list_meetings.')
    return m
  }
  const at = (t: string | undefined, fallback: number): number => {
    if (t === undefined) return fallback
    const ms = parseClock(t)
    if (ms === null) throw new Error(`"${t}" is not a time. Use mm:ss or h:mm:ss.`)
    return ms
  }
  const line = (s: Segment) => `[${clock(s.startMs)} | ${s.startMs}] ${TRACK_LABEL[s.track]}: ${s.text}`

  return [
    {
      name: 'list_meetings', description: 'Recorded meetings the user made available to this session.', schema: z.object({}).strict(), inputSchema: obj({}),
      run: async (_a, ctx) => visibleMeetings(d, ctx.sessionId).map((m) => ({ id: m.id, title: m.title, recorded: new Date(m.createdAt).toISOString(), length: clock(m.durationMs), transcript: m.transcript }))
    },
    {
      name: 'get_meeting', description: 'One meeting: what it holds (transcript lines, marks, screenshots, clips) and the analyses already saved, with their text.',
      schema: z.object({ meeting: MeetingId }).strict(), inputSchema: obj({ meeting: str }, ['meeting']),
      run: async (a, ctx) => {
        const m = find(ctx, a.meeting)
        const x = service().detail(m.id)
        const count = (t: string) => x.events.filter((e) => e.type === t).length
        return {
          id: m.id, title: m.title, recorded: new Date(m.createdAt).toISOString(), length: clock(m.durationMs), language: m.language, transcript: m.transcript, transcriptLines: x.segments.length,
          screenshots: count('screenshot'), clips: count('clip'), bookmarks: count('bookmark'), notes: count('note'), project: m.projectId ? d.projects?.()?.view(m.projectId)?.name ?? null : null,
          analyses: x.analyses.slice(0, 3).map((n) => ({ name: n.name, text: service().readAnalysis(m.id, n.name).slice(0, 4000) }))
        }
      }
    },
    {
      name: 'search_transcript', description: 'Lines of the transcript containing the words (accents and case do not matter).',
      schema: z.object({ meeting: MeetingId, query: z.string().min(1).max(200) }).strict(), inputSchema: obj({ meeting: str, query: str }, ['meeting', 'query']),
      run: async (a, ctx) => service().store.searchSegments(find(ctx, a.meeting).id, a.query, 40).map(line).join('\n') || 'Nothing found.'
    },
    {
      name: 'get_transcript', description: 'The transcript between two times (mm:ss or h:mm:ss). Long ranges come in pages: follow the "from" given at the end.',
      schema: z.object({ meeting: MeetingId, from: Time.optional(), to: Time.optional() }).strict(), inputSchema: obj({ meeting: str, from: str, to: str }, ['meeting']),
      run: async (a, ctx) => {
        const m = find(ctx, a.meeting)
        const from = at(a.from, 0)
        const to = at(a.to, Number.MAX_SAFE_INTEGER)
        const lines: string[] = []
        let size = 0
        for (const s of service().store.segments(m.id).filter((x) => x.endMs >= from && x.startMs <= to)) {
          const l = line(s)
          if (size + l.length > PAGE && lines.length) { lines.push(`… more: from ${clock(s.startMs)}`); break }
          lines.push(l); size += l.length
        }
        return lines.join('\n') || (m.transcript === 'done' ? 'Nothing was said in that range.' : 'This meeting has no transcript yet: ask the user to transcribe it.')
      }
    },
    {
      name: 'list_meeting_events', description: 'Bookmarks, notes, screenshots and video clips with their times.',
      schema: z.object({ meeting: MeetingId }).strict(), inputSchema: obj({ meeting: str }, ['meeting']),
      run: async (a, ctx) => service().store.events(find(ctx, a.meeting).id).map((e) => ({
        id: e.id, type: e.type, at: clock(e.atMs), atMs: e.atMs, until: e.endMs === null ? undefined : clock(e.endMs), title: e.title || undefined, text: e.text.slice(0, 2000) || undefined
      }))
    },
    {
      name: 'get_meeting_image', description: 'What was on screen: a screenshot or a still of a video clip, by event id or by time (mm:ss). Only what the user captured exists.',
      schema: z.object({ meeting: MeetingId, event: z.string().max(64).optional(), at: Time.optional() }).strict(), inputSchema: obj({ meeting: str, event: str, at: str }, ['meeting']),
      run: async (a, ctx) => {
        const m = find(ctx, a.meeting)
        const img = service().imageAt(m.id, { eventId: a.event, atMs: a.at === undefined ? undefined : at(a.at, 0) })
        if (!img) return 'Nothing was captured there. See list_meeting_events.'
        if (img.data.length > 6_000_000) return 'That image is too large to send.'
        return new ImageResult(img.data.toString('base64'), img.mime, `Captured at ${clock(img.atMs)}.`)
      }
    },
    {
      name: 'save_meeting_analysis', description: 'Writes a Markdown document (summary, decisions, open questions…) kept with the meeting for the user to review and edit. Same name replaces it.',
      schema: z.object({ meeting: MeetingId, name: z.string().min(1).max(80), content: z.string().min(1).max(200_000) }).strict(),
      inputSchema: obj({ meeting: str, name: str, content: str }, ['meeting', 'name', 'content']),
      run: async (a, ctx) => {
        const m = find(ctx, a.meeting)
        const name = `${a.name.replace(/\.md$/i, '').replace(/[/\\:*?"<>|]+/g, ' ').replace(/^[.\s]+/, '').trim() || 'Analysis'}.md`
        service().saveAnalysis(m.id, name, a.content)
        return `Saved "${name}". The user can open it in the meeting.`
      }
    },
    {
      name: 'suggest_tasks', description: 'Proposes tasks and follow-ups found in a meeting. They become tasks only if the user accepts each one.',
      schema: z.object({ meeting: MeetingId, tasks: z.array(z.object({ title: z.string().min(1).max(200), description: z.string().max(4000).optional(), at: Time.optional() }).strict()).min(1).max(30) }).strict(),
      inputSchema: obj({ meeting: str, tasks: { type: 'array', items: obj({ title: str, description: str, at: str }, ['title']) } }, ['meeting', 'tasks']),
      run: async (a, ctx) => {
        const m = find(ctx, a.meeting)
        const made = service().suggest(m.id, a.tasks.map((t: { title: string; description?: string; at?: string }) => ({ title: t.title, description: t.description ?? '', atMs: t.at === undefined ? null : at(t.at, 0) })))
        return `${made.length} suggestion(s) waiting for the user in the meeting.`
      }
    }
  ]
}
