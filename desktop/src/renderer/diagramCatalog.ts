/**
 * What can be put on a diagram: the catalog the side palette shows, and the colours an element can wear.
 * The icons are drawn here, in one style (24-point grid, line only), so they take whatever colour the element has.
 * A saved diagram stores only the element's id (`ec2`) and colour id; the look comes from this file.
 */

export type Shape = 'pill' | 'box' | 'diamond' | 'note' | 'card' | 'entity'
export interface CatalogItem {
  kind: string
  label: string
  shape: Shape
  /** Set on your own elements: the style they carry, and the library entry they come from. */
  style?: import('@shared/diagrams').NodeStyle
  lib?: string
  /** An imported icon, as an image: it keeps its own colours. */
  img?: string
  /** Line paths on a 24-point grid. Items without one are drawn as their shape alone. */
  icon?: string[]
  color: string
  /** The name a new element starts with (cards start named after what they are). */
  name?: string
  /** For a table: the columns a new one starts with. */
  columns?: { name: string; type: string; key?: 'pk' | 'fk' | null }[]
  /** Words the palette search also matches. */
  words?: string
}
export interface CatalogGroup { id: string; label: string; items: CatalogItem[]; /** kept so old diagrams still draw, but not offered in the palette */ hidden?: boolean }

// ---- drawing helpers
const circle = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`
const box = (x: number, y: number, w: number, h: number, r = 2) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`
const CYL = ['M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6', 'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3']
const KEY = [circle(8, 15, 4), 'M11 12l9-9M16 7l3 3M14 9l2 2']
const GLOBE = [circle(12, 12, 9), 'M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18']
const BUCKET = ['M4 8h16l-1.5 11a2 2 0 0 1-2 1.7h-9a2 2 0 0 1-2-1.7z', 'M4 8c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z']
const QUEUE = ['M3 7h11M3 12h15M3 17h11M16 9l3 3-3 3']
const SERVER = [box(4, 4, 16, 6), box(4, 14, 16, 6), 'M7.5 7h.01M7.5 17h.01']
const MONITOR = [box(3, 4, 18, 12), 'M8 20h8M12 16v4']

import { galleryIcon } from './diagramIcons'
import { importedName, importedUrl } from './diagramLibrary'

export const COLORS = [
  { id: 'gray', label: 'Grey' }, { id: 'sky', label: 'Baby blue' }, { id: 'blue', label: 'Blue' }, { id: 'cyan', label: 'Pool blue' }, { id: 'teal', label: 'Teal' }, { id: 'green', label: 'Green' },
  { id: 'amber', label: 'Amber' }, { id: 'orange', label: 'Orange' }, { id: 'red', label: 'Red' }, { id: 'pink', label: 'Pink' }, { id: 'purple', label: 'Purple' }
] as const

