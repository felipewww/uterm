import { watch } from 'vue'
import { useVueFlow } from '@vue-flow/core'

/** A box selects elements only: Vue Flow would also select every arrow touching them. Arrows are picked by clicking them. */
export function useBoxSelect(flow: string): void {
  const { getSelectedEdges, removeSelectedEdges, userSelectionActive } = useVueFlow(flow)
  watch(() => (userSelectionActive.value ? getSelectedEdges.value.length : 0), (n) => { if (n) removeSelectedEdges(getSelectedEdges.value) })
}
