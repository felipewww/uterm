import { CATALOG } from './diagramCatalog'

/** The icon gallery: every icon the catalog draws, plus the ones that only exist here. All line icons on a 24-point grid, drawn for uTerm. */
export interface GalleryIcon { id: string; name: string; paths: string[]; words: string }

const c = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`
const b = (x: number, y: number, w: number, h: number, r = 2) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`

const EXTRA: GalleryIcon[] = [
  { id: 'cloud', name: 'Cloud', paths: ['M7 18h10.5a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.5 9.5 4.3 4.3 0 0 0 7 18z'], words: 'hosting saas' },
  { id: 'cloud-up', name: 'Cloud upload', paths: ['M7 18h10.5a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.5 9.5 4.3 4.3 0 0 0 7 18z', 'M12 16v-5M9.5 13.200 12 10.700l2.500 2.500'], words: 'sync deploy' },
  { id: 'folder', name: 'Folder', paths: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'], words: 'directory files' },
  { id: 'archive', name: 'Archive', paths: [b(3, 4, 18, 5, 1), 'M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4'], words: 'backup zip' },
  { id: 'package', name: 'Package', paths: ['M12 3l8 4.500v9L12 21l-8-4.500v-9z', 'M4 7.500l8 4.500 8-4.500M12 12v9'], words: 'artifact box release' },
  { id: 'layers', name: 'Layers', paths: ['M12 3l9 5-9 5-9-5z', 'M3 12.500l9 5 9-5M3 17l9 4.500 9-4.500'], words: 'stack tiers' },
  { id: 'container', name: 'Container', paths: [b(3, 6, 18, 13, 1), 'M8 6v13M12 6v13M16 6v13'], words: 'docker kubernetes pod' },
  { id: 'cpu', name: 'Compute', paths: [b(7, 7, 10, 10), 'M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4'], words: 'cpu chip processor ec2' },
  { id: 'terminal', name: 'Terminal', paths: [b(3, 4, 18, 16), 'M7 9l3 3-3 3M12 15h5'], words: 'shell console cli' },
  { id: 'code', name: 'Code', paths: ['M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16'], words: 'develop script' },
  { id: 'gear', name: 'Settings', paths: [c(12, 12, 3), 'M12 2.500v3M12 18.500v3M2.500 12h3M18.500 12h3M5.300 5.300l2.100 2.100M16.600 16.600l2.100 2.100M5.300 18.700l2.100-2.100M16.600 7.400l2.100-2.100'], words: 'config settings process' },
  { id: 'wifi', name: 'Network', paths: ['M2 9a15 15 0 0 1 20 0M5 12.500a10 10 0 0 1 14 0M8.500 16a5 5 0 0 1 7 0M12 19.500h.01'], words: 'wireless signal' },
  { id: 'shield', name: 'Shield', paths: ['M12 3l8 3v6c0 4.500-3.200 8-8 9-4.800-1-8-4.500-8-9V6z'], words: 'security firewall protect' },
  { id: 'lock', name: 'Lock', paths: [b(5, 11, 14, 10), 'M8 11V8a4 4 0 0 1 8 0v3'], words: 'secure private encrypted' },
  { id: 'link', name: 'Link', paths: ['M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1'], words: 'connect url' },
  { id: 'plug', name: 'Plug', paths: ['M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4'], words: 'integration connector' },
  { id: 'users', name: 'Users', paths: [c(9, 8, 3), 'M3 19c0-3.300 2.700-5.500 6-5.500s6 2.200 6 5.500', c(17, 9, 2.500), 'M17 14c2.500 0 4 1.700 4 4'], words: 'team group people' },
  { id: 'id-card', name: 'ID card', paths: [b(3, 5, 18, 14), c(9, 11, 2), 'M6 16c.5-1.500 1.700-2 3-2s2.500.5 3 2M14 10h4M14 14h4'], words: 'identity profile' },
  { id: 'bot', name: 'Bot', paths: [b(4, 8, 16, 11), 'M12 8V4M9 13h.01M15 13h.01M9 17h6M2 13v2M22 13v2'], words: 'robot ai agent' },
  { id: 'sparkles', name: 'AI', paths: ['M12 3l1.800 5.200L19 10l-5.200 1.800L12 17l-1.800-5.200L5 10l5.200-1.800z', 'M19 17v4M17 19h4'], words: 'llm model magic' },
  { id: 'building', name: 'Company', paths: [b(5, 3, 14, 18, 1), 'M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2'], words: 'organization office' },
  { id: 'chat', name: 'Chat', paths: ['M4 4h16v12H9l-5 4z'], words: 'message conversation comment' },
  { id: 'megaphone', name: 'Announce', paths: ['M4 10v4h3l8 4V6L7 10zM18 9.500a4 4 0 0 1 0 5'], words: 'broadcast campaign' },
  { id: 'send', name: 'Send', paths: ['M21 3 3 10l7 3 3 7z', 'M10 13 21 3'], words: 'publish dispatch' },
  { id: 'inbox', name: 'Inbox', paths: ['M3 13l3-8h12l3 8v6H3z', 'M3 13h5l1 3h6l1-3h5'], words: 'receive mailbox' },
  { id: 'calendar', name: 'Calendar', paths: [b(3, 5, 18, 16), 'M3 10h18M8 3v4M16 3v4'], words: 'date plan' },
  { id: 'refresh', name: 'Refresh', paths: ['M20 11a8 8 0 0 0-14-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14 4l2-2M20 20v-5h-5'], words: 'retry loop sync' },
  { id: 'filter', name: 'Filter', paths: ['M3 4h18l-7 8v7l-4 2v-9z'], words: 'funnel rules' },
  { id: 'shuffle', name: 'Shuffle', paths: ['M3 7h4c4 0 6 10 10 10h4M17 14l4 3-4 3M3 17h4c1.500 0 2.800-1 3.800-2.500M14 9.500c1-1.500 2-2.500 3-2.500h4M17 4l4 3-4 3'], words: 'route transform' },
  { id: 'play', name: 'Run', paths: ['M7 4l13 8-13 8z'], words: 'start execute play' },
  { id: 'flag', name: 'Flag', paths: ['M5 21V4M5 4h12l-2 4 2 4H5'], words: 'milestone mark' },
  { id: 'check', name: 'Done', paths: [c(12, 12, 9), 'M8 12.500l3 3 5-6'], words: 'ok approved success' },
  { id: 'alert', name: 'Alert', paths: ['M12 3l10 18H2z', 'M12 10v5M12 18h.01'], words: 'warning error' },
  { id: 'bug', name: 'Bug', paths: ['M9 9a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0z', 'M9 12H4M15 12h5M9 8 6 5M15 8l3-3M9 17l-3 3M15 17l3 3'], words: 'defect issue' },
  { id: 'search', name: 'Search', paths: [c(10, 10, 6), 'M15 15l6 6'], words: 'find lookup' },
  { id: 'chart', name: 'Chart', paths: ['M4 20V4M4 20h17M8 16v-5M13 16V7M18 16v-8'], words: 'report metrics analytics' },
  { id: 'dollar', name: 'Payment', paths: [c(12, 12, 9), 'M14.500 9c-.5-1-1.500-1.500-2.500-1.500-1.500 0-2.500.8-2.500 2s1 1.800 2.500 2 2.500.8 2.500 2-1 2-2.500 2c-1 0-2-.5-2.500-1.500M12 6v1.500M12 16.500V18'], words: 'money billing price' },
  { id: 'credit-card', name: 'Card', paths: [b(3, 5, 18, 14), 'M3 10h18M7 15h4'], words: 'payment checkout' },
  { id: 'tag', name: 'Tag', paths: ['M3 12V4h8l10 10-8 8z', 'M7.500 8h.01'], words: 'label version' },
  { id: 'star', name: 'Star', paths: ['M12 3l2.800 5.800 6.200.9-4.500 4.400 1 6.200-5.500-2.900-5.500 2.900 1-6.200L3 9.700l6.200-.9z'], words: 'favorite rating' },
  { id: 'heart', name: 'Heart', paths: ['M12 20S3 14.500 3 8.500A4.500 4.500 0 0 1 12 7a4.500 4.500 0 0 1 9 1.500C21 14.500 12 20 12 20z'], words: 'health like' },
  { id: 'home', name: 'Home', paths: ['M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10'], words: 'house start page' },
  { id: 'camera', name: 'Camera', paths: ['M3 8h4l2-3h6l2 3h4v12H3z', c(12, 13, 3.500)], words: 'photo capture' },
  { id: 'image', name: 'Image', paths: [b(3, 4, 18, 16), c(8.500, 9.500, 1.500), 'M3 17l5-5 4 4 3-3 6 6'], words: 'picture media' },
  { id: 'book', name: 'Docs', paths: ['M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4zM20 4h-6a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z'], words: 'documentation manual wiki' },
  { id: 'edit', name: 'Edit', paths: ['M4 20l1-4L16 5l3 3L8 19zM14 7l3 3'], words: 'write change' },
  { id: 'trash', name: 'Delete', paths: ['M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6'], words: 'remove bin' },
  { id: 'download', name: 'Download', paths: ['M12 4v11M7 11l5 5 5-5M4 20h16'], words: 'pull get' },
  { id: 'upload', name: 'Upload', paths: ['M12 16V5M7 9l5-5 5 5M4 20h16'], words: 'push put' },
  { id: 'pin', name: 'Location', paths: ['M12 21s-7-6-7-11a7 7 0 0 1 14 0c0 5-7 11-7 11z', c(12, 10, 2.500)], words: 'map place region' },
  { id: 'cart', name: 'Cart', paths: ['M3 4h3l2.500 11h10L20 7H7M10 20h.01M17 20h.01'], words: 'shop order store' },
  { id: 'wrench', name: 'Tools', paths: ['M14.700 6.300a4 4 0 0 1 5 5l-9.500 9.500a2.100 2.100 0 0 1-3-3L16.700 8.300M14.700 6.300l3 3'], words: 'maintenance fix build' },
  { id: 'rocket', name: 'Deploy', paths: ['M5 15c-1.500 1-2 4-2 6 2 0 5-.5 6-2M12 15l-3-3c1-5 5-9 11-9 0 6-4 10-9 11z', 'M9 12H4M12 15v5', c(15, 9, 1.500)], words: 'launch release ship' },
  { id: 'eye', name: 'View', paths: ['M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z', c(12, 12, 3)], words: 'monitor watch visible' },
  { id: 'bookmark', name: 'Bookmark', paths: ['M6 3h12v18l-6-4-6 4z'], words: 'save' },
  { id: 'branch', name: 'Branch', paths: [c(6, 5, 2), c(6, 19, 2), c(18, 8, 2), 'M6 7v10M18 10v1c0 3-3 4-8 4.500'], words: 'git fork repository' },
  { id: 'dashboard', name: 'Dashboard', paths: [b(3, 3, 8, 8), b(13, 3, 8, 5), b(13, 10, 8, 11), b(3, 13, 8, 8)], words: 'panel overview' },
  { id: 'list', name: 'List', paths: ['M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01'], words: 'items todo' }
]

// built on first use: the catalog imports this file to resolve `ic-` elements, so it cannot be read while the modules load
let cache: GalleryIcon[] | null = null
export function gallery(): GalleryIcon[] {
  if (cache) return cache
  const fromCatalog: GalleryIcon[] = []
  const seen = new Set<string>()
  for (const g of CATALOG) for (const i of g.items) {
    if (!i.icon) continue
    const sig = i.icon.join('|')
    if (seen.has(sig)) continue
    seen.add(sig)
    fromCatalog.push({ id: i.kind, name: i.label, paths: i.icon, words: i.words ?? '' })
  }
  cache = [...fromCatalog, ...EXTRA.filter((e) => !seen.has(e.paths.join('|')) && !fromCatalog.some((f) => f.id === e.id))]
  return cache
}
export const galleryIcon = (id: string): GalleryIcon | undefined => gallery().find((g) => g.id === id)
