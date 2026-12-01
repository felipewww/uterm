import { minuteOf } from '@shared/minutes'

/** An agent that was silent longer than this is not assumed to have been working all along. */
const MAX_SILENCE = 15 * 60_000

export interface PastEvent { sessionId: string; type: string; at: number }
export interface PastMinute { minute: number; sessionId: string; user: boolean; agent: boolean }

/**
 * An estimate of the minutes before the app started recording them, from the messages it kept. You: the minute of each prompt.
 * The agent: from a prompt until it finishes, asks something or fails, as long as it kept saying something.
 */
export function estimateMinutes(events: PastEvent[]): PastMinute[] {
  const out = new Map<string, PastMinute>()
  const row = (sessionId: string, minute: number) => {
    const key = `${sessionId} ${minute}`
    let r = out.get(key)
    if (!r) out.set(key, (r = { minute, sessionId, user: false, agent: false }))
    return r
  }
  const workingSince = new Map<string, number>() // session → time of its last sign of work
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    const last = workingSince.get(e.sessionId)
    if (e.type === 'USER_PROMPT_SUBMITTED') row(e.sessionId, minuteOf(e.at)).user = true
    else if (e.type === 'AGENT_PROGRESS' || e.type === 'TURN_COMPLETED') row(e.sessionId, minuteOf(e.at)).agent = true
    // the stretch that ends here was work, unless it was too long or nothing was running
    if (last !== undefined && e.type !== 'USER_PROMPT_SUBMITTED' && e.at - last <= MAX_SILENCE) {
      for (let m = minuteOf(last); m <= minuteOf(e.at); m++) row(e.sessionId, m).agent = true
    }
    if (e.type === 'USER_PROMPT_SUBMITTED' || e.type === 'AGENT_PROGRESS') workingSince.set(e.sessionId, e.at)
    else workingSince.delete(e.sessionId)
  }
  return [...out.values()]
}
