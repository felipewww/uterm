import { stat } from 'node:fs/promises'
import { removalCommands, type DockerAction, type DockerContainer, type DockerDetails, type DockerList, type DockerRemoval, type DockerStats } from '@shared/docker'
import { run, which } from './agents/exec'

/** The containers of this machine, through the `docker` command (never a shell string; start, stop, and a deletion the user confirmed). */
export function parsePs(stdout: string): DockerContainer[] {
  const out: DockerContainer[] = []
  for (const line of stdout.split('\n')) {
    try {
      const r = JSON.parse(line) as Record<string, string>
      if (r.ID && r.Names) out.push({ id: r.ID, name: r.Names.split(',')[0]!, image: r.Image ?? '', state: (r.State ?? '').toLowerCase(), status: r.Status ?? '', ports: r.Ports ?? '', folder: /(?:^|,)com\.docker\.compose\.project\.working_dir=([^,]*)/.exec(r.Labels ?? '')?.[1] ?? '' })
    } catch { /* blank or a warning line */ }
  }
  return out
}

const jsonLines = (stdout: string): Array<Record<string, string>> => stdout.split('\n').flatMap((line) => {
  try { return [JSON.parse(line) as Record<string, string>] } catch { return [] }
})

const UNITS: Record<string, number> = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 }
/** "579.9MiB", "1.2GB" → bytes; 0 when unreadable. */
export function toBytes(text: string): number {
  const m = /^([\d.]+)\s*([a-z]+)$/i.exec(text.trim())
  return m ? Math.round(Number(m[1]) * (UNITS[m[2]!.toLowerCase()] ?? 0)) : 0
}

/** `docker stats --no-stream` lines. */
export function parseStats(stdout: string): DockerStats['usage'] {
  const out: DockerStats['usage'] = {}
  for (const r of jsonLines(stdout)) if (r.Name) out[r.Name] = { cpu: parseFloat(r.CPUPerc ?? '') || 0, memBytes: toBytes((r.MemUsage ?? '').split('/')[0]!) }
  return out
}

/** `docker images` lines. */
export function parseImages(stdout: string): DockerStats['images'] {
  const out: DockerStats['images'] = {}
  for (const r of jsonLines(stdout)) {
    if (!r.ID || !r.Size) continue
    out[r.ID.replace(/^sha256:/, '').slice(0, 12)] = r.Size
    if (r.Repository && r.Repository !== '<none>' && r.Tag && r.Tag !== '<none>') out[`${r.Repository}:${r.Tag}`] = r.Size
  }
  return out
}

export interface Inspected { id: string; name: string; image: string; imageId: string; volumes: string[] }

