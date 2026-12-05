/**
 * The script Kiro runs as a stdio MCP server: it carries each JSON line to uTerm's HTTP server and brings the answer back. It is a file in uTerm's
 * data folder (not inside the app package), so its path stays the same. The address and the token come from the environment of the session, or,
 * for a Kiro that does not pass it on, from two files next to it that only you can read (and which only mean something while uTerm runs).
 */
export const BRIDGE_SCRIPT = `'use strict'
const fs = require('fs'), path = require('path'), http = require('http')
const read = (f) => { try { return fs.readFileSync(path.join(__dirname, f), 'utf8').trim() } catch { return '' } }
const url = process.env.ECHO_TERM_MCP_URL || read('url')
const token = process.env.ECHO_TERM_MCP_TOKEN || read('app-token')
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
function post(body) {
  return new Promise((resolve) => {
    const u = new URL(url)
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token } }, (res) => {
      let d = ''; res.on('data', (c) => { d += c }); res.on('end', () => resolve(res.statusCode === 200 ? d : null))
    })
    req.on('error', () => resolve(null)); req.end(body)
  })
}
let buf = '', pending = 0, ended = false
const done = () => { if (ended && pending === 0) process.exit(0) }
// One line at a time, in order: an answer never overtakes the one before it
let chain = Promise.resolve()
function handle(line) {
  pending++
  chain = chain.then(() => answer(line)).catch(() => {}).then(() => { pending--; done() })
}
process.stdin.on('data', (chunk) => {
  buf += chunk; let i
  while ((i = buf.indexOf('\\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) handle(line) }
})
async function answer(line) {
  {
    let msg; try { msg = JSON.parse(line) } catch { return }
    const reply = url && token ? await post(line) : null
    if (reply) { out(JSON.parse(reply)); return }
    if (msg.id === undefined) return // a notification needs no answer
    // uTerm is not running (or refused): still a valid, empty server, so the agent starts without an error
    if (msg.method === 'initialize') out({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'uterm', version: '1.0.0' } } })
    else if (msg.method === 'tools/list') out({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } })
    else if (msg.method === 'ping') out({ jsonrpc: '2.0', id: msg.id, result: {} })
    else out({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'uTerm is not running, or does not know this session.' } })
  }
}
process.stdin.on('end', () => { ended = true; done() })
`
