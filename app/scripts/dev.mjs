// Dev: Vite for the window (hot reload), esbuild for the main process, then Electron.
import { spawn } from 'node:child_process'
import { createServer } from 'vite'

const server = await createServer({ server: { port: 5174, strictPort: true } })
await server.listen()
const url = server.resolvedUrls.local[0]
await import('./build-electron.mjs')
const electron = (await import('electron')).default
const child = spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, CCBRIDGE_DEV_URL: url } })
child.on('close', async (code) => {
  await server.close()
  process.exit(code ?? 0)
})
