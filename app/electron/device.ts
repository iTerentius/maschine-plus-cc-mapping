// Everything that touches the Maschine+ from the main process: SSH (through the system's own
// OpenSSH client, present on every Mac and Linux machine), the bridge install, mapping files.
//
// The app keeps its own SSH key and known_hosts in its user-data folder. The device's root
// password (shown once on the display when SSH Access is switched on) is only used once, to
// install that key.

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { join, relative } from 'node:path'
import { McpClient } from './mcp'

export const SD = '/run/media/mmcblk0p1/Native Instruments'
export const VST_DIR = `${SD}/VST`
export const BRIDGE_DIR = `${SD}/CC Bridge`
export const GROUP_PATH = `${SD}/Maschine 3/Groups/CC Control.mxgrp`
export const PLUGIN_NAME = 'CC Bridge Inst'
const BUNDLE = `${PLUGIN_NAME}.vst3`
const SO_REL = `Contents/x86_64-linux/${PLUGIN_NAME}.so`

export type Paths = { userData: string; resources: string }

// --- helpers ------------------------------------------------------------------------------------

/** Quotes a string for the device's shell (busybox sh). */
export const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** A host is a name or an address, never something ssh could read as an option. */
export function checkHost(host: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9.\-:%]*$/.test(host)) throw new Error(`Not a valid device address: ${host}`)
  return host
}

/** The project's mapping file name, made exactly as the bridge makes it (JUCE createLegalFileName, trimmed). */
export function legalFileName(name: string): string {
  let s = name.replace(/["#@,;:<>*^|?\\/]/g, '')
  if (s.length > 128) {
    const dot = s.lastIndexOf('.')
    s = dot > Math.max(0, s.length - 12) ? s.slice(0, 128 - (s.length - dot)) + s.slice(dot) : s.slice(0, 128)
  }
  return s.trim()
}

export const projectMappingPath = (project: string) => `${BRIDGE_DIR}/projects/${legalFileName(project)}.txt`

type Run = { code: number; stdout: string; stderr: string }

function run(cmd: string, args: string[], opts: { input?: Buffer | string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    // detached: no controlling terminal, so ssh asks SSH_ASKPASS for a password instead of a tty
    const child = spawn(cmd, args, { env: opts.env ?? process.env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => err.push(d))
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 30000)
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() })
    })
    child.stdin.end(opts.input ?? '')
  })
}

// --- SSH ----------------------------------------------------------------------------------------

export class Device {
  readonly host: string
  readonly mcp: McpClient
  private paths: Paths

  constructor(host: string, paths: Paths) {
    this.host = checkHost(host)
    this.paths = paths
    // IPv6 literals need brackets in a URL
    const h = host.includes(':') ? `[${host}]` : host
    this.mcp = new McpClient(`http://${h}:3019/mcp`)
  }

  private get sshDir() {
    const d = join(this.paths.userData, 'ssh')
    mkdirSync(d, { recursive: true, mode: 0o700 })
    return d
  }
  private get keyPath() {
    return join(this.sshDir, 'id_ed25519')
  }