/** `docker inspect --format '{{json .}}'` of one container. */
export function parseDetails(stdout: string): Inspected {
  const r = JSON.parse(stdout) as { Id?: string; Image?: string; Name?: string; Config?: { Image?: string }; Mounts?: Array<{ Type?: string; Name?: string }> }
  const name = (r.Name ?? '').replace(/^\//, '')
  if (!name) throw new Error('That container no longer exists.')
  return { id: r.Id ?? '', name, image: r.Config?.Image ?? '', imageId: r.Image ?? '', volumes: (r.Mounts ?? []).flatMap((m) => (m.Type === 'volume' && m.Name ? [m.Name] : [])) }
}

/**
 * What deleting `ids` may touch, so that docker has nothing to refuse: a volume or image that a container that stays also uses
 * is kept. The image is named by the container's tag only while that tag still points to the very image it was made from
 * (`tags`: reference to image id); otherwise by its id, and not at all when it is already gone.
 */
export function planRemoval(all: Inspected[], tags: Map<string, string>, ids: string[]): DockerDetails[] {
  const chosen = (c: Inspected) => ids.some((id) => c.id.startsWith(id))
  const stay = all.filter((c) => !chosen(c))
  const present = new Set(tags.values())
  return all.filter(chosen).map((c) => {
    const tagged = c.image.lastIndexOf(':') > c.image.lastIndexOf('/') ? c.image : `${c.image}:latest`
    const target = tags.get(tagged) === c.imageId ? c.image : present.has(c.imageId) ? c.imageId.replace(/^sha256:/, '').slice(0, 12) : ''
    const imageShared = stay.some((o) => o.imageId === c.imageId)
    const keptVolumes = c.volumes.filter((v) => stay.some((o) => o.volumes.includes(v)))
    return { name: c.name, image: imageShared ? '' : target, volumes: c.volumes.filter((v) => !keptVolumes.includes(v)), keptImage: imageShared ? c.image : '', keptVolumes }
  })
}

/** "full-id|StartedAt|FinishedAt|Created" lines of `docker inspect`; docker writes year 1 for "never". */
export function parseTimes(stdout: string): Map<string, { lastRun: number; neverRan: boolean }> {
  const out = new Map<string, { lastRun: number; neverRan: boolean }>()
  const at = (t: string | undefined) => { const n = Date.parse(t ?? ''); return n > 0 ? n : 0 }
  for (const line of stdout.split('\n')) {
    const [id, started, finished, created] = line.trim().split('|')
    const ran = at(finished) || at(started)
    const lastRun = ran || at(created)
    if (id && lastRun) out.set(id.slice(0, 12), { lastRun, neverRan: !ran })
  }
  return out
}

// a stopped container's times only change when its state does, so each is asked once
const times = new Map<string, { state: string; lastRun: number; neverRan: boolean }>()
async function addLastRun(bin: string, containers: DockerContainer[]): Promise<void> {
  const unknown = containers.filter((c) => c.state !== 'running' && times.get(c.id)?.state !== c.state)
  if (unknown.length) {
    try {
      const found = parseTimes(await run(bin, ['inspect', '--format', '{{.Id}}|{{.State.StartedAt}}|{{.State.FinishedAt}}|{{.Created}}', ...unknown.map((c) => c.id)], 20_000))
      for (const c of unknown) { const t = found.get(c.id.slice(0, 12)); if (t) times.set(c.id, { state: c.state, ...t }) }
    } catch { /* one may have just been removed: the next reading asks again */ }
  }
  for (const c of containers) {
    const t = c.state === 'running' ? { lastRun: Date.now(), neverRan: false } : times.get(c.id)
    if (t) { c.lastRun = t.lastRun; c.neverRan = t.neverRan }
  }
}

/** The compose folder of a container, only if it is still a directory here. */
export async function projectFolder(id: string): Promise<string> {
  const bin = await which('docker')
  if (!bin) throw new Error('Docker is not installed on this machine.')
  let dir: string
  try { dir = await run(bin, ['inspect', '--format', '{{index .Config.Labels "com.docker.compose.project.working_dir"}}', id], 10_000) } catch (e) { throw new Error(reason(e)) }
  if (!dir.startsWith('/') || !(await stat(dir).then((s) => s.isDirectory(), () => false))) throw new Error('That folder is not on this machine any more.')
  return dir
}

/** The last line docker wrote is the reason worth showing. */
const reason = (e: unknown): string => {
  const text = (e as Error).message
  if (/permission denied/i.test(text)) return 'No permission to talk to Docker. Is your user in the "docker" group?'
  if (/cannot connect|is the docker daemon running|no such file or directory.*docker\.sock/i.test(text)) return 'Docker is not running.'
  return text.replace(/^Command failed: [^:]*: /, '').slice(0, 300)
}

export async function listContainers(): Promise<DockerList> {
  const bin = await which('docker')
  if (!bin) return { containers: [], error: 'Docker is not installed on this machine.' }
  try {
    const containers = parsePs(await run(bin, ['ps', '-a', '--format', '{{json .}}'], 10_000))
    await addLastRun(bin, containers)
    return { containers, error: null }
  } catch (e) { return { containers: [], error: reason(e) } }
}

export async function containerAction(id: string, action: DockerAction): Promise<void> {
  const bin = await which('docker')
  if (!bin) throw new Error('Docker is not installed on this machine.')
  try { await run(bin, [action, id], 60_000) } catch (e) { throw new Error(reason(e)) }
}

let images: { at: number; sizes: DockerStats['images'] } = { at: 0, sizes: {} }
/** Usage of the running containers (docker takes a couple of seconds to measure) and image sizes, read at most once a minute. */
export async function containerStats(): Promise<DockerStats> {
  const bin = await which('docker')
  if (!bin) return { usage: {}, images: {} }
  const usage = await run(bin, ['stats', '--no-stream', '--format', '{{json .}}'], 15_000).then(parseStats, () => ({}))
  if (Date.now() - images.at > 60_000) images = { at: Date.now(), sizes: await run(bin, ['images', '--format', '{{json .}}'], 10_000).then(parseImages, () => images.sizes) }
  return { usage, images: images.sizes }
}

export async function containerDetails(ids: string[]): Promise<DockerDetails[]> {
  const bin = await which('docker')
  if (!bin) throw new Error('Docker is not installed on this machine.')
  try {
    const everyId = (await run(bin, ['ps', '-aq', '--no-trunc'], 20_000)).split('\n').filter(Boolean)
    const [inspected, images] = await Promise.all([
      run(bin, ['inspect', '--format', '{{json .}}', ...everyId], 30_000),
      run(bin, ['images', '-a', '--no-trunc', '--format', '{{.Repository}}:{{.Tag}}|{{.ID}}'], 20_000)
    ])
    const tags = new Map(images.split('\n').filter(Boolean).map((l, i) => { const [ref, id] = l.split('|'); return [ref!.includes('<none>') ? `<none>${i}` : ref!, id ?? ''] as const }))
    const plan = planRemoval(inspected.split('\n').filter(Boolean).map(parseDetails), tags, ids)
    if (!plan.length) throw new Error('Those containers no longer exist.')
    return plan
  } catch (e) { throw new Error(reason(e)) }
}

/**
 * Runs the confirmed deletion. A container that cannot be removed keeps its volumes and image; every failure is reported at
 * the end, with its command.
 */
export async function removeContainers(ids: string[], what: DockerRemoval, exec: (args: string[]) => Promise<unknown> = defaultExec, inspect = containerDetails): Promise<void> {
  const all = await inspect(ids)
  const failed: string[] = []
  const attempt = async (args: string[]) => {
    try { await exec(args); return true } catch (e) { failed.push(`docker ${args.join(' ')} → ${reason(e)}`); return false }
  }
  const gone: DockerDetails[] = []
  for (const d of all) if (await attempt(['rm', d.name])) gone.push(d)
  for (const args of removalCommands(gone, what).slice(gone.length)) await attempt(args)
  if (failed.length) throw new Error([`${gone.length} of ${all.length} containers deleted. These failed:`, ...failed].join('\n'))
}
const defaultExec = async (args: string[]): Promise<unknown> => run((await which('docker'))!, args, 60_000)
