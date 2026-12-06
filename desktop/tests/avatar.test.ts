import { describe, expect, it, vi } from 'vitest'
import { fetchAvatar } from '../src/main/cloud/avatar'

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const reply = (body: Uint8Array | string, type = 'image/png', ok = true) => vi.fn(async () => ({ ok, headers: new Headers({ 'content-type': type }), arrayBuffer: async () => (typeof body === 'string' ? new TextEncoder().encode(body) : body).buffer }) as unknown as Response) as unknown as typeof fetch

describe('the Google profile picture', () => {
  it('becomes a data URL, asked at 128px, from Google image servers only', async () => {
    const f = reply(PNG)
    const out = await fetchAvatar('https://lh3.googleusercontent.com/a/abc=s96-c', f)
    expect(out).toBe(`data:image/png;base64,${Buffer.from(PNG).toString('base64')}`)
    expect((f as unknown as { mock: { calls: string[][] } }).mock.calls[0]![0]).toBe('https://lh3.googleusercontent.com/a/abc=s128-c')
  })
  it('asks nothing of any other host, nor over plain http, nor with credentials in the address', async () => {
    const f = reply(PNG)
    for (const u of ['https://evil.example.com/a.png', 'http://lh3.googleusercontent.com/a', 'https://user:pw@lh3.googleusercontent.com/a', 'https://googleusercontent.com.evil.com/a', 'not a url', '']) expect(await fetchAvatar(u, f)).toBeNull()
    expect(f).not.toHaveBeenCalled()
  })
  it('gives up quietly on anything that is not a small image', async () => {
    expect(await fetchAvatar('https://lh3.googleusercontent.com/a', reply('<html>', 'text/html'))).toBeNull()
    expect(await fetchAvatar('https://lh3.googleusercontent.com/a', reply(PNG, 'image/png', false))).toBeNull()
    expect(await fetchAvatar('https://lh3.googleusercontent.com/a', reply(new Uint8Array(400_000)))).toBeNull()
    expect(await fetchAvatar('https://lh3.googleusercontent.com/a', (async () => { throw new Error('offline') }) as unknown as typeof fetch)).toBeNull()
  })
})
