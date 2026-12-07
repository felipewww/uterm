<script setup lang="ts">
import { computed } from 'vue'
import { activeTab, openProject, openTab, project, projects, tilde } from '../projects'
import { dbs } from '../databases'
import { deleteDiagram, store } from '../store'
import DiagramCanvas from './DiagramCanvas.vue'
import ErCanvas from './ErCanvas.vue'
import KnowledgeGraph from './KnowledgeGraph.vue'
import MarkdownDoc from './MarkdownDoc.vue'
import ProjectIcon from './ProjectIcon.vue'
import ProjectAvatar from './ProjectAvatar.vue'
import ProjectStart from './ProjectStart.vue'
import ProjectStats from './ProjectStats.vue'
import MeetingReview from './MeetingReview.vue'
import QueryPane from './QueryPane.vue'
import TableEditor from './TableEditor.vue'
import TaskBoard from './TaskBoard.vue'
import TaskFilters from './TaskFilters.vue'
import { } from '../projects'

/** What the active tab of a project shows. Terminals are not drawn here: the app's terminal pane shows them. */
const tab = activeTab
const diagram = computed(() => (tab.value?.kind === 'diagram' ? store.diagrams.find((d) => d.id === tab.value!.ref) : undefined))
const query = computed(() => (tab.value?.kind === 'query' ? dbs.tabs.find((t) => t.id === projects.queries[`${projects.current}:${tab.value!.ref}`]) : undefined))
async function removeZoom(id: string, parentId: string): Promise<void> { await deleteDiagram(id); openTab('diagram', parentId) }
</script>

<template>
  <div class="pj-work">
    <ProjectStats v-if="!project && projects.overview" />
    <div v-else-if="!project" class="pj-all">
      <header><h2>Projects</h2><p>A folder on this computer, a knowledge base in Markdown and the agents working on them.</p></header>
      <div class="pj-cards">
        <button v-for="x in projects.list" :key="x.id" type="button" class="pj-card" @click="openProject(x.id)">
          <ProjectAvatar :name="x.name" :badge="x.badge" :color="x.color" />
          <span class="pj-text"><strong>{{ x.name }}</strong><small>{{ x.dir ? tilde(x.dir) : 'no folder on this computer' }}</small>
            <small>{{ x.diagramIds.length }} {{ x.diagramIds.length === 1 ? 'diagram' : 'diagrams' }} · {{ store.sessions.filter((s) => s.projectId === x.id).length }} sessions{{ x.sync ? ' · synced' : '' }}</small></span>
        </button>
        <button type="button" class="pj-card new" @click="projects.dialog = { mode: 'create' }"><span class="pj-avatar" aria-hidden="true"><ProjectIcon name="plus" /></span><span class="pj-text"><strong>New project</strong><small>Join a folder and its knowledge</small></span></button>
      </div>
    </div>

    <MarkdownDoc v-else-if="tab?.kind === 'doc'" :key="`${project.id}:${tab.ref}`" :project-id="project.id" :doc-ref="tab.ref" />
    <KnowledgeGraph v-else-if="tab?.kind === 'graph'" :key="`${project.id}:${tab.ref}`" :project-id="project.id" :around="tab.ref" />
    <div v-else-if="tab?.kind === 'tasks'" class="tk"><TaskFilters :project-id="project.id" /><TaskBoard :project-id="project.id" /></div>
    <MeetingReview v-else-if="tab?.kind === 'meeting'" :key="tab.ref" :meeting-id="tab.ref" in-project />
    <ProjectStats v-else-if="tab?.kind === 'stats'" :key="project.id" :project-id="project.id" />
    <div v-else-if="diagram" class="dv">
<div class="dv-main">
      <ErCanvas v-if="diagram.kind === 'er'" :id="diagram.id" :key="diagram.id" :all="store.diagrams" />
      <DiagramCanvas v-else :id="diagram.id" :key="diagram.id" :all="store.diagrams" @open="(to) => openTab('diagram', to)" @remove="removeZoom" />
    </div>
</div>
    <div v-else-if="query" class="pj-query">
      <TableEditor v-if="query.table" :key="query.id" :tab="query" />
      <QueryPane v-else :key="query.id" :tab="query" />
    </div>
    <p v-else-if="tab" class="pj-empty">This is not on this computer.</p>

    <ProjectStart v-else :project="project" />
  </div>
</template>
