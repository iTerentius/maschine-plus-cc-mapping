import { app, BrowserWindow, ipcMain, session, shell } from 'electron'
import { join } from 'node:path'
import { Device, GROUP_PATH, PLUGIN_NAME, checkHost, projectMappingPath } from './device'
import { McpClient } from './mcp'

// USB links first (fixed addresses, no name lookup), then the network name. One Maschine+ on a USB
// cable answers on all three.
const CANDIDATES = ['192.168.99.1', '192.168.199.1', 'maschine-plus.local']

const paths = () => ({
  userData: app.getPath('userData'),
  // packaged: Resources/device (extraResources); dev: app/resources
  resources: app.isPackaged ? join(process.resourcesPath, 'device') : join(app.getAppPath(), 'resources'),
})

let device: Device | null = null
const need = () => {
  if (!device) throw new Error('Not connected to a Maschine+.')
  return device
}

// Errors cross IPC as plain messages
const handle = (channel: string, fn: (...args: any[]) => Promise<unknown>) =>
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, value: await fn(...args) }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })

handle('app:info', async () => ({ version: app.getVersion(), platform: process.platform }))

handle('device:find', async () => {
  const found: { host: string; name: string }[] = []
  await Promise.all(
    CANDIDATES.map(async (host) => {
      const c = new McpClient(`http://${host}:3019/mcp`)
      c.timeoutMs = 2500
      try {
        const info = await c.connect()
        found.push({ host, name: `${info.name} ${info.version}` })
      } catch {
        /* not there */
      }
    }),
  )
  return found.sort((a, b) => CANDIDATES.indexOf(a.host) - CANDIDATES.indexOf(b.host))
})

handle('device:connect', async (host: string) => {
  const d = new Device(checkHost(host.trim()), paths())
  const info = await d.mcp.connect()
  device = d
  return { host: d.host, server: `${info.name} ${info.version}` }
})

/** Everything the setup screen shows, each check on its own so one failure doesn't hide the rest. */
handle('device:status', async () => {
  const d = need()
  const status: Record<string, unknown> = { host: d.host, bundledMd5: d.bundledMd5() }
  try {
    status.app = await d.mcp.call('get_app_info')
  } catch (e) {
    status.mcpError = (e as Error).message
    return status
  }
  try {
    status.customVsts = await d.mcp.call('list_custom_vsts')
  } catch (e) {
    status.customVstsError = (e as Error).message
  }
  status.ssh = await d.keyWorks()
  if (status.ssh) {
    try {
      status.files = await d.bridgeFiles()
    } catch (e) {
      status.filesError = (e as Error).message
    }
  }
  return status
})

handle('device:installKey', async (password: string) => {
  await need().installKey(password)
  return true
})

handle('device:forgetHostKey', async () => {
  need().forgetHostKey()
  return true
})

handle('device:install', async () => {
  const d = need()
  const steps: string[] = []
  const log = (s: string) => {
    steps.push(s)
    BrowserWindow.getAllWindows()[0]?.webContents.send('install:progress', s)
  }
  try {
    await d.mcp.call('set_custom_vsts', { enabled: true })
    log('Custom VSTs switched on')
  } catch (e) {
    throw new Error(
      `Couldn't switch on Custom VSTs (${(e as Error).message}). On the Maschine+: SETTINGS > SYSTEM > ADVANCED must be unlocked.`,
    )
  }
  await d.installBridge(log)
  const scan = await d.mcp.call<{ plugins: { name: string }[]; failed: { file: string; error: string }[] }>('rescan_custom_vsts')
  const failed = scan.failed.filter((f) => f.file.includes(PLUGIN_NAME))
  if (failed.length) throw new Error(`Maschine couldn't load the plug-in: ${failed.map((f) => f.error).join('; ')}`)
  if (!scan.plugins.some((p) => p.name === PLUGIN_NAME)) throw new Error('The rescan did not find the plug-in.')
  log(`Maschine found ${PLUGIN_NAME}`)
  const files = await d.bridgeFiles()
  if (files.staleInMemory) log('Maschine still runs the previous version: restart the Maschine+ to use this one.')
  return steps
})

