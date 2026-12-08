/** ChatGPT reaching uTerm through OpenAI's Secure MCP Tunnel. Off until you turn it on; it sees only the projects you tick. */
export interface ChatGptConfig {
  enabled: boolean
  tunnelId: string
  projects: string[]
}
export const DEFAULT_CHATGPT: ChatGptConfig = { enabled: false, tunnelId: '', projects: [] }
export const TUNNEL_ID = /^tunnel_[A-Za-z0-9]{8,64}$/

export interface ChatGptState extends ChatGptConfig {
  hasKey: boolean
  status: 'off' | 'starting' | 'connected' | 'error'
  /** Why it is not connected. Never holds the key. */
  detail: string
}
