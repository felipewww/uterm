<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { withBase } from 'vitepress'

/** The home page's slider: one screenshot per module, from public/screens/. */
const SLIDES = [
  { label: 'Agents', icon: 'M4 17l6-5-6-5M12 19h8', file: 'hero.png', link: '/guide/sessions', title: 'The real CLIs, not a chat', text: 'Claude Code, Codex and Kiro run as they are. uTerm never answers a permission prompt for you and never puts a chat UI between you and the agent.' },
  { label: 'Voice', icon: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3', file: 'voice.png', link: '/guide/sessions#voice', title: 'Voice in and out', text: 'Whisper runs inside the app, offline. Record, review the text, send. Spoken updates when an agent finishes or needs you.' },
  { label: 'Projects', icon: 'M3 7a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', file: 'projects.png', link: '/guide/projects', title: 'Projects with a knowledge base', text: 'A folder, Markdown documents linked into a graph, and agents that start knowing the project and can search and write its documents.' },
  { label: 'Tasks', icon: 'M3 6l2 2 3-4M3 17l2 2 3-4M12 6h9M12 12h9M12 18h9', file: 'tasks.png', link: '/guide/tasks', title: 'Tasks and follow-ups', text: 'One view of what needs you across projects, a board and a list, and agents that can read and update them.' },
  { label: 'Meetings', icon: 'M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4', file: 'meetings.png', link: '/guide/meetings', title: 'Meetings', text: 'Record system audio and microphone, mark moments, transcribe on your computer or import a Teams transcript.' },
  { label: 'Diagrams', icon: 'M3 4h7v6H3zM14 14h7v6h-7zM6.5 10v7H14', file: 'diagrams.png', link: '/guide/diagrams', title: 'Diagrams per project', text: 'Flows with steps that open diagrams of their own, as deep as you want, and data models drawn as ER diagrams.' },
  { label: 'Databases', icon: 'M4 6c0-4 16-4 16 0s-16 4-16 0v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0', file: 'databases.png', link: '/guide/databases', title: 'Databases', text: 'PostgreSQL and MySQL: browse, query, reverse a schema into a data model, edit tables and foreign keys, drop tables after a clear confirmation.' }
]
const SECONDS = 6

const at = ref(0)
const held = ref(false)
const still = ref(false)
const slide = computed(() => SLIDES[at.value]!)
const go = (i: number): void => { at.value = (i + SLIDES.length) % SLIDES.length }
const next = (): void => go(at.value + 1)
const previous = (): void => go(at.value - 1)

let from: number | null = null
const down = (e: PointerEvent): void => { from = e.clientX }
const up = (e: PointerEvent): void => {
  if (from === null) return
  const moved = e.clientX - from
  from = null
  if (Math.abs(moved) > 40) (moved < 0 ? next : previous)()
}

onMounted(() => { still.value = matchMedia('(prefers-reduced-motion: reduce)').matches })
onUnmounted(() => { from = null })
</script>

<template>
  <section class="tour" :class="{ held, still }" aria-roledescription="carousel" aria-label="A look at uTerm" tabindex="0"
    @mouseenter="held = true" @mouseleave="held = false" @focusin="held = true" @focusout="held = false" @keydown.left.prevent="previous" @keydown.right.prevent="next">
    <div class="tour-tabs">
      <div class="tour-bar">
      <button v-for="(s, i) in SLIDES" :key="s.label" type="button" :class="{ on: i === at }" :aria-current="i === at" @click="go(i)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="s.icon" /></svg>
        <span>{{ s.label }}</span>
        <!-- the bar under the open tab is the timer: when it fills, the next slide comes -->
        <i v-if="i === at && !still" :key="at" :style="{ animationDuration: `${SECONDS}s` }" @animationend="next" />
      </button>
      </div>
    </div>
    <div class="tour-words" :aria-live="held ? 'polite' : 'off'">
      <h2>{{ slide.title }}</h2>
      <p>{{ slide.text }} <a :href="withBase(slide.link)">Read more →</a></p>
    </div>
    <div class="tour-stage">
      <button type="button" class="tour-arrow left" aria-label="Previous screenshot" @click="previous">‹</button>
    <div class="tour-frame" @pointerdown="down" @pointerup="up">
      <img v-for="(s, i) in SLIDES" :key="s.file" :src="withBase(`/screens/${s.file}`)" :alt="s.title" :class="{ on: i === at }" :aria-hidden="i !== at" :loading="i === 0 ? 'eager' : 'lazy'" draggable="false" />
    </div>
      <button type="button" class="tour-arrow right" aria-label="Next screenshot" @click="next">›</button>
    </div>
  </section>
</template>

<style scoped>
.tour { max-width: 1200px; margin: 0 auto 48px; padding: 0 24px; outline: none; }
.tour-tabs { display: flex; justify-content: center; margin-bottom: 28px; }
.tour-bar { display: flex; gap: 2px; max-width: 100%; overflow-x: auto; scrollbar-width: none; padding: 6px; border-radius: 18px; background: linear-gradient(180deg, rgba(255, 255, 255, .05), rgba(255, 255, 255, .02)); border: 1px solid rgba(255, 255, 255, .07); box-shadow: 0 12px 34px rgba(0, 0, 0, .35); }
.tour-bar button { position: relative; flex: none; display: flex; flex-direction: column; align-items: center; gap: 7px; min-width: 94px; padding: 11px 12px 12px; border-radius: 13px; color: var(--vp-c-text-3); font-size: 12.5px; font-weight: 500; line-height: 1; transition: color .25s, background .25s; }
.tour-bar svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; transition: color .25s; }
.tour-bar button:hover { color: var(--vp-c-text-1); background: rgba(255, 255, 255, .04); }
.tour-bar button.on { color: var(--vp-c-text-1); background: linear-gradient(160deg, rgba(90, 200, 255, .16), rgba(181, 140, 255, .16)); }
.tour-bar button.on svg { color: var(--vp-c-brand-1); }
.tour-bar i { position: absolute; left: 22px; right: 22px; bottom: 4px; height: 2px; border-radius: 2px; background: linear-gradient(90deg, #5ac8ff, #b58cff); transform-origin: left; animation: tour-fill linear forwards; }
.tour.held .tour-bar i { animation-play-state: paused; }
.tour.still .tour-bar i { display: none; }
@media (max-width: 640px) { .tour-bar button { min-width: 78px; } }
:global(html:not(.dark) .tour-bar) { background: var(--vp-c-bg-soft); border-color: var(--vp-c-divider); box-shadow: none; }
@keyframes tour-fill { from { transform: scaleX(0) } to { transform: scaleX(1) } }
.tour-frame { position: relative; aspect-ratio: 16 / 10; border-radius: 14px; overflow: hidden; background: #0b0d10; border: 1px solid var(--vp-c-divider); box-shadow: 0 24px 70px rgba(0, 0, 0, .45), 0 0 90px rgba(143, 155, 255, .12); touch-action: pan-y; }
.tour-frame img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; opacity: 0; transform: scale(1.015); transition: opacity .6s ease, transform .6s ease; user-select: none; }
.tour-frame img.on { opacity: 1; transform: none; }
.tour-stage { display: grid; grid-template-columns: 40px minmax(0, 1fr) 40px; align-items: center; gap: 16px; }
.tour-arrow { width: 40px; height: 40px; border-radius: 50%; border: 1px solid var(--vp-c-divider); color: var(--vp-c-text-2); font-size: 24px; line-height: 1; transition: color .2s, background .2s, border-color .2s; }
.tour-arrow:hover { color: #fff; background: var(--vp-c-brand-3); border-color: var(--vp-c-brand-3); }
@media (max-width: 760px) { .tour-stage { display: block; } .tour-arrow { display: none; } }
.tour-words { max-width: 680px; margin: 0 auto 18px; text-align: center; min-height: 104px; }
.tour-words h2 { margin: 0 0 6px; font-size: 20px; font-weight: 600; line-height: 1.3; color: var(--vp-c-text-1); }
.tour-words p { margin: 0; color: var(--vp-c-text-2); font-size: 14px; line-height: 1.7; }
.tour-words a { color: var(--vp-c-brand-1); font-weight: 500; white-space: nowrap; }
@media (max-width: 640px) { .tour-words { min-height: 168px; } }
.tour.still img { transition: none; }
</style>