handle('mcp:call', async (tool: string, args: object) => need().mcp.call(tool, args ?? {}))

handle('mappings:read', async (project: string) => ({ ...(await need().readMappings(project)), path: projectMappingPath(project) }))
handle('mappings:write', async (project: string, text: string) => need().writeMappings(project, text))
handle('log:read', async (lines: number) => need().readLog(lines))
handle('group:path', async () => GROUP_PATH)

// Linux: Chromium's Web MIDI doesn't list USB devices there, so the Test sweep can go straight to
// the Maschine+'s raw MIDI device (/dev/snd/midiC<card>D0). On a Mac, Web MIDI (CoreMIDI) is used.
async function rawMidiPath(): Promise<string | null> {
  if (process.platform !== 'linux') return null
  const { readFileSync, existsSync } = await import('node:fs')
  try {
    const cards = readFileSync('/proc/asound/cards', 'utf8')
    const m = cards.match(/^\s*(\d+)\s+\[[^\]]*\]:.*MASCHINE Plus/im)
    const path = m ? `/dev/snd/midiC${m[1]}D0` : null
    return path && existsSync(path) ? path : null
  } catch {
    return null
  }
}
handle('midi:raw', async () => rawMidiPath())
handle('midi:sweep', async (channel: number, cc: number) => {
  const path = await rawMidiPath()
  if (!path) throw new Error('No Maschine+ MIDI port: connect it by USB.')
  const { open } = await import('node:fs/promises')
  const f = await open(path, 'w')
  try {
    const values = [...Array.from({ length: 64 }, (_, i) => i * 2), ...Array.from({ length: 64 }, (_, i) => 127 - i * 2)]
    for (const v of values) {
      await f.write(Buffer.from([0xb0 | (channel & 0x0f), cc & 0x7f, v]))
      await new Promise((r) => setTimeout(r, 25))
    }
  } finally {
    await f.close()
  }
  return true
})

function createWindow(show = true) {
  const win = new BrowserWindow({
    show,
    width: 1180,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'CC Bridge',
    backgroundColor: '#16171a',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  // Links open in the system browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  const dev = process.env.CCBRIDGE_DEV_URL
  if (dev) win.loadURL(dev)
  else win.loadFile(join(__dirname, '../dist/index.html'))
  return win
}

/** Test mode (CCBRIDGE_SHOTS=<file.json>): hidden window, runs steps, saves screenshots, quits.
 *  Steps: [{ "wait": ms }, { "js": "code run in the page" }, { "shot": "/path.png" }] */
async function runShots(file: string) {
  const { readFileSync, writeFileSync } = await import('node:fs')
  const steps = JSON.parse(readFileSync(file, 'utf8')) as { wait?: number; js?: string; shot?: string }[]
  const win = createWindow(false)
  await new Promise<void>((r) => win.webContents.once('did-finish-load', () => r()))
  for (const st of steps) {
    if (st.wait) await new Promise((r) => setTimeout(r, st.wait))
    if (st.js) console.log('js:', JSON.stringify(await win.webContents.executeJavaScript(st.js).catch((e) => String(e))))
    if (st.shot) writeFileSync(st.shot, (await win.webContents.capturePage()).toPNG())
  }
  app.quit()
}

app.whenReady().then(() => {
  // Web MIDI for the "Test" button (a CC sweep through the USB MIDI port)
  // (Electron asks for 'midiSysex' even when the page only wants plain MIDI)
  const midi = (permission: string) => permission === 'midi' || permission === 'midiSysex'
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(midi(permission)))
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => midi(permission))
  if (process.env.CCBRIDGE_SHOTS) return void runShots(process.env.CCBRIDGE_SHOTS)
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
