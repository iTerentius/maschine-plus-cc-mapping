// Mapping model and its one-line text form.
//
//   ch 1 cc 74 -> group 2 / sound * / slot 1 / page 6 / knob 3 / "Cutoff" [0.2..0.8]
//   cc 1 -> group 1 / slot 2 / "Mix"            (group chain, any channel, found by name, full range)
//
// Page and knob are optional, but names repeat (a Sampler has four "Cutoff"s, two on one page), so
// the picker always fills them in. With a knob, the name is a check: the mapping is skipped if
// that knob is now something else (another preset, or a page that changed with the settings).
//
// Numbers are 1-based, as on the device's screens; the MCP tools are 0-based.

export type Mapping = {
  id: string
  channel: number | null // 1-16, null = any channel
  cc: number // 0-127
  group: number // 1-based
  sound: number | '*' | null // 1-based, '*' = every sound of the group, null = the group's own chain
  slot: number // 1-based
  page: number | null // 1-based parameter page, null = first parameter with that name on any page
  knob: number | null // 1-8, position on the page; needs page
  param: string // parameter name as get_parameters lists it
  min: number // 0-1, value at CC 0
  max: number // 0-1, value at CC 127
}

export const newId = () => Math.random().toString(36).slice(2, 10)

export function formatMapping(m: Mapping): string {
  const ch = m.channel == null ? '' : `ch ${m.channel} `
  const sound = m.sound == null ? '' : ` / sound ${m.sound}`
  const range = m.min === 0 && m.max === 1 ? '' : ` [${m.min}..${m.max}]`
  const page = (m.page == null ? '' : ` / page ${m.page}`) + (m.knob == null ? '' : ` / knob ${m.knob}`)
  return `${ch}cc ${m.cc} -> group ${m.group}${sound} / slot ${m.slot}${page} / "${m.param.replace(/"/g, '\\"')}"${range}`
}

const LINE =
  /^\s*(?:ch(?:annel)?\s+(\d+)\s+)?cc\s+(\d+)\s*(?:->|→)\s*group\s+(\d+)\s*(?:\/\s*sound\s+(\d+|\*)\s*)?\/\s*slot\s+(\d+)\s*(?:\/\s*page\s+(\d+)\s*)?(?:\/\s*knob\s+(\d+)\s*)?\/\s*"((?:[^"\\]|\\.)*)"\s*(?:\[\s*([\d.]+)\s*\.\.\s*([\d.]+)\s*\])?\s*$/i

export function parseMapping(line: string): Mapping {
  const m = LINE.exec(line)
  if (!m) throw new Error(`Can't read: ${line.trim()}`)
  const [, ch, cc, group, sound, slot, page, knob, param, min, max] = m
  const mapping: Mapping = {
    id: newId(),
    channel: ch ? Number(ch) : null,
    cc: Number(cc),
    group: Number(group),
    sound: sound == null ? null : sound === '*' ? '*' : Number(sound),
    slot: Number(slot),
    page: page ? Number(page) : null,
    knob: knob ? Number(knob) : null,
    param: param.replace(/\\"/g, '"'),
    min: min ? Number(min) : 0,
    max: max ? Number(max) : 1,
  }
  const err = validate(mapping)
  if (err) throw new Error(`${err}: ${line.trim()}`)
  return mapping
}

export function validate(m: Mapping): string | null {
  if (m.channel != null && (m.channel < 1 || m.channel > 16)) return 'channel must be 1-16'
  if (m.cc < 0 || m.cc > 127) return 'cc must be 0-127'
  if (m.group < 1) return 'group must be 1 or more'
  if (typeof m.sound === 'number' && (m.sound < 1 || m.sound > 16)) return 'sound must be 1-16 or *'
  if (m.slot < 1) return 'slot must be 1 or more'
  if (m.page != null && m.page < 1) return 'page must be 1 or more'
  if (m.knob != null && (m.knob < 1 || m.knob > 8)) return 'knob must be 1-8'
  if (m.knob != null && m.page == null) return 'knob needs a page'
  if (!m.param) return 'parameter name missing'
  if (m.min < 0 || m.min > 1 || m.max < 0 || m.max > 1) return 'range must be within 0..1'
  return null
}

/** Parses a whole text block; blank lines and lines starting with # are skipped. */
export function parseMappings(text: string): { mappings: Mapping[]; errors: string[] } {
  const mappings: Mapping[] = []
  const errors: string[] = []
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    try {
      mappings.push(parseMapping(line))
    } catch (e) {
      errors.push((e as Error).message)
    }
  }
  return { mappings, errors }
}

export const formatMappings = (ms: Mapping[]) => ms.map(formatMapping).join('\n')

const STORE_KEY = 'mplus-cc-mappings'

export function loadStored(): Mapping[] {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]')
  } catch {
    return []
  }
}

export const store = (ms: Mapping[]) => localStorage.setItem(STORE_KEY, JSON.stringify(ms))
