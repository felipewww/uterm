<script setup lang="ts">
import { onMounted } from 'vue'
import { refreshDiagrams, showDiagram, store } from '../store'
import DiagramCanvas from './DiagramCanvas.vue'

/** The open diagram, full width. Each open diagram is a tab of its own; going into a zoom changes what the tab shows. */
onMounted(() => { void refreshDiagrams() })
</script>

<template>
  <div class="dv">
    <div class="dv-main">
      <DiagramCanvas v-if="store.diagramId" :id="store.diagramId" :key="store.diagramId" :all="store.diagrams" @open="(to) => showDiagram(store.diagramId!, to)" @changed="refreshDiagrams" />
      <p v-else class="dv-blank">Open a diagram from the + menu.</p>
    </div>
  </div>
</template>
