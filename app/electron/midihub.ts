// MIDI inputs for Grab: listens to the ports the user picks, keeps the last minutes of what they
// sent with timestamps, follows MIDI clock, and can pass a port's messages on to the Maschine+
// (when the Deluge or Norns is plugged into the computer instead of into the Maschine+).
// RtMidi (@julusian/midi) works the same on macOS (CoreMIDI) and Linux (ALSA sequencer, shared
// with other programs such as SuperCollider).
import { performance } from 'node:perf_hooks'
import { ClockTrack, type MidiEvent } from './grabcore'

type MidiLib = typeof import('@julusian/midi')
let lib: MidiLib | null = null
let libError = ''
function midi(): MidiLib {
  if (!lib) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      lib = require('@julusian/midi') as MidiLib
    } catch (e) {
      libError = (e as Error).message
      throw new Error(`MIDI isn't available: ${libError}`)
    }
  }
  return lib
}

const KEEP_MS = 10 * 60 * 1000
/** The app's own input, for programs to send to (Strudel, SuperCollider): heard and passed on to the
 *  Maschine+, so Grab can take what they play. */
export const VIRTUAL = 'CC Bridge (this app)'
const VIRTUAL_PORT_NAME = 'CC Bridge'
const MASCHINE = /MASCHINE Plus/i

/** Port names without the ALSA "client:port" numbers, which change when a device is plugged in again. */
export const portKey = (name: string) => name.replace(/\s+\d+:\d+$/, '')

/** Other programs' RtMidi clients (and our own) just clutter the list. */
const hidden = (name: string) => /^RtMidi (Input|Output) Client/i.test(name) || name.includes(VIRTUAL_PORT_NAME)

type Listener = {
  key: string
  input: InstanceType<MidiLib['Input']>
  thru: boolean
  clock: ClockTrack
  lastT: number | null
  lastMsg: number
}

export class MidiHub {
  events: MidiEvent[] = []
  private listeners = new Map<string, Listener>()
  private wanted = new Map<string, { listen: boolean; thru: boolean }>([[VIRTUAL, { listen: true, thru: true }]])
  private out: InstanceType<MidiLib['Output']> | null = null
  private outKey: string | null = null
  channelSeen = Array<number>(16).fill(-Infinity)
  // One unopened input to list ports with (each new one is another client on ALSA)
  private probeInput: InstanceType<MidiLib['Input']> | null = null
  private probe() {
    if (!this.probeInput) this.probeInput = new (midi().Input)()
    return this.probeInput
  }

  ports(): string[] {
    const probe = this.probe()
    const names: string[] = []
    for (let i = 0; i < probe.getPortCount(); i++) {
      const n = probe.getPortName(i)
      if (!hidden(n)) names.push(portKey(n))
    }
    return [VIRTUAL, ...new Set(names)]
  }

  settings() {
    return Object.fromEntries(this.wanted)
  }

  set(key: string, s: { listen: boolean; thru: boolean }) {
    // Passing the Maschine+'s own output back into it would loop
    this.wanted.set(key, { listen: s.listen || s.thru, thru: MASCHINE.test(key) ? false : s.thru })
    this.sync()
  }

  /** Opens and closes ports to match what's wanted and what's plugged in. */
  sync() {
    const m = midi()
    const probe = this.probe()
    const index = new Map<string, number>()
    for (let i = 0; i < probe.getPortCount(); i++) index.set(portKey(probe.getPortName(i)), i)

    index.set(VIRTUAL, -1)
    for (const [key, l] of this.listeners) {
      const w = this.wanted.get(key)
      if (!w?.listen || !index.has(key)) {
        l.input.closePort()
        this.listeners.delete(key)
      } else l.thru = w.thru
    }
    for (const [key, w] of this.wanted) {
      if (!w.listen || this.listeners.has(key) || !index.has(key)) continue
      const input = new m.Input()
      // keep clock (timing) messages, drop sysex and active sensing
      input.ignoreTypes(true, false, true)
      const l: Listener = { key, input, thru: w.thru, clock: new ClockTrack(), lastT: null, lastMsg: -Infinity }
      input.on('message', (delta: number, data: number[]) => this.receive(l, delta, data))
      if (key === VIRTUAL) input.openVirtualPort(VIRTUAL_PORT_NAME)
      else input.openPort(index.get(key)!)
      this.listeners.set(key, l)
    }
  }

