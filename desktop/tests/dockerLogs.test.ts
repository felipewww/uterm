import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { LogStreams, logArgs, type LogChild } from '../src/main/dockerLogs'
import { schemas } from '../src/shared/ipc'

function fake() {
  const seen: Array<[string, unknown]> = []
  const started: string[][] = []
  const children: Array<EventEmitter & { stdout: PassThrough; stderr: PassThrough; killed: boolean }> = []
  const streams = new LogStreams(
    { onData: (s, d) => seen.push([s, d]), onEnd: (s, failed) => seen.push([s, { failed }]) },
    (_bin, args) => {
      started.push(args)
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), killed: false, kill() { child.killed = true } })
      children.push(child)
      return child as unknown as LogChild
    },
    async () => '/usr/bin/docker'
  )
  return { streams, seen, started, children }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('docker logs', () => {
  it('starts with the last lines, or continues from a moment', () => {
    expect(logArgs('api')).toEqual(['logs', '--follow', '--tail', '200', 'api'])
    expect(logArgs('api', 1_700_000_000_500)).toEqual(['logs', '--follow', '--since', '1700000000.500', 'api'])
  })

  it('forwards both outputs and reports how it ended', async () => {
    const f = fake()
    await f.streams.open('s1', 'api')
    f.children[0]!.stdout.write('out\n'); f.children[0]!.stderr.write('err\n')
    await tick()
    f.children[0]!.emit('close', 1)
    expect(f.seen).toEqual([['s1', 'out\n'], ['s1', 'err\n'], ['s1', { failed: true }]])
  })

  it('says nothing about a stream we closed', async () => {
    const f = fake()
    await f.streams.open('s1', 'api'); await f.streams.open('s2', 'db')
    f.streams.closeAll()
    f.children[0]!.emit('close', null)
    expect(f.children.map((c) => c.killed)).toEqual([true, true])
    expect(f.seen).toEqual([])
  })

  it('does not start a stream closed while docker was being found', async () => {
    const f = fake()
    const opening = f.streams.open('s1', 'api')
    f.streams.close('s1')
    await opening
    expect(f.started).toEqual([])
  })

  it('takes only container names, never an option', () => {
    const stream = '5f0c7e0e-8a51-4c55-9d6b-0f6d3a1d2b11'
    expect(schemas.dockerLogs.safeParse({ stream, name: 'act-CI_api.1' }).success).toBe(true)
    for (const name of ['--help', '-f', 'a b', 'a;b', '']) expect(schemas.dockerLogs.safeParse({ stream, name }).success).toBe(false)
  })
})