  async ensureKey(): Promise<string> {
    if (!existsSync(this.keyPath)) {
      const r = await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'cc-bridge-app', '-f', this.keyPath])
      if (r.code !== 0) throw new Error(`ssh-keygen failed: ${r.stderr.trim()}`)
    }
    return readFileSync(`${this.keyPath}.pub`, 'utf8').trim()
  }

  private sshArgs(password: boolean): string[] {
    const base = [
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', `UserKnownHostsFile=${join(this.sshDir, 'known_hosts')}`,
      '-o', 'ConnectTimeout=8',
      '-o', 'LogLevel=ERROR',
      '-o', 'ServerAliveInterval=5',
    ]
    return password
      ? [...base, '-o', 'PubkeyAuthentication=no', '-o', 'PreferredAuthentications=password,keyboard-interactive', '-o', 'NumberOfPasswordPrompts=1']
      : [...base, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-i', this.keyPath]
  }

  /** Runs a command on the device as root. */
  async sh(command: string, input?: Buffer | string, timeoutMs = 30000): Promise<Run> {
    return run('ssh', [...this.sshArgs(false), `root@${this.host}`, command], { input, timeoutMs })
  }

  async shOk(command: string, input?: Buffer | string, timeoutMs = 30000): Promise<string> {
    const r = await this.sh(command, input, timeoutMs)
    if (r.code !== 0) throw new Error(r.stderr.trim() || `command failed (${r.code})`)
    return r.stdout
  }

  async keyWorks(): Promise<boolean> {
    if (!existsSync(this.keyPath)) return false
    const r = await this.sh('echo ok', undefined, 15000)
    return r.code === 0 && r.stdout.trim() === 'ok'
  }

  /** Installs the app's key with the root password, once. */
  async installKey(password: string): Promise<void> {
    const pub = await this.ensureKey()
    const askpass = join(this.sshDir, 'askpass.sh')
    writeFileSync(askpass, '#!/bin/sh\nprintf \'%s\\n\' "$CCBRIDGE_PW"\n')
    chmodSync(askpass, 0o700)
    const cmd =
      `mkdir -p /home/root/.ssh && chmod 700 /home/root/.ssh && touch /home/root/.ssh/authorized_keys && ` +
      `(grep -qxF ${q(pub)} /home/root/.ssh/authorized_keys || echo ${q(pub)} >> /home/root/.ssh/authorized_keys) && ` +
      `chmod 600 /home/root/.ssh/authorized_keys && echo installed`
    const r = await run('ssh', [...this.sshArgs(true), `root@${this.host}`, cmd], {
      env: { ...process.env, SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: process.env.DISPLAY || ':0', CCBRIDGE_PW: password },
      timeoutMs: 20000,
    })
    if (r.code !== 0 || !r.stdout.includes('installed')) {
      const msg = r.stderr.trim()
      if (/permission denied/i.test(msg)) throw new Error('The password was not accepted. Use the one the Maschine+ showed when SSH Access was switched on.')
      throw new Error(msg || 'Could not install the key.')
    }
    if (!(await this.keyWorks())) throw new Error('The key was installed but logging in with it failed.')
  }

  /** Forgets the device's host key, after the device was reflashed or factory reset. */
  forgetHostKey() {
    const kh = join(this.sshDir, 'known_hosts')
    if (existsSync(kh)) writeFileSync(kh, '')
  }

  // --- bridge status and install ----------------------------------------------------------------

  private bundleDir() {
    return join(this.paths.resources, BUNDLE)
  }

  private bundleFiles(): string[] {
    const files: string[] = []
    const walk = (d: string) => {
      for (const e of readdirSync(d)) {
        const p = join(d, e)
        if (statSync(p).isDirectory()) walk(p)
        else files.push(relative(this.bundleDir(), p))
      }
    }
    walk(this.bundleDir())
    return files
  }

  bundledMd5(): string {
    return createHash('md5').update(readFileSync(join(this.bundleDir(), SO_REL))).digest('hex')
  }

  /** What's on the SD card: the installed plug-in's checksum, whether Maschine still runs an older one, the group file. */
  async bridgeFiles(): Promise<{ installedMd5: string | null; staleInMemory: boolean; groupFile: boolean; legacyEffect: boolean }> {
    const so = `${VST_DIR}/${BUNDLE}/${SO_REL}`
    const out = await this.shOk(
      `md5sum ${q(so)} 2>/dev/null | cut -d' ' -f1; echo ---; ` +
        `grep -l ${q(`${PLUGIN_NAME}.so (deleted)`)} /proc/[0-9]*/maps 2>/dev/null | head -n 1; echo ---; ` +
        `test -f ${q(GROUP_PATH)} && echo yes; echo ---; test -d ${q(`${VST_DIR}/CC Bridge.vst3`)} && echo yes; true`,
    )
    const [md5, stale, group, legacy] = out.split('---').map((s) => s.trim())
    return { installedMd5: md5 || null, staleInMemory: !!stale, groupFile: group === 'yes', legacyEffect: legacy === 'yes' }
  }

  /** Copies the plug-in and the group file to the SD card. The plug-in goes in next to the old one and is then
   *  moved into place, so a copy Maschine has loaded is never overwritten while in use. */
  async installBridge(log: (s: string) => void): Promise<void> {
    const incoming = `${VST_DIR}/.incoming-cc-bridge`
    await this.shOk(`test -d ${q(SD)} || { echo 'No SD card found on the Maschine+.' >&2; exit 1; }; rm -rf ${q(incoming)} && mkdir -p ${q(incoming)}`)
    for (const rel of this.bundleFiles()) {
      const remote = `${incoming}/${BUNDLE}/${rel}`
      const dir = remote.slice(0, remote.lastIndexOf('/'))
      await this.shOk(`mkdir -p ${q(dir)} && cat > ${q(remote)}`, readFileSync(join(this.bundleDir(), rel)), 120000)
      log(`copied ${rel}`)
    }
    await this.shOk(
      `rm -rf ${q(`${VST_DIR}/${BUNDLE}`)} && mv ${q(`${incoming}/${BUNDLE}`)} ${q(`${VST_DIR}/${BUNDLE}`)} && rmdir ${q(incoming)} && ` +
        // the effect variant from the first test never receives MIDI from Maschine
        `rm -rf ${q(`${VST_DIR}/CC Bridge.vst3`)} && mkdir -p ${q(`${BRIDGE_DIR}/projects`)}`,
    )
    const so = (await this.shOk(`md5sum ${q(`${VST_DIR}/${BUNDLE}/${SO_REL}`)} | cut -d' ' -f1`)).trim()
    if (so !== this.bundledMd5()) throw new Error('The plug-in on the SD card does not match the one in the app.')
    log('plug-in installed and checked')

    const groupDir = GROUP_PATH.slice(0, GROUP_PATH.lastIndexOf('/'))
    const r = await this.sh(`test -f ${q(GROUP_PATH)}`)
    if (r.code === 0) log('CC Control group file already there: kept')
    else {
      await this.shOk(`mkdir -p ${q(groupDir)} && cat > ${q(GROUP_PATH)}`, readFileSync(join(this.paths.resources, 'CC Control.mxgrp')))
      log('CC Control group file copied to Maschine 3/Groups')
    }
  }

  // --- mapping files ------------------------------------------------------------------------------

  async readMappings(project: string): Promise<{ text: string; exists: boolean }> {
    const r = await this.sh(`cat ${q(projectMappingPath(project))}`)
    return r.code === 0 ? { text: r.stdout, exists: true } : { text: '', exists: false }
  }

  async writeMappings(project: string, text: string): Promise<string> {
    const path = projectMappingPath(project)
    // write next to it and move, so the bridge never reads a half-written file
    await this.shOk(`mkdir -p ${q(`${BRIDGE_DIR}/projects`)} && cat > ${q(`${path}.tmp`)} && mv ${q(`${path}.tmp`)} ${q(path)}`, text)
    return path
  }

  async readLog(lines = 40): Promise<string> {
    const r = await this.sh(`tail -n ${Math.max(1, Math.min(500, lines | 0))} ${q(`${BRIDGE_DIR}/bridge.log`)}`)
    return r.code === 0 ? r.stdout : ''
  }
}
