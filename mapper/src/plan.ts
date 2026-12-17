// Turns MIDI CC lanes + mappings into add_modulation calls for the Maschine+.
//
// Maschine modulation is an offset (-1..1) added to the knob's normalised value, one value per
// Pattern Editor step; a step with no step after it falls back to 0. So each lane becomes one
// value per step, held from the lane's first event to the end of the pattern, as
//   offset = (min + cc/127 * (max - min)) - knob value now.

import type { McpClient } from './mcp'
import type { CcLane, MidiCcData } from './midi'
import type { Mapping } from './mapping'

export type Step = { position_ticks: number; value: number }

export type PlanItem = {
  mapping: Mapping
  lane: CcLane
  group0: number
  level: 'sound' | 'group'
  sound0: number | null
  targetName: string
  slot0: number
  page0: number
  param0: number
  param: string
  base: number
  steps: Step[]
  clipped: number // steps whose offset had to be clamped to -1..1
}

export type Plan = { items: PlanItem[]; notes: string[] }

export type PlanOptions = {
  stepTicks: number // Maschine ticks per Pattern Editor step (get_note_settings.step_ticks)
  ticksPerBeat: number // Maschine ticks per quarter note (list_patterns.ticks_per_beat)
  patternByGroup: Record<number, { index0: number; lengthTicks: number } | undefined> // key: group0
}

type Param = { index: number; name: string; value: number; automatable?: boolean; type?: string }
type ParamsResult = { module?: string; pages: { index: number; name: string; parameters: Param[] }[] }

export function laneForMapping(data: MidiCcData, m: Mapping): { lane?: CcLane; note?: string } {
  const lanes = data.lanes.filter((l) => l.cc === m.cc && (m.channel == null || l.channel === m.channel))
  if (lanes.length === 0) return {}
  if (lanes.length > 1)
    return {
      lane: lanes[0],
      note: `cc ${m.cc} is on channels ${lanes.map((l) => l.channel).join(', ')}; using channel ${lanes[0].channel}. Give the mapping a channel to choose.`,
    }
  return { lane: lanes[0] }
}

export function laneToSteps(
  lane: CcLane,
  ppq: number,
  opts: { stepTicks: number; ticksPerBeat: number; lengthTicks: number; base: number; min: number; max: number },
): { steps: Step[]; clipped: number } {
  const ev = lane.events.map((e) => ({ t: Math.round((e.tick * opts.ticksPerBeat) / ppq), v: e.value }))
  if (ev.length === 0) return { steps: [], clipped: 0 }
  const { stepTicks } = opts
  const first = Math.floor(ev[0].t / stepTicks)
  const last = Math.ceil(opts.lengthTicks / stepTicks) - 1
  const steps: Step[] = []
  let clipped = 0
  let i = 0
  for (let s = first; s <= last; s++) {
    const pos = s * stepTicks
    while (i + 1 < ev.length && ev[i + 1].t <= pos) i++
    const abs = opts.min + (ev[i].v / 127) * (opts.max - opts.min)
    let off = abs - opts.base
    if (off > 1 || off < -1) {
      clipped++
      off = Math.max(-1, Math.min(1, off))
    }
    steps.push({ position_ticks: pos, value: Math.round(off * 10000) / 10000 })
  }
  return { steps, clipped }
}

function findParams(res: ParamsResult, name: string, page0: number | null, param0: number | null): { p: Param; page0: number }[] {
  const want = name.toLowerCase()
  const found: { p: Param; page0: number }[] = []
  for (const page of res.pages)
    if (page0 == null || page.index === page0)
      for (const p of page.parameters) if (p.name.toLowerCase() === want && (param0 == null || p.index === param0)) found.push({ p, page0: page.index })
  return found
}

function describeKnob(res: ParamsResult, page0: number, param0: number): string {
  const p = res.pages.find((pg) => pg.index === page0)?.parameters.find((x) => x.index === param0)
  return p ? `"${p.name}"` : 'nothing'
}

