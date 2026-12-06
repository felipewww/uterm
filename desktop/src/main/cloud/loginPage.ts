/**
 * The page the browser lands on when the sign-in ends, served by the app itself on 127.0.0.1. One self-contained document: its own CSS,
 * an inline SVG mark, no script and no outside request (the response carries a CSP that allows nothing else), so it also works offline.
 */
export type LoginPageKind = 'ok' | 'cancelled' | 'foreign'

const COPY: Record<LoginPageKind, { title: string; text: string; hint: string }> = {
  ok: { title: 'You are signed in', text: 'This computer is now connected to your uTerm account. Your diagrams will follow you from here.', hint: 'You can close this tab and go back to uTerm.' },
  cancelled: { title: 'Sign-in cancelled', text: 'Nothing was changed. You can try again from uTerm whenever you like.', hint: 'You can close this tab and go back to uTerm.' },
  foreign: { title: 'This sign-in was not started by uTerm', text: 'For your safety it was ignored and nothing was signed in.', hint: 'Close this tab, then start again from uTerm.' },
}

// Badge drawn on the corner of the mark: a check, a dash or an exclamation mark.
const BADGE: Record<LoginPageKind, { color: string; path: string }> = {
  ok: { color: '#3ddc97', path: 'M7.5 12.5 10.5 15.5 16.5 9' },
  cancelled: { color: '#8b93a7', path: 'M8 12h8' },
  foreign: { color: '#ff6b81', path: 'M12 7.5v5.5M12 16.4v.1' },
}

const CSS = `
:root{color-scheme:dark light;--bg:#0b0d12;--card:#141821;--line:#242a37;--ink:#eef0f6;--soft:#a3abbd;--faint:#6f778a}
@media (prefers-color-scheme:light){:root{--bg:#f3f4f8;--card:#fff;--line:#e2e5ee;--ink:#161a24;--soft:#4b5366;--faint:#7a8296}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif}
main{width:min(440px,100%);padding:40px 36px 32px;text-align:center;background:var(--card);border:1px solid var(--line);border-radius:20px}
.mark{display:block;width:88px;height:88px;margin:0 auto 22px}
h1{margin:0 0 10px;font-size:24px;font-weight:650;letter-spacing:-.015em}
p{margin:0 auto;max-width:340px;color:var(--soft);font-size:15px}
.hint{margin-top:26px;padding-top:20px;border-top:1px solid var(--line);color:var(--faint);font-size:13.5px}
footer{margin-top:18px;color:var(--faint);font-size:12.5px;letter-spacing:.02em}
`

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

export function loginPage(kind: LoginPageKind): string {
  const { title, text, hint } = COPY[kind]
  const badge = BADGE[kind]
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · uTerm</title><style>${CSS}</style></head>
<body><main role="main">
<svg class="mark" viewBox="0 0 88 88" role="img" aria-label="uTerm">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5ac8ff"/><stop offset=".52" stop-color="#8f9bff"/><stop offset="1" stop-color="#b58cff"/></linearGradient></defs>
<rect x="6" y="6" width="68" height="68" rx="18" fill="url(#g)"/>
<rect x="12" y="12" width="56" height="56" rx="13" fill="#0b0d12"/>
<text x="40" y="49" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="25" font-weight="800" fill="#fff" letter-spacing="-1">UT</text>
<rect x="28" y="54" width="24" height="3" rx="1.5" fill="#fff"/>
<circle cx="70" cy="70" r="15" fill="${badge.color}" stroke="var(--card)" stroke-width="4"/>
<path transform="translate(58 58)" d="${badge.path}" fill="none" stroke="#0b0d12" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(text)}</p>
<p class="hint">${escapeHtml(hint)}</p>
</main></body></html>`
}
