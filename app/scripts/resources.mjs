// Puts the plug-in build into resources/ (shipped inside the app). Build it first: ../vst/build.sh
import { cpSync, existsSync, rmSync } from 'node:fs'

const from = '../vst/dist/CC Bridge Inst.vst3'
const to = 'resources/CC Bridge Inst.vst3'
if (!existsSync(from)) {
  console.error(`Missing ${from}: run ../vst/build.sh first (on Linux, with Docker).`)
  process.exit(1)
}
rmSync(to, { recursive: true, force: true })
cpSync(from, to, { recursive: true })
console.log(`copied ${from} -> ${to}`)
