import { spawn } from 'node:child_process'
import { which } from './agents/exec'

export interface LogChild {
  stdout: NodeJS.ReadableStream | null
  stderr: NodeJS.ReadableStream | null
  kill(): unknown
  on(event: 'error', cb: (err: Error) => void): unknown
  on(event: 'close', cb: (code: number | null) => void): unknown
}
const MAX_STREAMS = 12

/** `since` (ms epoch) continues where an earlier stream ended; without it the stream starts with the last lines. */
export const logArgs = (name: string, since?: number): string[] =>
  ['logs', '--follow', ...(since ? ['--since', (since / 1000).toFixed(3)] : ['--tail', '200']), name]

/**
 * The `docker logs --follow` processes behind the Logs tab, one per panel, keyed by an id the panel makes up. Read only:
 * nothing is ever written to them or to the container.
 */
export class LogStreams {
  private streams = new Map<string, LogChild | null>() // null while docker is still being looked up

  constructor(
    private hooks: { onData: (stream: string, data: string) => void; onEnd: (stream: string, failed: boolean) => void },
    private start: (bin: string, args: string[]) => LogChild = (bin, args) => spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] }),
    private find: () => Promise<string | null> = () => which('docker')
  ) {}

  async open(stream: string, name: string, since?: number): Promise<void> {
    if (this.streams.has(stream)) return
    if (this.streams.size >= MAX_STREAMS) throw new Error('Too many logs are open at once.')
    this.streams.set(stream, null)
    const bin = await this.find()
    if (!this.streams.has(stream)) return // closed in the meantime
    if (!bin) { this.streams.delete(stream); throw new Error('Docker is not installed on this machine.') }
    const child = this.start(bin, logArgs(name, since))
    this.streams.set(stream, child)
    // docker repeats the container's own stdout and stderr; both are the log
    for (const pipe of [child.stdout, child.stderr]) {
      pipe?.setEncoding('utf8')
      pipe?.on('data', (data: string) => { if (this.streams.get(stream) === child) this.hooks.onData(stream, data) })
    }
    const end = (failed: boolean) => {
      if (this.streams.get(stream) !== child) return // closed by us, or already reported
      this.streams.delete(stream)
      this.hooks.onEnd(stream, failed)
    }
    child.on('error', (err) => { if (this.streams.get(stream) === child) this.hooks.onData(stream, `${err.message}\n`); end(true) })
    child.on('close', (code) => end(code !== 0))
  }

  close(stream: string): void {
    const child = this.streams.get(stream)
    this.streams.delete(stream)
    child?.kill()
  }

  closeAll(): void { for (const stream of [...this.streams.keys()]) this.close(stream) }
}
