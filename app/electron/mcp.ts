// Minimal MCP client for the Maschine+ server (Streamable HTTP, JSON-RPC over POST).
// Shared with mapper/src/mcp.ts; runs in Electron's main process here.

export class McpError extends Error {}

type JsonRpcResponse = {
  id?: number
  result?: { content?: { type: string; text?: string }[]; isError?: boolean } & Record<string, unknown>
  error?: { code: number; message: string }
}

export class McpClient {
  private sessionId: string | null = null
  private nextId = 1
  readonly url: string
  timeoutMs = 8000

  constructor(url: string) {
    this.url = url
  }

  private async post(body: object): Promise<Response> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId
    return fetch(this.url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs) })
  }

  private static async readMessage(res: Response): Promise<JsonRpcResponse> {
    const type = res.headers.get('Content-Type') ?? ''
    const text = await res.text()
    if (type.includes('text/event-stream')) {
      // Take the last JSON-RPC message carried in the stream's data lines.
      const datas = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim())
      for (let i = datas.length - 1; i >= 0; i--) {
        try {
          const msg = JSON.parse(datas[i])
          if ('result' in msg || 'error' in msg) return msg
        } catch {
          /* not JSON, keep looking */
        }
      }
      throw new McpError('No JSON-RPC response in event stream')
    }
    return JSON.parse(text)
  }

  async connect(): Promise<{ name: string; version: string }> {
    this.sessionId = null
    const res = await this.post({
      jsonrpc: '2.0',
      id: this.nextId++,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'cc-bridge-app', version: '0.2.0' },
      },
    })
    if (!res.ok) throw new McpError(`initialize failed: HTTP ${res.status}`)
    this.sessionId = res.headers.get('Mcp-Session-Id')
    const msg = await McpClient.readMessage(res)
    if (msg.error) throw new McpError(msg.error.message)
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' })
    const info = (msg.result?.serverInfo ?? {}) as { name?: string; version?: string }
    return { name: info.name ?? '?', version: info.version ?? '?' }
  }

  /** Calls a tool and returns its result parsed from the first text content (JSON when possible). */
  async call<T = any>(name: string, args: object = {}, retry = true): Promise<T> {
    if (!this.sessionId) await this.connect()
    const res = await this.post({
      jsonrpc: '2.0',
      id: this.nextId++,
      method: 'tools/call',
      params: { name, arguments: args },
    })
    if ((res.status === 404 || res.status === 400) && retry) {
      // Session expired (e.g. Maschine restarted): reconnect once.
      await this.connect()
      return this.call<T>(name, args, false)
    }
    if (!res.ok) throw new McpError(`${name}: HTTP ${res.status}`)
    const msg = await McpClient.readMessage(res)
    if (msg.error) throw new McpError(`${name}: ${msg.error.message}`)
    const text = msg.result?.content?.find((c) => c.type === 'text')?.text ?? ''
    if (msg.result?.isError) throw new McpError(`${name}: ${text}`)
    try {
      return JSON.parse(text) as T
    } catch {
      return text as unknown as T
    }
  }
}
