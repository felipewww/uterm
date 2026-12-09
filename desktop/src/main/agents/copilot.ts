import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { stateDir } from '../config'
import { copilotMcpConfig, mcpEnv } from '../mcp/launch'
import type { AgentAdapter, AgentObserver, LaunchInput, LaunchSpec, ObserverContext } from './adapter'
import { CopilotParser } from './copilotTranscript'
import { run, searchPath, which } from './exec'
import { TranscriptTail } from './transcriptTail'

export const copilotSessionsDir = (): string => join(process.env.COPILOT_HOME ?? join(homedir(), '.copilot'), 'session-state')

export class CopilotAdapter implements AgentAdapter {
  readonly type = 'copilot' as const
  readonly label = 'GitHub Copilot CLI'
  readonly capabilities = {
    preassignedSessionId: true,
    intermediateMessages: 'transcript' as const,
    permissionRequests: 'transcript' as const,
    interactiveQuestions: 'none' as const,
    notes: [
      'Messages, tool activity and permission requests come from read-only tailing of the session log (~/.copilot/session-state). Your Copilot configuration is not touched.',
      'Switching conversation inside Copilot (/resume, /new) is not followed: open a new uTerm session instead.'
    ]
  }
  /** the native id of each uTerm session launched in this run */
  private ids = new Map<string, string>()

  constructor(private dir = join(stateDir(), 'copilot')) {}

  async detect() {
    const path = await which('copilot')
    if (!path) return { installed: false }
    let version: string | undefined
    try { version = /\d+\.\d+\.\d+/.exec(await run(path, ['--version']))?.[0] } catch { /* leave undefined */ }
    return { installed: true, path, version }
  }

  async buildLaunch(i: LaunchInput): Promise<LaunchSpec> {
    const path = (await which('copilot')) ?? 'copilot'
    const id = i.nativeSessionId ?? randomUUID()
    this.ids.set(i.sessionKey, id)
    // the same flag starts a session with this id and resumes it
    const args = ['--session-id', id]
    const own = join(this.dir, i.sessionKey)
    mkdirSync(own, { recursive: true, mode: 0o700 })
    const env: Record<string, string> = { ECHO_TERM_SESSION_ID: i.sessionKey, ECHO_TERM_AGENT: 'copilot', ECHO_TERM_SOCKET: i.socketPath }
    // npm installs it as a script that needs `node`, which sits next to it and is not on the PATH of an app started from the desktop
    env.PATH = [dirname(path), searchPath()].join(delimiter)
    if (i.instructions) {
      // no system-prompt flag: an instructions folder of this session's own, added to the ones Copilot reads
      mkdirSync(join(own, '.github', 'instructions'), { recursive: true })
      writeFileSync(join(own, '.github', 'instructions', 'uterm.instructions.md'), `---\napplyTo: "**"\n---\n${i.instructions}\n`, { mode: 0o600 })
      env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS = [process.env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS, own].filter(Boolean).join(',')
    }
    const mcp = i.mcp ? copilotMcpConfig(i.mcp) : null
    if (mcp) {
      // in a file only the owner reads, so the token is not on the command line
      const file = join(own, 'mcp.json')
      writeFileSync(file, mcp, { mode: 0o600 })
      args.push('--additional-mcp-config', `@${file}`)
    }
    return { file: path, args, newNativeSessionId: i.nativeSessionId ? undefined : id, env: { ...env, ...(i.mcp ? mcpEnv(i.mcp) : {}) } }
  }

  createObserver(ctx: ObserverContext): AgentObserver {
    let tail: TranscriptTail | undefined
    return {
      onHook() { /* Copilot has no uTerm hooks: everything comes from the session log */ },
      start: () => {
        const id = ctx.resumedNativeId ?? this.ids.get(ctx.sessionId)
        if (!id || !ctx.claimNativeId(id)) return
        const file = join(copilotSessionsDir(), id, 'events.jsonl')
        const parser = new CopilotParser()
        ctx.setTranscriptPath(file)
        ctx.emit({ type: 'SESSION_STARTED', nativeSessionId: id, payload: { source: ctx.resumedNativeId ? 'resume' : 'startup', transcriptPath: file } })
        // the log appears with the first message; resuming never replays what is already there
        tail = new TranscriptTail(file, (l) => parser.parseLine(l).forEach((e) => ctx.emit(e)), { fromEnd: !!ctx.resumedNativeId })
        tail.start()
      },
      stop() { tail?.stop() }
    }
  }
}
