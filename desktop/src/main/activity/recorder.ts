import type { RuntimeState } from '@shared/types'
import { minuteOf, type MinuteFlags, type SessionInfo } from '@shared/minutes'

export interface TimeRepo {
  mark(sessionId: string, minute: number, flags: MinuteFlags, info: SessionInfo): void
}

/** A working agent animates its screen; one silent for this long was interrupted without telling anyone. */
const QUIET = 2 * 60_000

/** Turns what happens in the app into minutes. Never throws: statistics must not get in the way of the work. */
export class TimeRecorder {
  private output = new Map<string, number>()

  constructor(
    private repo: TimeRepo,
    private describe: (sessionId: string) => SessionInfo | null,
    private now: () => number = Date.now
  ) {}

  /** You did something in this session: typed, pasted, clicked, scrolled, sent a message. */
  user(sessionId: string): void { this.mark(sessionId, { user: true }) }
  /** Its agent did something. */
  agent(sessionId: string): void { this.mark(sessionId, { agent: true }) }
  /** The terminal printed something (only the moment is noted). */
  sawOutput(sessionId: string): void { this.output.set(sessionId, this.now()) }

  /** Called every few seconds: counts the agents that are working right now. One waiting for you is not working. */
  sample(sessions: Array<{ id: string; agentType: string; running: boolean; runtimeState: RuntimeState }>): void {
    for (const s of sessions) {
      if (s.running && s.agentType !== 'shell' && s.runtimeState === 'WORKING' && this.now() - (this.output.get(s.id) ?? 0) < QUIET) this.agent(s.id)
    }
  }

  private mark(sessionId: string, flags: MinuteFlags): void {
    try {
      const info = this.describe(sessionId)
      if (info) this.repo.mark(sessionId, minuteOf(this.now()), flags, info)
    } catch (err) { console.error('[time record]', (err as Error).message) }
  }
}
