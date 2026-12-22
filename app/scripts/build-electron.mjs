// Bundles the main process and the preload script (CommonJS, as a sandboxed preload must be).
import { build } from 'esbuild'

const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron', '@julusian/midi'], sourcemap: true, logLevel: 'warning' }
await build({ ...common, entryPoints: ['electron/main.ts'], outfile: 'dist-electron/main.cjs' })
await build({ ...common, entryPoints: ['electron/preload.ts'], outfile: 'dist-electron/preload.cjs' })
console.log('built dist-electron/main.cjs, preload.cjs')
