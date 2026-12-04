import type { DiagramDoc } from '@shared/diagrams'

/** What was last copied from a diagram. Kept for the whole run, so it can be pasted into another diagram (or tab) too. */
export const diagramClipboard: { doc: DiagramDoc | null; ids: Set<string>; from: string; pastes: number } = { doc: null, ids: new Set(), from: '', pastes: 0 }
