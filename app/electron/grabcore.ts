// "Grab the last N bars": turns timestamped MIDI into notes and controller events positioned in a
// pattern of an exact length. No Electron or device here, so it can be tested on its own.
//
// Positions are counted in MIDI clocks (24 per quarter note) and converted to Maschine ticks (960
// per quarter note) at the end. Where bar lines come from:
//   clock: MIDI clock with Start or Song Position on one of the inputs (the Deluge as clock master,
//          or the Maschine+ sending clock). Bar 1 starts at Start.
//   maschine: the Maschine+ playhead while it plays (it is synced by Link or clock, or is the
//          master); bar lines are where Maschine has them.
//   free: no shared clock. The tempo comes from the Maschine+ (or a running clock), and the bar
//          starts at the first note played.
import { mapValue } from '../src/mapping'

export const CLOCKS_PER_BEAT = 24
export const TICKS_PER_BEAT = 960
const TICKS_PER_CLOCK = TICKS_PER_BEAT / CLOCKS_PER_BEAT

export type MidiEvent = { t: number; port: string; data: number[] }

/** Clock position over time for one input: every clock tick since the last Start or Song Position. */
export class ClockTrack {
  /** Ticks since the last Start/Song Position: time and position (in clocks). */
  ticks: { t: number; pos: number }[] = []
  running = false
  /** Position is known (there was a Start or Song Position since the clock appeared). */
  aligned = false
  private next = 0
  lastTick = -Infinity

  feed(t: number, status: number, data: number[]) {
    if (status === 0xfa) {
      // Start: the next clock is the downbeat of bar 1
      this.ticks = []
      this.next = 0
      this.running = true
      this.aligned = true
    } else if (status === 0xfb) {
      this.running = true
    } else if (status === 0xfc) {
      this.running = false
    } else if (status === 0xf2 && data.length >= 3) {
      // Song Position: in sixteenth notes (6 clocks each); the next clock plays from there
      this.ticks = []
      this.next = (data[1] | (data[2] << 7)) * 6
      this.aligned = true
    } else if (status === 0xf8) {
      this.lastTick = t
      if (!this.running && this.aligned) return
      // A clock that was already running when we started listening: tempo is usable, bar lines aren't
      this.ticks.push({ t, pos: this.next++ })
      if (this.ticks.length > 24 * 4 * 300) this.ticks.splice(0, 24 * 4 * 100)
    }
  }

  /** Clocks per millisecond over the last couple of beats, or null. */
  rate(): number | null {
    const n = this.ticks.length
    if (n < 8) return null
    const a = this.ticks[Math.max(0, n - 49)]
    const b = this.ticks[n - 1]
    return b.t > a.t ? (b.pos - a.pos) / (b.t - a.t) : null
  }

  bpm(): number | null {
    const r = this.rate()
    return r ? (r * 60000) / CLOCKS_PER_BEAT : null
  }

  /** Position in clocks at time t: interpolated between ticks, extrapolated past the ends. */
  posAt(t: number): number | null {
    const tk = this.ticks
    const n = tk.length
    if (n < 2) return null
    if (t >= tk[n - 1].t) return tk[n - 1].pos + (t - tk[n - 1].t) * (this.rate() ?? 0)
    if (t <= tk[0].t) {
      const r = (tk[1].pos - tk[0].pos) / Math.max(1e-6, tk[1].t - tk[0].t)
      return tk[0].pos - (tk[0].t - t) * r
    }
    let lo = 0
    let hi = n - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (tk[mid].t <= t) lo = mid
      else hi = mid
    }
    const a = tk[lo]
    const b = tk[hi]
    return a.pos + ((t - a.t) / Math.max(1e-6, b.t - a.t)) * (b.pos - a.pos)
  }

  /** Clock is ticking (a tick in the last half second). */
  live(now: number) {
    return now - this.lastTick < 500
  }
}

/** Time → position in clocks, and where bar 1 is. */
export type Timeline = { mode: 'clock' | 'maschine' | 'free'; posAt: (t: number) => number; bpm: number; note: string }

export function linearTimeline(mode: 'maschine' | 'free', t0: number, pos0: number, bpm: number, note: string): Timeline {
  const rate = (bpm * CLOCKS_PER_BEAT) / 60000
  return { mode, bpm, note, posAt: (t) => pos0 + (t - t0) * rate }
}

