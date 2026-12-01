import type { DockerContainer } from '@shared/docker'

/** The user's own groups of containers. Members are kept by container name, which survives a container being recreated. */
export interface DockerGroups {
  groups: Array<{ id: string; name: string; collapsed?: boolean }>
  members: Record<string, string>
}
export const emptyGroups = (): DockerGroups => ({ groups: [], members: {} })

export function parseGroups(raw: string | null): DockerGroups {
  try {
    const v = JSON.parse(raw ?? 'null') as DockerGroups | null
    if (v && Array.isArray(v.groups) && v.members && typeof v.members === 'object') return v
  } catch { /* start empty */ }
  return emptyGroups()
}

/** One section per group (also the empty ones), then whatever is in no group. Running containers come first. */
export function sections(containers: DockerContainer[], g: DockerGroups) {
  const sorted = [...containers].sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || a.name.localeCompare(b.name))
  const of = (name: string) => (g.groups.some((x) => x.id === g.members[name]) ? g.members[name]! : null)
  return [
    ...g.groups.map((group) => ({ group, items: sorted.filter((c) => of(c.name) === group.id) })),
    { group: null, items: sorted.filter((c) => of(c.name) === null) }
  ]
}

/** Containers whose name, image or folder holds the text; an empty text keeps them all. */
export function matching(containers: DockerContainer[], text: string): DockerContainer[] {
  const q = text.trim().toLowerCase()
  return q ? containers.filter((c) => c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q) || !!c.folder?.toLowerCase().includes(q)) : containers
}

/** The size of a container's image, however `docker ps` named it (a tag may be implied). */
export function imageSize(image: string, sizes: Record<string, string>): string {
  const tagged = image.lastIndexOf(':') > image.lastIndexOf('/') ? image : `${image}:latest`
  return sizes[tagged] ?? sizes[image.replace(/^sha256:/, '').slice(0, 12)] ?? ''
}

/** "0.0.0.0:8080->80/tcp, :::8080->80/tcp, 9000/tcp" → ":8080": only what is open on this machine. */
export function hostPorts(ports: string): string {
  return [...new Set([...ports.matchAll(/:(\d+(?:-\d+)?)->/g)].map((m) => `:${m[1]}`))].join(' ')
}

export const bytes = (n: number): string => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GiB` : `${Math.round(n / 1024 ** 2)} MiB`)

/** "/home/me/projects/shop/api" → "…/shop/api"; the full path stays in the tooltip. */
export function shortFolder(path: string): string {
  const parts = path.replace(/^\/(?:home|Users)\/[^/]+/, '~').split('/').filter(Boolean)
  return parts.length > 3 ? `…/${parts.slice(-2).join('/')}` : parts.join('/')
}

const DAY = 86_400_000
/** How long a container has been left alone: green up to 3 weeks, yellow after that, red after 5. */
export function staleness(c: DockerContainer, now = Date.now()): 'fresh' | 'stale' | 'old' | null {
  if (c.state === 'running') return 'fresh'
  if (!c.lastRun) return null
  const days = (now - c.lastRun) / DAY
  return days > 35 ? 'old' : days > 21 ? 'stale' : 'fresh'
}

export function ago(then: number, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - then) / 60_000))
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`
  if (min < 1) return 'just now'
  if (min < 60) return say(min, 'minute')
  if (min < 1440) return say(Math.round(min / 60), 'hour')
  const days = Math.round(min / 1440)
  return days < 14 ? say(days, 'day') : days < 60 ? say(Math.floor(days / 7), 'week') : say(Math.floor(days / 30), 'month')
}

/** The line on the card: running for how long, or when it last ran. */
export function runLine(c: DockerContainer, now = Date.now()): string {
  if (c.state === 'running') return `Running · ${c.status.replace(/^Up /, '')}`
  if (c.state !== 'exited' && c.state !== 'created') return c.status
  if (!c.lastRun) return c.status
  if (c.neverRan) return `Never ran · created ${ago(c.lastRun, now)}`
  return `Ran ${ago(c.lastRun, now)}`
}

/** `groupId` null takes it out of every group. */
export function assign(g: DockerGroups, name: string, groupId: string | null): void {
  if (groupId) g.members[name] = groupId
  else delete g.members[name]
}

export function removeGroup(g: DockerGroups, id: string): void {
  g.groups = g.groups.filter((x) => x.id !== id)
  for (const k of Object.keys(g.members)) if (g.members[k] === id) delete g.members[k]
}
