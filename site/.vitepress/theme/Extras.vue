<script setup lang="ts">
import { withBase } from 'vitepress'

/** What the home page's slider cannot show in a picture. */
const CARDS = [
  { title: 'MCP, both ways', link: '/guide/mcp', more: 'How MCP works', tone: 'blue',
    icon: 'M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5',
    text: 'Agents can read your sessions, diagrams and database schemas through uTerm’s own MCP server, and you can plug in external HTTP servers.',
    tags: ['Built-in server', 'Your HTTP servers'] },
  { title: 'Local-first', link: '/guide/privacy', more: 'Privacy and security', tone: 'green',
    icon: 'M12 3l7 3v5c0 5-3 8.500-7 10-4-1.500-7-5-7-10V6zM9 12l2 2 4-4',
    text: 'One SQLite file, keys in the OS keyring, ports on 127.0.0.1, no telemetry. Cloud features are opt-in.',
    tags: ['No telemetry', 'Sync is opt-in'] }
]
</script>

<template>
  <section class="extras">
    <a v-for="c in CARDS" :key="c.title" class="extra" :class="c.tone" :href="withBase(c.link)">
      <span class="extra-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="c.icon" /></svg></span>
      <div class="extra-body">
        <h3>{{ c.title }}</h3>
        <p>{{ c.text }}</p>
        <ul><li v-for="t in c.tags" :key="t">{{ t }}</li></ul>
        <span class="extra-more">{{ c.more }} <b aria-hidden="true">→</b></span>
      </div>
    </a>
  </section>
</template>

<style scoped>
.extras { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; max-width: 1088px; margin: 8px auto 0; padding: 0 24px; }
/* no outline: the card is only a wash of its own colour that fades into the page */
.extra { --tone: 90, 200, 255; --other: 143, 155, 255; display: flex; gap: 20px; padding: 30px 28px; border-radius: 20px; background: linear-gradient(150deg, rgba(var(--tone), .10), rgba(var(--other), .035) 55%, rgba(255, 255, 255, .018)); color: inherit; text-decoration: none; transition: transform .25s ease, background-color .25s ease, filter .25s ease; }
.extra.green { --tone: 61, 220, 151; --other: 90, 200, 255; }
.extra:hover { transform: translateY(-3px); filter: brightness(1.18); }
.extra-icon { flex: none; display: grid; place-items: center; width: 52px; height: 52px; border-radius: 16px; background: linear-gradient(140deg, rgb(var(--tone)), rgb(var(--other))); color: #0d0f12; box-shadow: 0 10px 24px rgba(var(--tone), .22); }
.extra svg { width: 26px; height: 26px; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
.extra-body { display: flex; flex-direction: column; min-width: 0; }
.extra h3 { margin: 2px 0 8px; font-size: 19px; font-weight: 600; line-height: 1.3; letter-spacing: -.01em; color: var(--vp-c-text-1); }
.extra p { margin: 0; color: var(--vp-c-text-2); font-size: 14px; line-height: 1.75; }
.extra ul { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 16px 0 20px; padding: 0; list-style: none; }
.extra li { display: flex; align-items: center; gap: 7px; color: var(--vp-c-text-1); font-size: 12.5px; }
.extra li::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: rgb(var(--tone)); }
.extra-more { margin-top: auto; color: rgb(var(--tone)); font-size: 13.5px; font-weight: 600; }
.extra-more b { display: inline-block; margin-left: 4px; transition: transform .25s; }
.extra:hover .extra-more b { transform: translateX(4px); }
:global(html:not(.dark) .extra.green) { --tone: 22, 150, 95; --other: 30, 130, 170; }
:global(html:not(.dark) .extra.blue) { --tone: 30, 120, 200; --other: 90, 100, 200; }
@media (max-width: 720px) { .extras { grid-template-columns: 1fr; } }
@media (max-width: 420px) { .extra { flex-direction: column; } }
</style>