/** Kit: note → pad as Maschine plays incoming MIDI in a group: pad 1 on the group's Start Note
 *  (36, C1, unless changed in the group's settings), pad 16 fifteen notes up. */
export const DEFAULT_START_NOTE = 36
/**
 * auto: as the Maschine+ plays that channel live (resolved from the project's MIDI routing, see
 *       grab.ts); sound: every note at its pitch on one sound; kit: each note to a pad.
 */
export type Target = { kind: 'auto' } | { kind: 'sound'; sound: number } | { kind: 'kit'; startNote?: number }
export type Route = { channel: number; group: number; target: Target } // channel 1-16, group 0-based (unused for auto)

export type GrabOptions = {
  bars: number
  beatsPerBar: number
  /** Grid in ticks to move note starts to, or 0 for none. */
  quantize: number
  routes: Route[]
}

export type GrabNote = { position_ticks: number; length_ticks: number; pitch: number; velocity: number }
export type GrabCtl = { position_ticks: number; type: 'cc' | 'pitch_bend' | 'channel_pressure'; controller?: number; value: number }
export type GrabPart = { route: Route; notes: GrabNote[]; events: GrabCtl[] }
export type GrabResult = { lengthTicks: number; startPos: number; endPos: number; parts: GrabPart[] }

/**
 * Picks the window: in clock and maschine mode the last `bars` complete bars before `now`; in free
 * mode `bars` bars from the first note played in the last `bars` bars (and a half).
 */
export function grabWindow(tl: Timeline, events: MidiEvent[], opts: GrabOptions, now: number): { start: number; end: number } {
  const barLen = opts.beatsPerBar * CLOCKS_PER_BEAT
  const len = opts.bars * barLen
  if (tl.mode !== 'free') {
    const cur = tl.posAt(now)
    // a note a little before the bar line still belongs to the bar
    const end = Math.floor((cur + 1) / barLen) * barLen
    return { start: end - len, end }
  }
  const channels = new Set(opts.routes.map((r) => r.channel))
  const from = tl.posAt(now) - len - barLen / 2
  let first: number | null = null
  for (const e of events) {
    const [s, , v] = e.data
    if ((s & 0xf0) !== 0x90 || !v || !channels.has((s & 0x0f) + 1)) continue
    const p = tl.posAt(e.t)
    if (p >= from && (first === null || p < first)) first = p
  }
  if (first === null) throw new Error('Nothing was played on the chosen channels in that time.')
  return { start: first, end: first + len }
}

/** Notes and controller moves of each route inside [start, end), as pattern positions. */
export function collect(tl: Timeline, events: MidiEvent[], win: { start: number; end: number }, opts: GrabOptions): GrabResult {
  const { start, end } = win
  const lengthTicks = Math.round((end - start) * TICKS_PER_CLOCK)
  const early = 1.5 // clocks: a note this much before the window's start counts as on the downbeat
  const toTicks = (pos: number) => Math.round((pos - start) * TICKS_PER_CLOCK)
  const q = opts.quantize
  const place = (ticks: number) => {
    let p = Math.max(0, ticks)
    if (q > 0) p = Math.round(p / q) * q
    return p >= lengthTicks ? p - lengthTicks : p // quantized onto the end: it's a loop, so the start
  }

  const parts: GrabPart[] = opts.routes.map((route) => ({ route, notes: [], events: [] }))
  // one channel can feed several groups or sounds, as live
  const byChannel = new Map<number, GrabPart[]>()
  for (const p of parts) byChannel.set(p.route.channel, [...(byChannel.get(p.route.channel) ?? []), p])

  const open = new Map<string, { pos: number; vel: number }>() // channel:pitch → note-on
  const finish = (part: GrabPart, pitch: number, on: { pos: number; vel: number }, offPos: number) => {
    if (on.pos < start - early || on.pos >= end - early) return
    const pos = place(toTicks(on.pos))
    const length = Math.max(10, Math.round((Math.min(offPos, end) - Math.max(on.pos, start)) * TICKS_PER_CLOCK))
    part.notes.push({ position_ticks: pos, length_ticks: Math.min(length, lengthTicks), pitch, velocity: Math.max(1, Math.min(127, on.vel)) })
  }

  for (const e of events) {
    const [s, d1 = 0, d2 = 0] = e.data
    if (s < 0x80 || s >= 0xf0) continue
    const targets = byChannel.get((s & 0x0f) + 1)
    if (!targets) continue
    const kind = s & 0xf0
    const pos = tl.posAt(e.t)
    const key = `${s & 0x0f}:${d1}`
    if (kind === 0x90 && d2 > 0) {
      const prev = open.get(key)
      if (prev) for (const part of targets) finish(part, d1, prev, pos) // retriggered without a note-off
      open.set(key, { pos, vel: d2 })
    } else if (kind === 0x80 || (kind === 0x90 && d2 === 0)) {
      const on = open.get(key)
      if (on) for (const part of targets) finish(part, d1, on, pos)
      open.delete(key)
    } else if (pos >= start && pos < end) {
      const at = toTicks(pos)
      for (const part of targets) {
        if (part.route.target.kind !== 'sound') continue
        if (kind === 0xb0) part.events.push({ position_ticks: at, type: 'cc', controller: d1, value: d2 })
        else if (kind === 0xe0) part.events.push({ position_ticks: at, type: 'pitch_bend', value: d1 | (d2 << 7) })
        else if (kind === 0xd0) part.events.push({ position_ticks: at, type: 'channel_pressure', value: d1 })
      }
    }
  }
  // Still held when the window ends: lasts to the end
  for (const [key, on] of open) {
    for (const part of byChannel.get(Number(key.split(':')[0]) + 1) ?? []) finish(part, Number(key.split(':')[1]), on, end)
  }
  for (const p of parts) {
    p.notes.sort((a, b) => a.position_ticks - b.position_ticks || a.pitch - b.pitch)
    p.events = thin(p.events)
  }
  return { lengthTicks, startPos: start, endPos: end, parts }
}

