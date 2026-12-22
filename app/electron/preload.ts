// The only door between the window and the main process: a fixed set of calls.
import { contextBridge, ipcRenderer } from 'electron'
import type { GrabReport, GrabRequest, PlanLine } from './grab'
import type { Route } from './grabcore'
import type { MidiHub } from './midihub'

export type GrabState = ReturnType<MidiHub['state']>

type Result<T> = { ok: true; value: T } | { ok: false; error: string }

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const r = (await ipcRenderer.invoke(channel, ...args)) as Result<T>
  if (!r.ok) throw new Error(r.error)
  return r.value
}

const api = {
  appInfo: () => invoke<{ version: string; platform: string }>('app:info'),
  find: () => invoke<{ host: string; name: string }[]>('device:find'),
  connect: (host: string) => invoke<{ host: string; server: string }>('device:connect', host),
  status: () => invoke<any>('device:status'),
  installKey: (password: string) => invoke<boolean>('device:installKey', password),
  forgetHostKey: () => invoke<boolean>('device:forgetHostKey'),
  install: () => invoke<string[]>('device:install'),
  onInstallProgress: (fn: (s: string) => void) => {
    const listener = (_e: unknown, s: string) => fn(s)
    ipcRenderer.on('install:progress', listener)
    return () => {
      ipcRenderer.removeListener('install:progress', listener)
    }
  },
  mcp: <T = any>(tool: string, args: object = {}) => invoke<T>('mcp:call', tool, args),
  readMappings: (project: string) => invoke<{ text: string; exists: boolean; path: string }>('mappings:read', project),
  writeMappings: (project: string, text: string) => invoke<string>('mappings:write', project, text),
  readLog: (lines: number) => invoke<string>('log:read', lines),
  groupPath: () => invoke<string>('group:path'),
  rawMidi: () => invoke<string | null>('midi:raw'),
  localRead: (project: string) => invoke<string | null>('local:read', project),
  localWrite: (project: string, text: string) => invoke<boolean>('local:write', project, text),
  listProjects: () => invoke<{ name: string; local: boolean; device: boolean }[]>('projects:list'),
  readProject: (project: string) => invoke<string>('projects:read', project),
  exportFile: (suggested: string, text: string) => invoke<string | null>('file:export', suggested, text),
  importFile: () => invoke<{ name: string; text: string } | null>('file:import'),
  rawSweep: (channel: number, cc: number) => invoke<boolean>('midi:sweep', channel, cc),
  sendCc: (channel: number, cc: number, value: number) => invoke<boolean>('midi:cc', channel, cc, value),
  grabState: () => invoke<GrabState>('grab:state'),
  grabPort: (key: string, s: { listen: boolean; thru: boolean }) => invoke<GrabState>('grab:port', key, s),
  grabPlan: (routes: Route[], startNotes: Record<number, number>) => invoke<PlanLine[]>('grab:plan', routes, startNotes),
  grab: (req: GrabRequest) => invoke<GrabReport>('grab:run', req),
  onGrabProgress: (fn: (s: string) => void) => {
    const listener = (_e: unknown, s: string) => fn(s)
    ipcRenderer.on('grab:progress', listener)
    return () => {
      ipcRenderer.removeListener('grab:progress', listener)
    }
  },
}

contextBridge.exposeInMainWorld('ccbridge', api)
export type CCBridgeApi = typeof api
