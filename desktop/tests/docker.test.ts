import { describe, expect, it } from 'vitest'
import { parseDetails, parseImages, planRemoval, parsePs, parseStats, parseTimes, removeContainers, toBytes } from '../src/main/docker'
import { assign, emptyGroups, hostPorts, imageSize, matching, runLine, shortFolder, staleness, parseGroups, removeGroup, sections } from '../src/renderer/dockerGroups'
import { removalCommands } from '../src/shared/docker'
import { schemas } from '../src/shared/ipc'

const row = (ID: string, Names: string, State: string) => JSON.stringify({ ID, Names, Image: 'img', State, Status: 's', Ports: '' })

describe('docker', () => {
  it('reads `docker ps` lines and skips what is not one', () => {
    const out = parsePs(`WARNING: something\n${row('aaaaaaaaaaaa', 'db', 'running')}\n\n${row('bbbbbbbbbbbb', 'web,alias', 'Exited')}`)
    expect(out.map((c) => [c.name, c.state])).toEqual([['db', 'running'], ['web', 'exited']])
  })
  it('only start and stop of a container id get through', () => {
    for (const action of ['start', 'stop']) expect(schemas.dockerAction.safeParse({ id: 'aaaaaaaaaaaa', action }).success).toBe(true)
    for (const bad of [{ id: '--help', action: 'stop' }, { id: 'aaaaaaaaaaaa; rm', action: 'stop' }, { id: 'aaaaaaaaaaaa', action: 'rm' }]) expect(schemas.dockerAction.safeParse(bad).success).toBe(false)
  })
  it('searches by name or image, whatever the case', () => {
    const cs = parsePs([row('1', 'Shop-API', 'running'), row('2', 'redis', 'exited')].join('\n'))
    expect(matching(cs, ' api ').map((c) => c.name)).toEqual(['Shop-API'])
    expect(matching(cs, 'IMG')).toHaveLength(2)
    expect(matching(cs, '')).toHaveLength(2)
    expect(matching(cs, 'nope')).toEqual([])
  })
  it('reads usage, image sizes and published ports', () => {
    expect(toBytes('579.9MiB')).toBe(Math.round(579.9 * 1024 ** 2))
    expect(toBytes('1.2GB')).toBe(1.2e9)
    expect(parseStats(JSON.stringify({ Name: 'db', CPUPerc: '103.50%', MemUsage: '1GiB / 30GiB' }))).toEqual({ db: { cpu: 103.5, memBytes: 1024 ** 3 } })
    const sizes = parseImages([{ ID: 'sha256:abcdef0123456789', Repository: 'redis', Tag: 'latest', Size: '120MB' }, { ID: '111111111111', Repository: 'host:5000/app', Tag: 'v2', Size: '1.1GB' }].map((r) => JSON.stringify(r)).join('\n'))
    expect([imageSize('redis', sizes), imageSize('host:5000/app:v2', sizes), imageSize('abcdef012345', sizes), imageSize('gone:1', sizes)]).toEqual(['120MB', '1.1GB', '120MB', ''])
    expect(hostPorts('0.0.0.0:8080->80/tcp, :::8080->80/tcp, 9000/tcp, 0.0.0.0:3306->3306/tcp')).toBe(':8080 :3306')
  })
  it('lists exactly the commands a deletion runs, never forced', () => {
    const d = parseDetails(JSON.stringify({ Name: '/db', Config: { Image: 'mysql:8' }, Mounts: [{ Type: 'volume', Name: 'shop_data' }, { Type: 'bind', Source: '/home/x' }, { Type: 'volume', Name: 'abc123' }] }))
    expect(d).toMatchObject({ name: 'db', image: 'mysql:8', volumes: ['shop_data', 'abc123'] })
    const line = (image: boolean, volumes: boolean) => removalCommands([d], { image, volumes }).map((a) => a.join(' '))
    expect(line(false, false)).toEqual(['rm db'])
    expect(line(true, true)).toEqual(['rm db', 'volume rm shop_data', 'volume rm abc123', 'rmi mysql:8'])
    expect(line(true, true).join()).not.toMatch(/-f|--force/)
    expect(() => parseDetails('{}')).toThrow()
  })
  it('deletes several, each shared volume and image once, and keeps those of a container that stays', async () => {
    const list = [{ name: 'a', image: 'node:22', volumes: ['shared'] }, { name: 'b', image: 'node:22', volumes: ['shared', 'b_data'] }, { name: 'c', image: 'redis', volumes: ['c_data'] }]
    expect(removalCommands(list, { image: true, volumes: true }).map((x) => x.join(' '))).toEqual(['rm a', 'rm b', 'rm c', 'volume rm shared', 'volume rm b_data', 'volume rm c_data', 'rmi node:22', 'rmi redis'])
    const ran: string[] = []
    const exec = async (args: string[]) => { if (args.join(' ') === 'rm c') throw new Error('is running'); ran.push(args.join(' ')) }
    await expect(removeContainers(['1', '2', '3'], { image: true, volumes: true }, exec, async () => list)).rejects.toThrow(/2 of 3[\s\S]*docker rm c/)
    expect(ran).toEqual(['rm a', 'rm b', 'volume rm shared', 'volume rm b_data', 'rmi node:22'])
  })
  it('knows the compose folder of a container, and finds it by it', () => {
    const [a, b] = parsePs([JSON.stringify({ ID: '1', Names: 'api', Labels: 'x=1,com.docker.compose.project.working_dir=/home/me/work/shop/api,y=2' }), row('2', 'lone', 'exited')].join('\n'))
    expect([a!.folder, b!.folder]).toEqual(['/home/me/work/shop/api', ''])
    expect([shortFolder(a!.folder!), shortFolder('/home/me/shop')]).toEqual(['…/shop/api', '~/shop'])
    expect(matching([a!, b!], 'work/shop').map((c) => c.name)).toEqual(['api'])
  })
  it('tells how long a container has been left alone', () => {
    const never = '0001-01-01T00:00:00Z'
    const t = parseTimes(`aaaaaaaaaaaaffff|2026-10-01T00:00:00Z|2026-10-02T00:00:00.5Z|2026-09-01T00:00:00Z\nbbbbbbbbbbbbffff|${never}|${never}|2026-09-01T00:00:00Z`)
    expect(t.get('aaaaaaaaaaaa')).toEqual({ lastRun: Date.parse('2026-10-02T00:00:00.5Z'), neverRan: false })
    expect(t.get('bbbbbbbbbbbb')).toEqual({ lastRun: Date.parse('2026-09-01T00:00:00Z'), neverRan: true })
    const now = Date.parse('2026-12-01T00:00:00Z'); const day = 86_400_000
    const c = (days: number, state = 'exited', status = 'Exited (0) x') => ({ id: '1', name: 'n', image: 'i', state, status, ports: '', lastRun: now - days * day })
    expect([1, 21, 22, 35, 36].map((d) => staleness(c(d), now))).toEqual(['fresh', 'fresh', 'stale', 'stale', 'old'])
    expect(staleness(c(99, 'running'), now)).toBe('fresh')
    expect(runLine(c(22, 'exited', 'Exited (137) 3 weeks ago'), now)).toBe('Ran 3 weeks ago')
    expect(runLine(c(0, 'running', 'Up 3 hours'), now)).toBe('Running · 3 hours')
  })
  it('never plans to delete what a container that stays uses, nor the wrong image of a moved tag', () => {
    const c = (id: string, image: string, imageId: string, volumes: string[] = []) => ({ id: `${id}ffff`, name: id, image, imageId: `sha256:${imageId}`, volumes })
    const all = [c('a', 'node:22', 'aaaaaaaaaaaa1', ['own', 'both']), c('b', 'redis', 'bbbbbbbbbbbb1'), c('c', 'app:v1', 'cccccccccccc1'), c('d', 'gone:1', 'dddddddddddd1'), c('stays', 'node:22', 'aaaaaaaaaaaa1', ['both'])]
    const tags = new Map([['node:22', 'sha256:aaaaaaaaaaaa1'], ['redis:latest', 'sha256:bbbbbbbbbbbb1'], ['app:v1', 'sha256:newer'], ['<none>0', 'sha256:cccccccccccc1']])
    const plan = planRemoval(all, tags, ['a', 'b', 'c', 'd'])
    expect(plan.map((d) => d.image)).toEqual(['', 'redis', 'cccccccccccc', ''])
    expect(plan[0]).toMatchObject({ volumes: ['own'], keptVolumes: ['both'], keptImage: 'node:22' })
  })
  it('groups containers by name, keeps empty groups, and frees them when a group goes', () => {
    const g = emptyGroups(); g.groups.push({ id: 'g1', name: 'Shop' }, { id: 'g2', name: 'Empty' })
    const cs = parsePs([row('1', 'zeta', 'running'), row('2', 'alpha', 'exited'), row('3', 'beta', 'running')].join('\n'))
    assign(g, 'alpha', 'g1'); assign(g, 'zeta', 'g1')
    expect(sections(cs, g).map((s) => [s.group?.name ?? null, s.items.map((c) => c.name)])).toEqual([['Shop', ['zeta', 'alpha']], ['Empty', []], [null, ['beta']]])
    removeGroup(g, 'g1')
    expect(g.members).toEqual({})
    expect(sections(cs, g).at(-1)!.items.map((c) => c.name)).toEqual(['beta', 'zeta', 'alpha'])
    expect(parseGroups('not json')).toEqual(emptyGroups())
  })
})
