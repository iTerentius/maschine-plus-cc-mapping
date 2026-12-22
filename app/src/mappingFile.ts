// A project's mapping file (projects/<project name>.txt on the SD card), as the app reads and
// writes it. Each mapping line has its label as a comment on the line above; the bridge ignores
// comments. Other lines (settings such as "rate 30") are kept as they are.
//
//   # CC Bridge mappings for "My Song"
//   # Grain Kit / group chain / Phasis / Feedback
//   cc 21 -> group 1 / slot 6 / page 1 / knob 7 / "Feedback"
//
// Mappings on the same channel and CC form a macro, written together under its name:
//
//   # macro cc 22: Filter sweep
//   # Bass / sound 1 / Monark / Cutoff
//   cc 22 (0..63) -> group 2 / sound 1 / slot 1 / page 4 / knob 6 / "Cutoff" [0.2..0.9]
//   # Bass / sound 1 / Saturator / Drive
//   cc 22 (64..127) -> group 2 / sound 1 / slot 2 / page 1 / knob 2 / "Drive" [0..0.6]

import { formatMapping, macroKey, parseMapping, type Mapping } from './mapping'

export type Row = { mapping: Mapping; label: string }
/** Macro names by macroKey (channel and CC). */
export type MacroNames = Record<string, string>

const MACRO = /^macro\s+(?:ch\s+(\d+)\s+)?cc\s+(\d+)\s*:\s*(.*)$/i

/** Rows with each macro's targets together, in order of first appearance. */
export function grouped(rows: Row[]): Row[][] {
  const groups = new Map<string, Row[]>()
  for (const r of rows) {
    const k = macroKey(r.mapping)
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(r)
  }
  return [...groups.values()]
}

export function readMappingFile(text: string): { rows: Row[]; other: string[]; errors: string[]; macros: MacroNames } {
  const rows: Row[] = []
  const other: string[] = []
  const errors: string[] = []
  const macros: MacroNames = {}
  let comment = ''
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#')) {
      const c = line.replace(/^#\s*/, '')
      const mm = MACRO.exec(c)
      if (mm) macros[macroKey({ channel: mm[1] ? Number(mm[1]) : null, cc: Number(mm[2]) })] = mm[3].trim()
      else comment = c
      continue
    }
    if (/^(host|port|rate|log)\s+\S+$/i.test(line)) {
      other.push(line)
    } else {
      try {
        const mapping = parseMapping(line)
        const isHeader = comment.startsWith('CC Bridge mappings')
        rows.push({ mapping, label: isHeader ? '' : comment })
      } catch (e) {
        errors.push((e as Error).message)
      }
    }
    comment = ''
  }
  return { rows, other, errors, macros }
}

export function writeMappingFile(project: string, rows: Row[], other: string[], macros: MacroNames = {}): string {
  const lines = [
    `# CC Bridge mappings for "${project}", written by the CC Bridge app.`,
    '# One mapping per line; the comment above each is its label. Numbers start at 1, as on the Maschine+.',
    ...other,
    '',
  ]
  for (const group of grouped(rows)) {
    const m = group[0].mapping
    const name = macros[macroKey(m)]?.replace(/\n/g, ' ').trim()
    if (group.length > 1 || name)
      lines.push('', `# macro ${m.channel == null ? '' : `ch ${m.channel} `}cc ${m.cc}: ${name || `CC ${m.cc}`}`)
    for (const r of group) {
      if (r.label) lines.push(`# ${r.label.replace(/\n/g, ' ')}`)
      lines.push(formatMapping(r.mapping))
    }
    if (group.length > 1 || name) lines.push('')
  }
  return lines.join('\n') + '\n'
}

/** Where a mapping points, as the MCP tools address it (0-based). */
export function targetArgs(m: Mapping) {
  return {
    group_index: m.group - 1,
    level: m.sound == null ? 'group' : 'sound',
    ...(typeof m.sound === 'number' ? { sound_index: m.sound - 1 } : {}),
    slot_index: m.slot - 1,
  }
}

/** Problems the live bridge has with a mapping (the offline mapper can do more). */
export function liveProblem(m: Mapping): string | null {
  if (m.sound === '*') return "'every sound' isn't supported live"
  if (m.page == null || m.knob == null) return 'pick it again from the device (no page/knob)'
  return null
}
