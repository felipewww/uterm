import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CopilotAdapter } from '../src/main/agents/copilot'
import { CopilotParser } from '../src/main/agents/copilotTranscript'

const line = (type: string, data: object, extra: object = {}) => JSON.stringify({ type, data, id: 'x', timestamp: '2026-01-01T00:00:00Z', ...extra })

describe('GitHub Copilot CLI', () => {
  it('reads a turn with a tool, a permission request and a result', () => {
    const p = new CopilotParser()
    const types = [
      line('user.message', { content: 'do it' }),
      line('assistant.message', { messageId: 'm1', content: 'Looking.', toolRequests: [{}] }),
      line('tool.execution_start', { toolCallId: 't1', toolName: 'bash', arguments: { command: 'npm test' } }),
      line('permission.requested', { requestId: 'r', permissionRequest: { toolCallId: 't1', fullCommandText: 'npm test' } }),
      line('tool.execution_complete', { toolCallId: 't1', success: true }),
      line('assistant.turn_end', { turnId: '0' }),
      line('assistant.message', { messageId: 'sub', content: 'from a sub-agent' }, { agentId: 'a1' }),
      line('assistant.message', { messageId: 'm2', content: 'Done.', toolRequests: [] }),
      line('assistant.turn_end', { turnId: '1' })
    ].flatMap((l) => p.parseLine(l))
    expect(types.map((e) => e.type)).toEqual(['USER_PROMPT_SUBMITTED', 'ASSISTANT_MESSAGE_COMPLETED', 'AGENT_PROGRESS', 'TOOL_STARTED', 'PERMISSION_REQUESTED', 'TOOL_COMPLETED', 'ASSISTANT_MESSAGE_COMPLETED', 'TURN_COMPLETED'])
    expect(types.at(-1)!.payload).toEqual({ messageId: 'm2', text: 'Done.' })
  })

  it('starts and resumes by the same id, with its own instructions and MCP file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cop-'))
    const a = new CopilotAdapter(dir)
    const base = { sessionKey: 's1', workingDirectory: dir, socketPath: '/s', instructions: 'be brief', mcp: { internal: { url: 'http://127.0.0.1:1/mcp', token: 'secret-token' }, servers: [] } }
    const first = await a.buildLaunch({ ...base, nativeSessionId: null })
    expect(first.args.slice(0, 2)).toEqual(['--session-id', first.newNativeSessionId])
    expect(first.args.join(' ')).not.toContain('secret-token')
    expect(statSync(join(dir, 's1', 'mcp.json')).mode & 0o077).toBe(0)
    expect(readFileSync(join(dir, 's1', '.github', 'instructions', 'uterm.instructions.md'), 'utf8')).toContain('be brief')
    expect(first.env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS).toContain(join(dir, 's1'))
    const again = await a.buildLaunch({ ...base, nativeSessionId: 'abc' })
    expect(again.args.slice(0, 2)).toEqual(['--session-id', 'abc'])
    expect(again.newNativeSessionId).toBeUndefined()
    rmSync(dir, { recursive: true, force: true })
  })
})
