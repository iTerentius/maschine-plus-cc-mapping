// Grab: works out the bars just played (grabcore), then writes them into the open Maschine project
// as new patterns, one per route, of exactly that length.
import { performance } from 'node:perf_hooks'
import { CLOCKS_PER_BEAT, DEFAULT_START_NOTE, TICKS_PER_BEAT, collect, collectCCs, grabWindow, modulationSteps, linearTimeline, type GrabOptions, type GrabPart, type Route, type Timeline } from './grabcore'
import type { MidiHub } from './midihub'
import { parseMappings, type Mapping } from '../src/mapping'
import type { McpClient } from './mcp'

export type Placement = 'new-scene' | 'current-scene' | 'pattern-only'
export type TimingChoice = 'auto' | 'clock' | 'maschine' | 'free'
/** startNotes: per group (0-based), the note of pad 1, as the group's Start Note on the Maschine+. */
/** modulation: write CC moves on mapped CCs (the project's CC Bridge mappings) as Maschine modulation. */
export type GrabRequest = GrabOptions & {
  timing: TimingChoice
  placement: Placement
  startNotes?: Record<number, number>
  modulation?: boolean
  dryRun?: boolean
}

/** The project's CC Bridge mappings text, or null (no SSH, no file). */
export type MappingSource = () => Promise<string | null>

type ModPlan = { mapping: Mapping; steps: { position_ticks: number; value: number }[] }

/**
 * CC moves in the window on CCs the bridge maps (and on channels the CC Control sound hears), as
 * modulation per mapped parameter. Mappings the live bridge can't use ('*' sounds, no knob) are
 * left out, as are CCs nobody moved.
 */
async function planModulation(
  mcp: McpClient,
  mappings: Mapping[],
  cc: ReturnType<typeof collectCCs>,
  lengthTicks: number,
): Promise<{ plans: ModPlan[]; notes: string[] }> {
  const plans: ModPlan[] = []
  const notes: string[] = []
  const stepCache = new Map<number, number>()
  for (const m of mappings) {
    const moves = cc.moves.filter((x) => x.cc === m.cc)
    const before = cc.before.get(m.cc)
    if (!moves.length) continue
    if (m.sound === '*' || m.page == null || m.knob == null) {
      notes.push(`CC ${m.cc} → "${m.param}": skipped (pick it again from the device)`)
      continue
    }
    const where = {
      group_index: m.group - 1,
      level: m.sound == null ? 'group' : 'sound',
      ...(typeof m.sound === 'number' ? { sound_index: m.sound - 1 } : {}),
      slot_index: m.slot - 1,
    }
    const params = await mcp.call<{ pages: { parameters: { index: number; name: string; value: number; automatable?: boolean }[] }[] }>('get_parameters', {
      ...where,
      page_index: m.page - 1,
    })
    const p = params.pages[0]?.parameters.find((x) => x.index === m.knob! - 1)
    if (!p || p.name.toLowerCase() !== m.param.toLowerCase()) {
      notes.push(`CC ${m.cc} → "${m.param}": skipped (that knob is ${p ? `"${p.name}"` : 'empty'} now)`)
      continue
    }
    if (p.automatable === false) {
      notes.push(`CC ${m.cc} → "${m.param}": skipped (Maschine can't modulate it)`)
      continue
    }
    if (!stepCache.has(m.group - 1)) stepCache.set(m.group - 1, (await mcp.call<{ step_ticks: number }>('get_note_settings', { group_index: m.group - 1 })).step_ticks)
    const steps = modulationSteps(moves, before, lengthTicks, stepCache.get(m.group - 1)!, m, p.value)
    if (steps.length) plans.push({ mapping: m, steps })
  }
  return { plans, notes }
}

/** Channels the CC Control sound (the one with the CC Bridge) hears, as live. */
async function controlChannels(mcp: McpClient): Promise<((ch: number) => boolean) | null> {
  const gs = await mcp.call<{ groups: { index: number }[] }>('list_groups')
  for (const g of gs.groups) {
    const ss = await mcp.call<{ sounds: { index: number; modules: { name: string }[] }[] }>('list_sounds', { group_index: g.index })
    const s = ss.sounds.find((x) => x.modules.some((m) => m.name.startsWith('CC Bridge')))
    if (!s) continue
    const r = await mcp.call<{ midi_input: { source: string; channel: number } }>('get_sound_routing', { group_index: g.index, sound_index: s.index })
    if (r.midi_input.source === 'None') return null
    const c = r.midi_input.channel
    return (ch) => c === 0 || ch === c
  }
  return null
}