export const CATALOG: CatalogGroup[] = [
  {
    id: 'workflow', label: 'Workflow', items: [
      { kind: 'terminal', label: 'Start', shape: 'pill', color: 'green', name: 'Start', words: 'begin terminal trigger' },
      { kind: 'terminal', label: 'End', shape: 'pill', color: 'gray', name: 'End', words: 'finish terminal stop' },
      { kind: 'step', label: 'Step', shape: 'box', color: 'gray', words: 'task action process' },
      { kind: 'decision', label: 'Decision', shape: 'diamond', color: 'amber', name: 'Decision?', icon: ['M12 4v6M12 10 6 18M12 10l6 8M8 18H6v-2M16 18h2v-2'], words: 'if condition branch gateway' },
      { kind: 'subprocess', label: 'Subprocess', shape: 'card', color: 'blue', name: 'Subprocess', icon: [box(3, 6, 18, 12), 'M7 6v12M17 6v12'], words: 'call nested' },
      { kind: 'manual', label: 'Manual task', shape: 'card', color: 'purple', name: 'Manual task', icon: [circle(12, 8, 3.5), 'M5 20c0-4 3.1-6.5 7-6.5s7 2.5 7 6.5'], words: 'human person approval' },
      { kind: 'document', label: 'Document', shape: 'card', color: 'gray', name: 'Document', icon: ['M6 3h8l5 5v13H6z', 'M14 3v5h5M9 13h7M9 17h7'], words: 'file report' },
      { kind: 'wait', label: 'Wait', shape: 'card', color: 'amber', name: 'Wait', icon: ['M7 3h10M7 21h10M8 3c0 5 4 5 4 9s-4 4-4 9M16 3c0 5-4 5-4 9s4 4 4 9'], words: 'delay timer hourglass' },
      { kind: 'note', label: 'Note', shape: 'note', color: 'gray', words: 'comment text' }
    ]
  },
  {
    id: 'data', label: 'Data', items: [
      { kind: 'database', label: 'Database', shape: 'card', color: 'teal', name: 'Database', icon: CYL, words: 'db sql store' },
      { kind: 'table', label: 'Table', shape: 'entity', color: 'teal', name: 'table', columns: [{ name: 'id', type: 'uuid', key: 'pk' }, { name: 'name', type: 'varchar' }], icon: [box(3, 4, 18, 16), 'M3 9h18M3 14h18M9 9v11'], words: 'rows columns' },
      { kind: 'cache', label: 'Cache', shape: 'card', color: 'amber', name: 'Cache', icon: ['M13 3 5 13h6l-1 8 8-10h-6z'], words: 'redis memory fast' },
      { kind: 'queue', label: 'Queue', shape: 'card', color: 'orange', name: 'Queue', icon: QUEUE, words: 'messages fifo broker' },
      { kind: 'storage', label: 'Storage', shape: 'card', color: 'blue', name: 'Storage', icon: BUCKET, words: 'files bucket blob' }
    ]
  },
  {
    id: 'general', label: 'General', items: [
      { kind: 'user', label: 'User', shape: 'card', color: 'purple', name: 'User', icon: [circle(12, 8, 3.5), 'M5 20c0-4 3.1-6.5 7-6.5s7 2.5 7 6.5'], words: 'person customer actor' },
      { kind: 'browser', label: 'Browser', shape: 'card', color: 'blue', name: 'Web app', icon: [box(3, 4, 18, 16), 'M3 9h18M6.5 6.5h.01M9 6.5h.01'], words: 'web frontend site' },
      { kind: 'mobile', label: 'Mobile', shape: 'card', color: 'blue', name: 'Mobile app', icon: [box(7, 3, 10, 18), 'M11 18h2'], words: 'phone ios android' },
      { kind: 'server', label: 'Server', shape: 'card', color: 'gray', name: 'Server', icon: SERVER, words: 'host machine backend' },
      { kind: 'api', label: 'API', shape: 'card', color: 'teal', name: 'API', icon: ['M8 7l-5 5 5 5M16 7l5 5-5 5M14 5l-4 14'], words: 'service code endpoint rest' },
      { kind: 'email', label: 'Email', shape: 'card', color: 'pink', name: 'Email', icon: [box(3, 5, 18, 14), 'M3 7l9 7 9-7'], words: 'mail message smtp' },
      { kind: 'schedule', label: 'Schedule', shape: 'card', color: 'amber', name: 'Schedule', icon: [circle(12, 12, 9), 'M12 7v5l3 2'], words: 'cron timer clock' },
      { kind: 'webhook', label: 'Webhook', shape: 'card', color: 'pink', name: 'Webhook', icon: ['M9 15l6-6M8 11l-2 2a3.5 3.5 0 0 0 5 5l2-2M16 13l2-2a3.5 3.5 0 0 0-5-5l-2 2'], words: 'callback link http' },
      { kind: 'internet', label: 'Internet', shape: 'card', color: 'gray', name: 'Internet', icon: GLOBE, words: 'web network world' },
      { kind: 'auth', label: 'Auth', shape: 'card', color: 'green', name: 'Auth', icon: ['M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z', 'M9 12l2 2 4-4'], words: 'security login shield identity' }
    ]
  },
  {
    id: 'cloud', label: 'Cloud', hidden: true, items: [
      { kind: 'cloud-vm', label: 'Virtual machine', shape: 'card', color: 'blue', name: 'Virtual machine', icon: MONITOR, words: 'ec2 compute instance server azure aws' },
      { kind: 'cloud-bucket', label: 'Bucket', shape: 'card', color: 'green', name: 'Bucket', icon: BUCKET, words: 's3 object storage files blob' },
      { kind: 'cloud-cdn', label: 'CDN', shape: 'card', color: 'purple', name: 'CDN', icon: GLOBE, words: 'cloudfront edge cache content delivery' },
      { kind: 'cloud-identity', label: 'Identity', shape: 'card', color: 'red', name: 'Identity', icon: KEY, words: 'cognito auth users login' },
      { kind: 'cloud-notify', label: 'Notifications', shape: 'card', color: 'pink', name: 'Notifications', icon: ['M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4'], words: 'sns topic publish alert' }
    ]
  }
]

const ALL = new Map(CATALOG.flatMap((g) => g.items.map((i) => [i.kind, i] as const)).reverse())
/**
 * The entry for a kind: one of the catalog, `ic-<icon>` (any gallery icon as an element) or `svg-<id>` (an icon you imported).
 * Anything else (an id from a newer version, an imported icon that was deleted) falls back to a plain step.
 */
export function itemOf(kind: string): CatalogItem {
  const known = ALL.get(kind)
  if (known) return known
  if (kind.startsWith('ic-')) {
    const g = galleryIcon(kind.slice(3))
    if (g) return { kind, label: g.name, shape: 'card', color: 'gray', name: g.name, icon: g.paths }
  }
  if (kind.startsWith('svg-')) {
    const img = importedUrl(kind)
    if (img) return { kind, label: importedName(kind) ?? 'Icon', shape: 'card', color: 'gray', name: importedName(kind) ?? '', img }
  }
  return ALL.get('step')!
}
export const GROUP_OF = new Map(CATALOG.flatMap((g) => g.items.map((i) => [i.kind, g.id] as const)))
