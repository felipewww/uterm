// Brings OpenAI's tunnel-client (Apache 2.0) that uTerm ships for the ChatGPT access: a pinned version, checked against its SHA-256.
// Used as electron-builder's beforePack hook and before `npm run dev`. Result: build/tunnel-client/<os>-<arch>/ (not in git).
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const VERSION = 'v0.0.22'
const TARGETS = {
  'linux-x64': ['linux-amd64', '4160aa11731139c9403b71fa90bc4a92f9680b85af13d8d65e57dedc68c94ac5'],
  'linux-arm64': ['linux-arm64', '946b8769fc1b98e5e30e701c23bb8cfba5b5b46c20b5fcce98f40a7219aa63ec'],
  'mac-x64': ['darwin-amd64', '6f69af640ad63b6326c215381dbadf3baf6ddc55665504af13fa15ff3cd5b25e'],
  'mac-arm64': ['darwin-arm64', '4fde3bfdf6184749f5633699f79e5e6304b68459aad19bae97f350f628edde8f']
}
const ARCH = { 1: 'x64', 3: 'arm64', x64: 'x64', arm64: 'arm64' } // electron-builder numbers its architectures

async function fetchClient(os, arch) {
  const key = `${os}-${arch}`
  const target = TARGETS[key]
  if (!target) throw new Error(`No tunnel-client for ${key}.`)
  const [name, sha] = target
  const dir = join(__dirname, 'tunnel-client', key)
  const stamp = join(dir, 'VERSION')
  if (existsSync(join(dir, 'tunnel-client-runtime')) && existsSync(stamp) && readFileSync(stamp, 'utf8') === `${VERSION} ${sha}`) return
  const file = `tunnel-client-runtime-${VERSION}-${name}.zip`
  const res = await fetch(`https://github.com/openai/tunnel-client/releases/download/${VERSION}/${file}`)
  if (!res.ok) throw new Error(`Downloading ${file}: HTTP ${res.status}`)
  const data = Buffer.from(await res.arrayBuffer())
  const got = createHash('sha256').update(data).digest('hex')
  if (got !== sha) throw new Error(`${file} does not match its checksum (${got}).`)
  mkdirSync(dir, { recursive: true })
  const zip = join(__dirname, 'tunnel-client', file)
  writeFileSync(zip, data)
  execFileSync('unzip', ['-o', '-q', zip, 'tunnel-client-runtime', 'LICENSE', 'NOTICE', '*-licenses.txt', '-d', dir])
  chmodSync(join(dir, 'tunnel-client-runtime'), 0o755)
  writeFileSync(stamp, `${VERSION} ${sha}`)
  console.log(`tunnel-client ${VERSION} for ${key}`)
}

exports.default = (ctx) => fetchClient(ctx.electronPlatformName === 'darwin' ? 'mac' : ctx.electronPlatformName, ARCH[ctx.arch])

// run by hand (or by `npm run dev`): this computer's own. Without network the app still runs; only the ChatGPT access is unavailable.
if (require.main === module) {
  const os = process.platform === 'darwin' ? 'mac' : process.platform
  fetchClient(os, ARCH[process.arch]).catch((e) => console.warn(`tunnel-client not fetched: ${e.message}`))
}
