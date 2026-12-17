// The main process's calls, as exposed by electron/preload.ts.
import type { CCBridgeApi } from '../electron/preload'

declare global {
  interface Window {
    ccbridge: CCBridgeApi
  }
}

export const api = window.ccbridge

/** Something with call(tool, args), as the mapper's Picker expects. */
export const mcpClient = { call: <T = any>(tool: string, args: object = {}) => api.mcp<T>(tool, args) }

export type Status = {
  host: string
  bundledMd5: string
  app?: { product: string; version: string; standalone: boolean }
  mcpError?: string
  customVsts?: { plugins: { name: string; version: string | null }[]; failed: { file: string; error: string }[] }
  customVstsError?: string
  ssh?: boolean
  files?: { installedMd5: string | null; staleInMemory: boolean; groupFile: boolean; legacyEffect: boolean }
  filesError?: string
}