  private receive(l: Listener, delta: number, data: number[]) {
    const now = performance.now()
    // RtMidi's delta comes from the driver's timestamps, which are steadier than when JavaScript
    // gets round to the message; kept within 50 ms of the arrival time so it can't drift.
    let t = l.lastT === null ? now : l.lastT + delta * 1000
    if (t > now || t < now - 50) t = now
    l.lastT = t
    l.lastMsg = now
    const s = data[0]
    if (s >= 0xf0) l.clock.feed(t, s, data)
    else {
      this.events.push({ t, port: l.key, data: [...data] })
      this.channelSeen[s & 0x0f] = now
      if (this.events.length % 512 === 0) {
        const cut = this.events.findIndex((e) => e.t > now - KEEP_MS)
        if (cut > 0) this.events.splice(0, cut)
      }
    }
    if (l.thru && s !== 0xfe) this.send(data)
  }

  /** Name of the Maschine+ MIDI output, or null when it isn't connected by USB. */
  maschinePort(): string | null {
    const o = this.outProbe()
    for (let i = 0; i < o.getPortCount(); i++) if (MASCHINE.test(o.getPortName(i))) return portKey(o.getPortName(i))
    return null
  }

  private outProbeOutput: InstanceType<MidiLib['Output']> | null = null
  private outProbe() {
    if (!this.outProbeOutput) this.outProbeOutput = new (midi().Output)()
    return this.outProbeOutput
  }

  /** Sends to the Maschine+ (shared with other programs; never takes the device for itself). */
  send(data: number[]): boolean {
    try {
      const m = midi()
      if (!this.out) {
        const o = new m.Output()
        let found = -1
        for (let i = 0; i < o.getPortCount(); i++) if (MASCHINE.test(o.getPortName(i))) found = i
        if (found < 0) {
          o.closePort()
          return false
        }
        o.openPort(found)
        this.out = o
        this.outKey = portKey(o.getPortName(found))
      }
      this.out.sendMessage(data)
      return true
    } catch {
      this.out = null
      return false
    }
  }

  /** Drops the Maschine+ output after it was unplugged, so the next message reopens it. */
  checkOut(ports: string[]) {
    if (this.out && this.outKey && !ports.includes(this.outKey)) {
      try {
        this.out.closePort()
      } catch {
        /* gone */
      }
      this.out = null
    }
  }

  /** The input with a running clock: aligned (had a Start) ones first. */
  clock(now = performance.now()): { key: string; track: ClockTrack } | null {
    let best: { key: string; track: ClockTrack } | null = null
    for (const l of this.listeners.values()) {
      if (!l.clock.live(now) || !l.clock.rate()) continue
      if (!best || (l.clock.aligned && l.clock.running && !(best.track.aligned && best.track.running))) best = { key: l.key, track: l.clock }
    }
    return best
  }

  state() {
    const now = performance.now()
    const c = this.clock(now)
    return {
      ports: this.ports().map((key) => {
        const l = this.listeners.get(key)
        const w = this.wanted.get(key)
        return {
          key,
          listen: !!w?.listen,
          thru: !!w?.thru,
          open: !!l,
          maschine: MASCHINE.test(key),
          activeMsAgo: l ? Math.round(now - l.lastMsg) : null,
          clock: l ? l.clock.live(now) : false,
        }
      }),
      channels: this.channelSeen.map((t) => (now - t < 600 ? 'on' : now - t < 30000 ? 'recent' : '')),
      clock: c
        ? {
            port: c.key,
            bpm: c.track.bpm(),
            running: c.track.running,
            aligned: c.track.aligned,
            pos: c.track.aligned ? c.track.posAt(now) : null,
          }
        : null,
    }
  }

  close() {
    for (const l of this.listeners.values()) l.input.closePort()
    this.listeners.clear()
    this.out?.closePort()
    this.out = null
  }
}
