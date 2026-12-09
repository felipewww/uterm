<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

/**
 * The download buttons. The files of a version have its number in their name, so the names come from the latest GitHub Release
 * (read in the browser); until it can be read, the buttons go to the page of the Releases.
 */
const REPO = 'felipewww/uterm'
const RELEASES = `https://github.com/${REPO}/releases`
interface Asset { name: string; size: number; browser_download_url: string }
const version = ref('')
const assets = ref<Asset[]>([])
const mine = ref<'linux' | 'mac' | ''>('')

const find = (re: RegExp): Asset | undefined => assets.value.find((a) => re.test(a.name))
const mb = (b: number): string => `${Math.round(b / 1e6)} MB`
const cards = computed(() => [
  { id: 'mac', title: 'macOS', sub: 'Apple Silicon', note: 'Not signed: see the steps below', files: [{ label: 'Download .zip', a: find(/(-arm64-mac|-macOS-arm64)\.zip$/) }] },
  { id: 'linux', title: 'Linux', sub: 'x86-64', note: 'Debian, Ubuntu and similar', files: [{ label: 'Download .deb', a: find(/\.deb$/) }, { label: 'AppImage', a: find(/\.AppImage$/) }] }
])
const checksums = computed(() => find(/^SHA256SUMS\.txt$/))

onMounted(async () => {
  const ua = navigator.userAgent
  mine.value = /Mac/i.test(ua) ? 'mac' : /Linux/i.test(ua) && !/Android/i.test(ua) ? 'linux' : ''
  try {
    const cached = sessionStorage.getItem('uterm.release')
    const r = cached ? JSON.parse(cached) : await (await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } })).json()
    if (!cached && r.tag_name) sessionStorage.setItem('uterm.release', JSON.stringify(r))
    if (r.tag_name && Array.isArray(r.assets)) { version.value = String(r.tag_name).replace(/^v/, ''); assets.value = r.assets }
  } catch { /* the buttons keep pointing to the Releases page */ }
})
</script>

<template>
  <section class="dl" aria-label="Download uTerm">
    <p class="dl-version">
      <template v-if="version">Latest version: <strong>{{ version }}</strong> · <a :href="`${RELEASES}/tag/v${version}`">what changed</a></template>
      <template v-else>Downloads are on the <a :href="RELEASES">Releases page</a>.</template>
    </p>
    <div class="dl-cards">
      <div v-for="c in cards" :key="c.id" class="dl-card" :class="{ mine: mine === c.id }">
        <h3>{{ c.title }} <small>{{ c.sub }}</small></h3>
        <p>{{ c.note }}</p>
        <div class="dl-btns">
          <a v-for="(f, i) in c.files" :key="f.label" class="dl-btn" :class="{ alt: i > 0 }" :href="f.a?.browser_download_url ?? RELEASES">
            {{ f.label }}<small v-if="f.a">{{ mb(f.a.size) }}</small>
          </a>
        </div>
      </div>
    </div>
    <p v-if="checksums" class="dl-sum"><a :href="checksums.browser_download_url">SHA256SUMS.txt</a>: check a download with <code>sha256sum -c SHA256SUMS.txt</code>.</p>
  </section>
</template>

<style scoped>
.dl { margin: 20px 0 8px; }
.dl-version { margin: 0 0 12px; color: var(--vp-c-text-2); font-size: 14px; }
.dl-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
@media (max-width: 640px) { .dl-cards { grid-template-columns: 1fr; } }
.dl-card { padding: 18px 20px; border: 1px solid var(--vp-c-divider); border-radius: 14px; background: var(--vp-c-bg-soft); }
.dl-card.mine { border-color: var(--vp-c-brand-1); background: var(--vp-c-brand-soft); }
.dl-card h3 { margin: 0 0 4px; font-size: 18px; font-weight: 600; border: 0; padding: 0; }
.dl-card h3 small { margin-left: 6px; color: var(--vp-c-text-3); font-size: 13px; font-weight: 400; }
.dl-card p { margin: 0 0 14px; color: var(--vp-c-text-2); font-size: 14px; }
.dl-btns { display: flex; flex-wrap: wrap; gap: 8px; }
.dl-btn { display: inline-flex; align-items: center; gap: 8px; padding: 8px 16px; border-radius: 999px; background: var(--vp-c-brand-3); color: #fff; font-size: 14px; font-weight: 600; text-decoration: none; transition: filter .15s; }
.dl-btn.alt { background: transparent; color: var(--vp-c-text-1); box-shadow: inset 0 0 0 1px var(--vp-c-divider); }
.dl-btn:hover { filter: brightness(1.12); }
.dl-btn small { font-weight: 400; opacity: .8; font-size: 12px; }
.dl-sum { margin: 12px 0 0; color: var(--vp-c-text-3); font-size: 13px; }
</style>