/** Keeps controller streams to at most one value per 1/64 note per controller (knob sweeps send lots). */
function thin(evs: GrabCtl[]): GrabCtl[] {
  const step = TICKS_PER_BEAT / 16
  const seen = new Map<string, GrabCtl>()
  for (const e of evs) seen.set(`${e.type}:${e.controller ?? ''}:${Math.floor(e.position_ticks / step)}`, e)
  return [...seen.values()].sort((a, b) => a.position_ticks - b.position_ticks)
}

/** Controller values a mapping would see: every CC in [start, end), plus each CC's last value before. */
export function collectCCs(
  tl: Timeline,
  events: MidiEvent[],
  win: { start: number; end: number },
  channelOk: (channel: number) => boolean,
): { moves: { ticks: number; cc: number; value: number }[]; before: Map<number, number> } {
  const moves: { ticks: number; cc: number; value: number }[] = []
  const before = new Map<number, number>()
  for (const e of events) {
    const [s, cc = 0, value = 0] = e.data
    if ((s & 0xf0) !== 0xb0 || !channelOk((s & 0x0f) + 1)) continue
    const pos = tl.posAt(e.t)
    if (pos < win.start) before.set(cc, value)
    else if (pos < win.end) moves.push({ ticks: Math.round((pos - win.start) * TICKS_PER_CLOCK), cc, value })
  }
  return { moves, before }
}

/**
 * Modulation steps (one per Pattern Editor step, as Maschine records them) that make a parameter
 * follow a CC: the value the bridge would set (min..max over CC 0-127), as an offset from the
 * parameter's current value. Every step is written from the first known value on, since Maschine
 * returns to 0 after a step with no following step.
 */
export function modulationSteps(
  moves: { ticks: number; value: number }[],
  before: number | undefined,
  lengthTicks: number,
  stepTicks: number,
  range: { min: number; max: number; zone?: [number, number] | null },
  current: number,
): { position_ticks: number; value: number }[] {
  const steps: { position_ticks: number; value: number }[] = []
  const sorted = [...moves].sort((a, b) => a.ticks - b.ticks)
  let cc = before
  let i = 0
  for (let at = 0; at < lengthTicks; at += stepTicks) {
    // the last value at or before the step's start; a value arriving within the step counts if
    // there was none before (so a CC on the beat, slightly late, still lands on its step)
    while (i < sorted.length && sorted[i].ticks <= at + stepTicks / 4) cc = sorted[i++].value
    if (cc === undefined) {
      if (i < sorted.length && sorted[i].ticks < at + stepTicks) cc = sorted[i].value
      else continue
    }
    const target = mapValue(range, cc) // a macro target's zone and range
    steps.push({ position_ticks: at, value: Math.max(-1, Math.min(1, Math.round((target - current) * 1e4) / 1e4)) })
  }
  return steps
}