export type PlanLine = { channel: number; group: number | null; groupName: string; how: string; route: Route | null }

type MidiIn = { source: string; channel: number }

/**
 * Turns "auto" routes into what the Maschine+ does with that channel live, from the project's MIDI
 * routing:
 * - a sound whose own MIDI input is on that channel plays every note at its pitch;
 * - otherwise sounds on the group's input ("Default") on that channel: the group plays them as pads
 *   (note = Start Note + pad - 1, each pad at its own pitch), or, in keyboard mode, every note at
 *   its pitch on the group's focused sound.
 * Channel 0 in a routing means all channels. The group with the CC Bridge is left out.
 */
export async function resolveRoutes(mcp: McpClient, routes: Route[], startNotes: Record<number, number> = {}): Promise<PlanLine[]> {
  const plan: PlanLine[] = []
  const autos = routes.filter((r) => r.target.kind === 'auto')
  let info: { group: number; name: string; keyboard: boolean; focused: number; sounds: { index: number; name: string; input: MidiIn }[] }[] = []
  if (autos.length) {
    const gs = await mcp.call<{ groups: { index: number; name: string }[] }>('list_groups')
    for (const g of gs.groups) {
      const ss = await mcp.call<{ sounds: { index: number; name: string; focused: boolean; modules: { name: string }[] }[] }>('list_sounds', { group_index: g.index })
      if (ss.sounds.some((x) => x.modules.some((m) => m.name.startsWith('CC Bridge')))) continue
      const used = ss.sounds.filter((x) => x.modules.length)
      if (!used.length) continue
      const sounds = []
      for (const x of used) {
        const r = await mcp.call<{ midi_input: MidiIn }>('get_sound_routing', { group_index: g.index, sound_index: x.index })
        sounds.push({ index: x.index, name: x.name, input: r.midi_input })
      }
      const ns = await mcp.call<{ keyboard_mode: boolean }>('get_note_settings', { group_index: g.index })
      info.push({ group: g.index, name: g.name, keyboard: ns.keyboard_mode, focused: ss.sounds.find((x) => x.focused)?.index ?? 0, sounds })
    }
  }
  for (const r of routes) {
    if (r.target.kind !== 'auto') {
      plan.push({ channel: r.channel, group: r.group, groupName: '', how: r.target.kind === 'kit' ? 'pads' : `sound ${r.target.sound + 1}`, route: r.target.kind === 'kit' ? { ...r, target: { kind: 'kit', startNote: r.target.startNote ?? startNotes[r.group] ?? DEFAULT_START_NOTE } } : r })
      continue
    }
    const on = (i: MidiIn) => i.channel === r.channel || i.channel === 0
    let found = false
    for (const g of info) {
      for (const x of g.sounds.filter((x) => x.input.source !== 'None' && x.input.source !== 'Default' && on(x.input))) {
        plan.push({ channel: r.channel, group: g.group, groupName: g.name, how: `${x.name} (its own MIDI input): notes at their pitch`, route: { channel: r.channel, group: g.group, target: { kind: 'sound', sound: x.index } } })
        found = true
      }
      if (g.sounds.some((x) => x.input.source === 'Default' && on(x.input))) {
        found = true
        if (g.keyboard) {
          const f = g.sounds.find((x) => x.index === g.focused)
          plan.push({ channel: r.channel, group: g.group, groupName: g.name, how: `keyboard mode: notes at their pitch on ${f?.name ?? `sound ${g.focused + 1}`}`, route: { channel: r.channel, group: g.group, target: { kind: 'sound', sound: g.focused } } })
        } else {
          const startNote = startNotes[g.group] ?? DEFAULT_START_NOTE
          plan.push({ channel: r.channel, group: g.group, groupName: g.name, how: `pads, pad 1 on note ${startNote}`, route: { channel: r.channel, group: g.group, target: { kind: 'kit', startNote } } })
        }
      }
    }
    if (!found) plan.push({ channel: r.channel, group: null, groupName: '', how: 'nothing on the Maschine+ listens on this channel', route: null })
  }
  return plan
}

