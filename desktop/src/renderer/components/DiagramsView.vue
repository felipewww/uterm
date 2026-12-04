<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { deleteDiagram, refreshDiagrams, showDiagram, store } from '../store'
import DiagramCanvas from './DiagramCanvas.vue'
import DiagramsHome from './DiagramsHome.vue'
import ErCanvas from './ErCanvas.vue'

/** The open diagram, full width. Each open diagram is a tab of its own; going into a zoom changes what the tab shows. */
defineEmits<{ create: [kind: 'diagram' | 'model'] }>()
/** Deleting a zoom (and any zoom inside it) brings you back to the diagram it was in. */
async function removeZoom(id: string, parentId: string): Promise<void> {
  await deleteDiagram(id)
  showDiagram(parentId, parentId)
}
onMounted(() => { void refreshDiagrams() })
const isModel = computed(() => store.diagrams.find((d) => d.id === store.diagramId)?.kind === 'er')
</script>

<template>
  <div class="dv">
    <div class="dv-main">
      <ErCanvas v-if="store.diagramId && isModel" :id="store.diagramId" :key="store.diagramId" :all="store.diagrams" />
      <DiagramCanvas v-else-if="store.diagramId" :id="store.diagramId" :key="store.diagramId" :all="store.diagrams" @open="(to) => showDiagram(store.diagramId!, to)" @remove="(id, parent) => removeZoom(id, parent)" @changed="refreshDiagrams" />
      <DiagramsHome v-else @create="(k) => $emit('create', k)" />
    </div>
  </div>
</template>
