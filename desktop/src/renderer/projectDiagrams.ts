import { refreshDiagrams } from './store'

/** A new diagram or model made from a project, at the top level of the diagrams module. */
export async function createDiagramIn(kind: 'flow' | 'er'): Promise<string> {
  const meta = await window.echo.diagrams.create({ kind, name: kind === 'er' ? 'New data model' : 'New diagram', folderId: null }) as { id: string }
  await refreshDiagrams()
  return meta.id
}