type Transport = { playing: boolean; idea_space_playing?: boolean; tempo: number; playhead_ticks: number }
type Scenes = { scenes: { index: number; name: string; patterns: { group_index: number; pattern_index: number }[] }[] }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The Maschine+ playhead now, timed from the middle of the request. */
async function maschineNow(mcp: McpClient): Promise<{ t: number; tr: Transport }> {
  let best: { t: number; tr: Transport; spread: number } | null = null
  for (let i = 0; i < 3; i++) {
    const a = performance.now()
    const tr = await mcp.call<Transport>('get_transport')
    const b = performance.now()
    if (!best || b - a < best.spread) best = { t: (a + b) / 2, tr, spread: b - a }
  }
  return best!
}

async function timeline(hub: MidiHub, mcp: McpClient, choice: TimingChoice): Promise<Timeline> {
  const clock = hub.clock()
  if ((choice === 'auto' || choice === 'clock') && clock?.track.aligned && clock.track.running) {
    const tr = clock.track
    return { mode: 'clock', bpm: tr.bpm() ?? 120, note: `MIDI clock from ${clock.key}`, posAt: (t) => tr.posAt(t) ?? 0 }
  }
  if (choice === 'clock') throw new Error('No running MIDI clock with a Start on the inputs you listen to. Press play on the clock source.')

  const { t, tr } = await maschineNow(mcp)
  if ((choice === 'auto' || choice === 'maschine') && tr.playing) {
    return linearTimeline('maschine', t, tr.playhead_ticks / (TICKS_PER_BEAT / CLOCKS_PER_BEAT), tr.tempo, `Maschine+ playhead, ${tr.tempo} BPM`)
  }
  if (choice === 'maschine') throw new Error("The Maschine+ isn't playing: start it, or pick another timing.")

  const bpm = clock?.track.bpm() ?? tr.tempo
  const from = clock?.track.bpm() ? `MIDI clock from ${clock.key}` : 'the Maschine+'
  return linearTimeline('free', t, 0, bpm, `${Math.round(bpm * 10) / 10} BPM from ${from}, bar 1 at the first note`)
}

/** In clock and Maschine timing, a Grab later than the first beat of a bar waits for that bar to end. */
async function waitForBarLine(tl: Timeline, beatsPerBar: number, onWait: (ms: number) => void) {
  if (tl.mode === 'free') return
  const barLen = beatsPerBar * CLOCKS_PER_BEAT
  const pos = tl.posAt(performance.now())
  const into = pos - Math.floor(pos / barLen) * barLen
  if (into <= CLOCKS_PER_BEAT) return
  const ms = ((barLen - into) / CLOCKS_PER_BEAT) * (60000 / tl.bpm) + 30
  onWait(ms)
  await sleep(ms)
}

/** create_scene's focus arrives through the audio engine just after the call returns. */
async function waitForFocus(mcp: McpClient, scene: number) {
  for (let i = 0; i < 20; i++) {
    const s = await mcp.call<{ focused_scene_index: number | null }>('list_scenes')
    if (s.focused_scene_index === scene) return
    await sleep(100)
  }
}

export type GrabReport = {
  timing: string
  bars: number
  lengthTicks: number
  parts: { channel: number; group: number; pattern: number | null; notes: number; events: number; unmatched: number[]; skipped?: string }[]
  scene: number | null
  dryRun: boolean
  preview?: GrabPart[]
  plan?: PlanLine[]
  /** Parameters given modulation, and mapped CCs that couldn't be. */
  modulation: { group: number; param: string; cc: number; steps: number }[]
  modulationNotes: string[]
}

