export interface DockerContainer {
  id: string
  name: string
  image: string
  /** docker's own word: running, exited, paused, restarting, created, dead */
  state: string
  /** e.g. "Up 3 hours", "Exited (0) 2 days ago" */
  status: string
  ports: string
  /** the folder of the compose project that made it; empty for a container made some other way */
  folder?: string
  /** when it last ran (ms epoch): the moment it stopped. For one that never started, when it was created. Absent = unknown */
  lastRun?: number
  neverRan?: boolean
}
export interface DockerList { containers: DockerContainer[]; error: string | null }
export interface DockerStats {
  /** per container name, running ones only. cpu is in percent of one core (it can pass 100) */
  usage: Record<string, { cpu: number; memBytes: number }>
  /** size on disk per image reference ("repo:tag" and short id), as docker writes it */
  images: Record<string, string>
}
export type DockerAction = 'start' | 'stop'

/** What deleting a container can touch, as `docker inspect` reports it. */
export interface DockerDetails {
  name: string
  image: string
  /** docker volumes it mounts (named and anonymous). Folders of this machine (bind mounts) are never listed or touched */
  volumes: string[]
  /** not offered for deletion because a container that stays uses them */
  keptImage?: string
  keptVolumes?: string[]
}
export interface DockerRemoval { image: boolean; volumes: boolean }

/**
 * The docker arguments of a deletion, in the order they run: the containers, then their volumes, then their images (each one
 * once). The dialog shows exactly these and the app runs exactly these. Never `--force`: docker itself refuses a running
 * container, or an image or volume another container still uses.
 */
export function removalCommands(list: DockerDetails[], what: DockerRemoval): string[][] {
  const unique = (xs: string[]) => [...new Set(xs.filter(Boolean))]
  return [
    ...list.map((d) => ['rm', d.name]),
    ...(what.volumes ? unique(list.flatMap((d) => d.volumes)).map((v) => ['volume', 'rm', v]) : []),
    ...(what.image ? unique(list.map((d) => d.image)).map((i) => ['rmi', i]) : [])
  ]
}