export async function buildPlan(client: McpClient, data: MidiCcData, mappings: Mapping[], opts: PlanOptions): Promise<Plan> {
  const items: PlanItem[] = []
  const notes: string[] = []
  const soundsCache = new Map<number, { index: number; name: string }[]>()

  for (const m of mappings) {
    const { lane, note } = laneForMapping(data, m)
    if (note) notes.push(note)
    if (!lane) continue
    const group0 = m.group - 1
    const pat = opts.patternByGroup[group0]
    const lengthTicks = pat?.lengthTicks || Math.round((data.lengthTicks * opts.ticksPerBeat) / data.ppq)
    if (pat && data.lengthTicks * opts.ticksPerBeat / data.ppq > pat.lengthTicks)
      notes.push(`Group ${m.group}: the MIDI is longer than the pattern; CC after the pattern's end is dropped.`)

    let targets: { sound0: number | null; name: string }[]
    if (m.sound == null) targets = [{ sound0: null, name: `group ${m.group}` }]
    else if (m.sound === '*') {
      if (!soundsCache.has(group0)) {
        const r = await client.call<{ sounds: { index: number; name: string }[] }>('list_sounds', { group_index: group0 })
        soundsCache.set(group0, r.sounds)
      }
      targets = soundsCache.get(group0)!.map((s) => ({ sound0: s.index, name: `${s.index + 1} ${s.name}` }))
    } else targets = [{ sound0: m.sound - 1, name: `sound ${m.sound}` }]

    for (const t of targets) {
      const where = { group_index: group0, slot_index: m.slot - 1, level: t.sound0 == null ? 'group' : 'sound', ...(t.sound0 == null ? {} : { sound_index: t.sound0 }) }
      let res: ParamsResult
      try {
        res = await client.call<ParamsResult>('get_parameters', where)
      } catch (e) {
        if (m.sound !== '*') notes.push(`Group ${m.group} / ${t.name} / slot ${m.slot}: ${(e as Error).message}`)
        continue
      }
      const found = findParams(res, m.param, m.page == null ? null : m.page - 1, m.knob == null ? null : m.knob - 1)
      if (found.length === 0) {
        const at = `Group ${m.group} / ${t.name} / slot ${m.slot} (${res.module ?? '?'})`
        if (m.knob != null) notes.push(`${at}: page ${m.page} knob ${m.knob} is ${describeKnob(res, m.page! - 1, m.knob - 1)}, not "${m.param}"; skipped.`)
        else if (m.sound !== '*') notes.push(`${at}: no parameter "${m.param}"${m.page == null ? '' : ` on page ${m.page}`}.`)
        continue
      }
      if (m.knob == null && found.length > 1 && !notes.some((n) => n.includes(`"${m.param}" is on pages`)))
        notes.push(
          `${res.module ?? '?'}: "${m.param}" is at ${found.map((f) => `page ${f.page0 + 1} knob ${f.p.index + 1}`).join(', ')}; using the first. Add "page N / knob N" to the mapping to choose.`,
        )
      const { p, page0 } = found[0]
      if (p.automatable === false) {
        notes.push(`Group ${m.group} / ${t.name}: "${p.name}" can't be modulated.`)
        continue
      }
      const { steps, clipped } = laneToSteps(lane, data.ppq, {
        stepTicks: opts.stepTicks,
        ticksPerBeat: opts.ticksPerBeat,
        lengthTicks,
        base: p.value,
        min: m.min,
        max: m.max,
      })
      items.push({
        mapping: m,
        lane,
        group0,
        level: where.level as 'sound' | 'group',
        sound0: t.sound0,
        targetName: `${res.module ?? '?'} on ${t.name}`,
        slot0: m.slot - 1,
        page0,
        param0: p.index,
        param: p.name,
        base: p.value,
        steps,
        clipped,
      })
    }
    if (m.sound === '*' && !items.some((it) => it.mapping === m))
      notes.push(`Group ${m.group}: no sound has "${m.param}" in slot ${m.slot}.`)
  }
  return { items, notes }
}

export async function applyPlan(client: McpClient, plan: Plan, opts: PlanOptions, log: (s: string) => void): Promise<void> {
  const groups = [...new Set(plan.items.map((i) => i.group0))]
  for (const g of groups) {
    const pat = opts.patternByGroup[g]
    if (pat) {
      await client.call('edit_pattern', { action: 'focus', group_index: g, pattern_index: pat.index0 })
      log(`Group ${g + 1}: focused pattern ${pat.index0 + 1}`)
    }
  }
  for (const it of plan.items) {
    await client.call('add_modulation', {
      group_index: it.group0,
      level: it.level,
      ...(it.sound0 == null ? {} : { sound_index: it.sound0 }),
      slot_index: it.slot0,
      page_index: it.page0,
      parameter_index: it.param0,
      steps: it.steps,
    })
    log(`✓ cc ${it.lane.cc} (ch ${it.lane.channel}) → group ${it.group0 + 1} / ${it.targetName} / "${it.param}": ${it.steps.length} steps`)
  }
}
