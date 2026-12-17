// A project's mapping file (projects/<project name>.txt on the SD card), as the app reads and
// writes it. Each mapping line has its label as a comment on the line above; the bridge ignores
// comments. Other lines (settings such as "rate 30") are kept as they are.
//
//   # CC Bridge mappings for "My Song"
//   # Grain Kit / group chain / Phasis / Feedback
//   cc 21 -> group 1 / slot 6 / page 1 / knob 7 / "Feedback"

import { formatMapping, parseMapping, type Mapping } from './mapping'

export type Row = { mapping: Mapping; label: string }

export function readMappingFile(text: string): { rows: Row[]; other: string[]; errors: string[] } {
  const rows: Row[] = []
  const other: string[] = []
  const errors: string[] = []
  let comment = ''
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#')) {
      comment = line.replace(/^#\s*/, '')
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
  return { rows, other, errors }
}

export function writeMappingFile(project: string, rows: Row[], other: string[]): string {
  const lines = [
    `# CC Bridge mappings for "${project}", written by the CC Bridge app.`,
    '# One mapping per line; the comment above each is its label. Numbers start at 1, as on the Maschine+.',
    ...other,
    '',
  ]
  for (const r of rows) {
    if (r.label) lines.push(`# ${r.label.replace(/\n/g, ' ')}`)
    lines.push(formatMapping(r.mapping))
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
