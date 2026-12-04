import { reactive } from 'vue'
import type { LibraryEntry, NodeStyle } from '@shared/diagrams'
import { svgUrl } from './svgImport'

/** Your own elements and imported icons. Shared by every diagram; a diagram stores only an element's icon id, name and colours. */
export const library = reactive({ loaded: false, entries: [] as LibraryEntry[] })

export const elements = () => library.entries.filter((e): e is Extract<LibraryEntry, { type: 'element' }> => e.type === 'element')
export const icons = () => library.entries.filter((e): e is Extract<LibraryEntry, { type: 'icon' }> => e.type === 'icon')
/** The image of an imported icon by its element kind (`svg-<id>`), or null when it is not (or no longer) in the library. */
export function importedUrl(kind: string): string | null {
  const id = kind.startsWith('svg-') ? kind.slice(4) : null
  const e = id ? icons().find((i) => i.id === id) : null
  return e ? svgUrl(e.data.svg) : null
}
export const importedName = (kind: string): string | null => icons().find((i) => `svg-${i.id}` === kind)?.name ?? null

export async function loadLibrary(): Promise<void> {
  try { library.entries = await window.echo.diagrams.library() as LibraryEntry[]; library.loaded = true } catch { /* the list stays as it was */ }
}
export async function saveEntry(e: LibraryEntry): Promise<void> {
  await window.echo.diagrams.librarySave(e)
  const i = library.entries.findIndex((x) => x.id === e.id)
  if (i >= 0) library.entries[i] = e; else library.entries.push(e)
}
export async function removeEntry(id: string): Promise<void> {
  await window.echo.diagrams.libraryRemove({ id })
  library.entries = library.entries.filter((x) => x.id !== id)
}
export type ElementDraft = { id: string; name: string; icon: string; color: string; style?: NodeStyle }