export async function runGrab(hub: MidiHub, mcp: McpClient, req: GrabRequest, progress: (s: string) => void, mappingSource?: MappingSource): Promise<GrabReport> {
  if (!req.routes.length) throw new Error('Add at least one channel first.')
  const plan = await resolveRoutes(mcp, req.routes, req.startNotes)
  const routes = plan.flatMap((p) => (p.route ? [p.route] : []))
  if (!routes.length) throw new Error('Nothing on the Maschine+ listens on the chosen channels.')
  const tl = await timeline(hub, mcp, req.timing)
  await waitForBarLine(tl, req.beatsPerBar, (ms) => progress(`Waiting ${(ms / 1000).toFixed(1)} s for the bar to end…`))
  let win = grabWindow(tl, hub.events, req, performance.now())
  if (tl.mode === 'clock' && win.start < 0) {
    // Fewer bars since the clock's Start than asked for: wait for the rest (the clock is running)
    const barLen = req.beatsPerBar * CLOCKS_PER_BEAT
    const have = Math.floor(win.end / barLen)
    const ms = (-win.start / CLOCKS_PER_BEAT) * (60000 / tl.bpm) + 30
    progress(`Only ${have} of ${req.bars} bars since the clock started: waiting ${(ms / 1000).toFixed(1)} s for the rest…`)
    await sleep(ms)
    win = grabWindow(tl, hub.events, req, performance.now())
    if (win.start < 0) throw new Error(`Only ${Math.floor(win.end / barLen)} complete bars since the clock started. Did it stop?`)
  }
  const res = collect(tl, hub.events, win, { ...req, routes })
  const report: GrabReport = {
    timing: tl.note,
    bars: req.bars,
    lengthTicks: res.lengthTicks,
    parts: [],
    scene: null,
    dryRun: !!req.dryRun,
    plan,
    modulation: [],
    modulationNotes: [],
  }

  // Knob moves: CCs on mapped CCs → modulation in the pattern of the mapped parameter's group
  let mods: ModPlan[] = []
  if (req.modulation !== false && mappingSource) {
    const hears = await controlChannels(mcp)
    const cc = hears ? collectCCs(tl, hub.events, win, hears) : null
    if (cc?.moves.length) {
      let text: string | null = null
      try {
        text = await mappingSource()
      } catch (e) {
        report.modulationNotes.push(`CC mappings not read: ${(e as Error).message}`)
      }
      if (text) {
        const planned = await planModulation(mcp, parseMappings(text).mappings, cc, res.lengthTicks)
        mods = planned.plans
        report.modulationNotes.push(...planned.notes)
        report.modulation = mods.map((x) => ({ group: x.mapping.group - 1, param: x.mapping.param, cc: x.mapping.cc, steps: x.steps.length }))
      }
    }
  }
  if (req.dryRun) return { ...report, preview: res.parts }
  if (!res.parts.some((p) => p.notes.length || p.events.length) && !mods.length) throw new Error('Nothing was played on the chosen channels in those bars.')

  const before = await mcp.call<Scenes>('list_scenes')
  const made: { group_index: number; pattern_index: number }[] = []
  // A new scene is made first and focused, so create_pattern puts each pattern straight into it
  let newScene: number | null = null
  if (req.placement === 'new-scene' && (res.parts.some((p) => p.notes.length || p.events.length) || mods.length)) {
    progress('Making a scene for it…')
    newScene = (await mcp.call<{ scene_index: number }>('create_scene')).scene_index
    await waitForFocus(mcp, newScene)
  }

  // One pattern per group: everything aimed at a group (several channels, pads and sounds) goes in it
  const byGroup = new Map<number, GrabPart[]>()
  for (const part of res.parts) byGroup.set(part.route.group, [...(byGroup.get(part.route.group) ?? []), part])
  // a group with modulation only still gets a pattern to hold it
  for (const m of mods) if (!byGroup.has(m.mapping.group - 1)) byGroup.set(m.mapping.group - 1, [])

  for (const [group, parts] of byGroup) {
    const bySound = new Map<number, GrabPart['notes']>()
    const eventsBySound = new Map<number, GrabPart['events']>()
    const lines: GrabReport['parts'] = []
    for (const part of parts) {
      const { route } = part
      const line: GrabReport['parts'][number] = { channel: route.channel, group, pattern: null, notes: 0, events: 0, unmatched: [] }
      lines.push(line)
      report.parts.push(line)
      const add = (s: number, ns: GrabPart['notes']) => {
        bySound.set(s, [...(bySound.get(s) ?? []), ...ns])
        line.notes += ns.length
      }
      if (route.target.kind === 'sound') {
        add(route.target.sound, part.notes)
        if (part.events.length) {
          eventsBySound.set(route.target.sound, [...(eventsBySound.get(route.target.sound) ?? []), ...part.events])
          line.events = part.events.length
        }
      } else if (route.target.kind === 'kit') {
        // as Maschine plays incoming notes in a group: pad 1 on the Start Note, … pad 16 fifteen up.
        // Live, a pad plays at its own pitch whatever note triggered it; in a pattern a note's pitch
        // is relative to the sound's base key, so pad hits are written at that key.
        const start = route.target.startNote ?? DEFAULT_START_NOTE
        const pads = new Map<number, GrabPart['notes']>()
        for (const n of part.notes) {
          const pad = n.pitch - start
          if (pad < 0 || pad > 15) {
            if (!line.unmatched.includes(n.pitch)) line.unmatched.push(n.pitch)
            continue
          }
          pads.set(pad, [...(pads.get(pad) ?? []), n])
        }
        for (const [pad, ns] of pads) {
          const key = (await mcp.call<{ base_key: number }>('get_note_settings', { group_index: group, sound_index: pad })).base_key
          add(pad, ns.map((n) => ({ ...n, pitch: key })))
        }
      }
      if (!line.notes && !line.events) line.skipped = line.unmatched.length ? 'no note fell on a pad' : 'nothing played'
    }
    const groupMods = mods.filter((m) => m.mapping.group - 1 === group)
    if (![...bySound.values()].some((n) => n.length) && !eventsBySound.size && !groupMods.length) continue
    progress(`Writing group ${group + 1}…`)

    const created = await mcp.call<{ pattern_index: number }>('create_pattern', { group_index: group })
    const pattern = created.pattern_index
    for (const l of lines) if (!l.skipped) l.pattern = pattern
    made.push({ group_index: group, pattern_index: pattern })
    await mcp.call('set_pattern', { group_index: group, pattern_index: pattern, length_ticks: res.lengthTicks })
    for (const [sound, notes] of bySound) if (notes.length) await mcp.call('add_notes', { sound_index: sound, notes })
    for (const [sound, events] of eventsBySound) await mcp.call('add_midi_events', { sound_index: sound, events })
    for (const m of groupMods) {
      const x = m.mapping
      await mcp.call('add_modulation', {
        group_index: group,
        level: x.sound == null ? 'group' : 'sound',
        ...(typeof x.sound === 'number' ? { sound_index: x.sound - 1 } : {}),
        slot_index: x.slot - 1,
        page_index: x.page! - 1,
        parameter_index: x.knob! - 1,
        steps: m.steps,
      })
    }
    // adding can lengthen a pattern; put the exact length back
    const pats = await mcp.call<{ patterns: { index: number; length_ticks: number }[] }>('list_patterns', { group_index: group })
    const now = pats.patterns.find((p) => p.index === pattern)
    if (now && now.length_ticks !== res.lengthTicks) await mcp.call('set_pattern', { group_index: group, pattern_index: pattern, length_ticks: res.lengthTicks })
  }

  if (made.length && req.placement !== 'current-scene') {
    const after = await mcp.call<Scenes>('list_scenes')
    const groups = new Set(made.map((m) => m.group_index))
    // create_pattern put each pattern in whatever scene had the focus: put back what the scenes
    // that were there before held
    for (const old of before.scenes) {
      const cur = after.scenes.find((s) => s.index === old.index)
      if (!cur) continue
      const fixes: { group_index: number; pattern_index?: number }[] = []
      for (const g of groups) {
        const was = old.patterns.find((p) => p.group_index === g)?.pattern_index
        const is = cur.patterns.find((p) => p.group_index === g)?.pattern_index
        if (was !== is) fixes.push(was === undefined ? { group_index: g } : { group_index: g, pattern_index: was })
      }
      if (fixes.length) await mcp.call('set_scene', { scene_index: old.index, patterns: fixes })
    }
    // Scenes Maschine made on its own for the patterns (no scene had the focus): remove
    const extra = after.scenes
      .filter((s) => s.index !== newScene && !before.scenes.some((o) => o.index === s.index))
      .filter((s) => s.patterns.every((p) => made.some((m) => m.group_index === p.group_index && m.pattern_index === p.pattern_index)))
      .map((s) => s.index)
      .sort((x, y) => y - x)
    for (const i of extra) {
      await mcp.call('edit_scene', { action: 'delete', scene_index: i })
      if (newScene !== null && i < newScene) newScene--
    }
    if (newScene !== null) {
      await mcp.call('set_scene', { scene_index: newScene, patterns: made })
      await mcp.call('set_scene', { scene_index: newScene, name: `Grab ${req.bars} bar${req.bars === 1 ? '' : 's'}` })
      // check, since scene changes go through the audio engine
      const check = (await mcp.call<Scenes>('list_scenes')).scenes.find((s) => s.index === newScene)
      const missing = made.filter((m) => !check?.patterns.some((p) => p.group_index === m.group_index && p.pattern_index === m.pattern_index))
      if (missing.length) {
        await sleep(300)
        await mcp.call('set_scene', { scene_index: newScene, patterns: missing })
      }
      report.scene = newScene
    }
  }
  return report
}
