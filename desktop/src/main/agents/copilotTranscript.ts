import type { EventDraft } from '@shared/events'

/**
 * Read-only interpretation of a GitHub Copilot CLI session log (~/.copilot/session-state/<id>/events.jsonl), written against
 * Copilot CLI 1.0.123 and its published schema. One JSON object per line, `{type, data, timestamp, agentId?}`:
 *   user.message                     the prompt
 *   assistant.message                text, and the tools it asks for
 *   tool.execution_start / _complete
 *   permission.requested             Copilot is waiting for you
 *   assistant.turn_end               one round with the model; the work ends with a round that asked for no tool
 *   abort / session.error
 * Lines with an agentId belong to sub-agents and are not shown.
 */
const QUIET_TOOLS = new Set(['report_intent'])
const line1 = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 160) : '')
const summaryOf = (a: any): string => line1(a?.command) || line1(a?.path) || line1(a?.pattern) || line1(a?.url) || line1(a?.query) || line1(a?.description)

export class CopilotParser {
  private turnId: string | null = null
  private tools = new Map<string, { name: string; summary: string }>()
  private last: { id: string; text: string } | null = null
  private more = false // the latest message asked for tools, so another round follows

  parseLine(line: string): EventDraft[] {
    let o: any
    try { o = JSON.parse(line) } catch { return [] }
    const d = o?.data
    if (!d || typeof d !== 'object' || typeof o.type !== 'string' || o.agentId) return []
    const ts = Date.parse(o.timestamp) || Date.now()
    const common = () => ({ timestamp: ts, turnId: this.turnId })

    switch (o.type) {
      case 'user.message': {
        if (d.agentAuthored || d.isAutopilotContinuation) return []
        const prompt = typeof d.content === 'string' ? d.content.trim() : ''
        this.turnId = typeof o.id === 'string' ? o.id : this.turnId
        this.tools.clear(); this.last = null; this.more = false
        return prompt ? [{ type: 'USER_PROMPT_SUBMITTED', ...common(), payload: { prompt } }] : []
      }
      case 'assistant.message': {
        this.more = Array.isArray(d.toolRequests) && d.toolRequests.length > 0
        const text = typeof d.content === 'string' ? d.content.trim() : ''
        if (!text) return []
        this.last = { id: String(d.messageId ?? o.id), text }
        return [{ type: 'ASSISTANT_MESSAGE_COMPLETED', ...common(), payload: { messageId: this.last.id, text } }]
      }
      case 'tool.execution_start': {
        const name = typeof d.toolName === 'string' ? d.toolName : 'tool'
        const summary = summaryOf(d.arguments)
        this.tools.set(String(d.toolCallId), { name, summary })
        if (QUIET_TOOLS.has(name)) return []
        const out: EventDraft[] = []
        if (this.last) { out.push({ type: 'AGENT_PROGRESS', ...common(), payload: { messageId: this.last.id, text: this.last.text } }); this.last = null }
        if (name === 'ask_user') out.push({ type: 'QUESTION_REQUESTED', ...common(), payload: { question: line1(d.arguments?.question) } })
        else out.push({ type: 'TOOL_STARTED', ...common(), payload: { tool: name, summary } })
        return out
      }
      case 'tool.execution_complete': {
        const t = this.tools.get(String(d.toolCallId))
        if (!t || QUIET_TOOLS.has(t.name) || t.name === 'ask_user') return []
        return [{ type: 'TOOL_COMPLETED', ...common(), payload: { tool: t.name, ok: d.success !== false } }]
      }
      case 'permission.requested': {
        if (d.resolvedByHook) return []
        const r = d.permissionRequest ?? {}
        const t = this.tools.get(String(r.toolCallId))
        return [{ type: 'PERMISSION_REQUESTED', ...common(), payload: { tool: t?.name ?? line1(r.toolName) ?? 'tool', summary: line1(r.fullCommandText) || line1(r.fileName) || line1(r.path) || line1(r.intention) || t?.summary || '' } }]
      }
      case 'assistant.turn_end': {
        if (this.more) return []
        const done: EventDraft = { type: 'TURN_COMPLETED', ...common(), payload: { messageId: this.last?.id ?? null, text: this.last?.text ?? null } }
        this.last = null
        return [done]
      }
      case 'abort': {
        this.last = null; this.more = false
        return [{ type: 'TURN_COMPLETED', ...common(), payload: { messageId: null, text: null } }]
      }
      case 'session.error':
        return [{ type: 'AGENT_ERROR', ...common(), payload: { message: line1(d.message) || 'Copilot reported an error. Check the terminal.', blocker: false } }]
      default: return []
    }
  }
}
