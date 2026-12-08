import { defineConfig } from 'vitepress'

// Served at https://felipewww.github.io/uterm/ (GitHub Pages), hence the base.
export default defineConfig({
  title: 'uTerm',
  description: 'A local-first desktop workspace for talking to your coding agents, by keyboard or by voice.',
  base: '/uterm/',
  cleanUrls: true,
  appearance: 'dark',
  lastUpdated: true,
  head: [
    ['link', { rel: 'icon', href: '/uterm/icon.png' }],
    ['meta', { property: 'og:image', content: 'https://felipewww.github.io/uterm/social-preview.png' }],
    ['meta', { name: 'theme-color', content: '#0f1114' }]
  ],
  themeConfig: {
    logo: '/icon.png',
    siteTitle: 'uTerm',
    nav: [
      { text: 'Guide', link: '/guide/install' },
      { text: 'Modules', link: '/guide/sessions' },
      { text: 'Privacy', link: '/guide/privacy' },
      { text: 'GitHub', link: 'https://github.com/felipewww/uterm' }
    ],
    sidebar: [
      { text: 'Start', items: [
        { text: 'Install', link: '/guide/install' },
        { text: 'Run from source', link: '/guide/source' },
        { text: 'Settings and keys', link: '/guide/settings' }
      ] },
      { text: 'Modules', items: [
        { text: 'Agents: sessions and voice', link: '/guide/sessions' },
        { text: 'Diagrams', link: '/guide/diagrams' },
        { text: 'Databases', link: '/guide/databases' },
        { text: 'Projects', link: '/guide/projects' },
        { text: 'Tasks', link: '/guide/tasks' },
        { text: 'Meetings', link: '/guide/meetings' },
        { text: 'MCP', link: '/guide/mcp' },
        { text: 'ChatGPT', link: '/guide/chatgpt' },
        { text: 'Cloud sync', link: '/guide/cloud' },
        { text: 'Docker', link: '/guide/docker-personal' }
      ] },
      { text: 'More', items: [
        { text: 'Privacy and security', link: '/guide/privacy' },
        { text: 'Status and limits', link: '/guide/status' }
      ] }
    ],
    socialLinks: [{ icon: 'github', link: 'https://github.com/felipewww/uterm' }],
    search: { provider: 'local' },
    editLink: { pattern: 'https://github.com/felipewww/uterm/edit/main/site/:path', text: 'Edit this page' },
    footer: { message: 'MIT licensed. Independent; not affiliated with Anthropic, OpenAI, Google or Amazon.', copyright: 'uTerm' }
  }
})
