import { createApp } from 'vue'
import App from './App.vue'
import { vBackdropClose } from './backdropClose'
import './styles.css'
import { initTerminalBackground, initTheme } from './design/theme'
import '@xterm/xterm/css/xterm.css'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/controls/dist/style.css'
import '@vue-flow/node-resizer/dist/style.css'

initTheme()
initTerminalBackground()
import './styles/projects.css'
import './styles/tasks.css'
import './styles/meetings.css'

createApp(App).directive('backdrop-close', vBackdropClose).mount('#app')
