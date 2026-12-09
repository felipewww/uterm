import DefaultTheme from 'vitepress/theme'
import type { Theme } from 'vitepress'
import Shot from './Shot.vue'
import Tour from './Tour.vue'
import Extras from './Extras.vue'
import Download from './Download.vue'
import './custom.css'
import { h } from 'vue'

export default { extends: DefaultTheme, Layout: () => h(DefaultTheme.Layout, null, { 'home-hero-after': () => [h(Tour), h(Extras)] }), enhanceApp({ app }) { app.component('Shot', Shot); app.component('Download', Download) } } satisfies Theme
