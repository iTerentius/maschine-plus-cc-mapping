// Mappings for the project open on the Maschine+: the CC Control group, the list of CC → parameter
// mappings (saved to projects/<project>.txt on the SD card), and a test sweep per mapping.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, mcpClient } from './api'
import { formatMapping, newId, type Mapping } from './mapping'
import { liveProblem, readMappingFile, targetArgs, writeMappingFile, type Row } from './mappingFile'
import { Picker, type PickedTarget } from './Picker'

type Project = { name: string; file: string | null; modified: boolean; group_count: number }
type Control = { group0: number; groupName: string; sound0: number; channel: number; source: string }
type Group = { index: number; name: string }

const FIRST_CC = 20
// CCs with standard meanings that other gear reacts to
const RESERVED = new Set([0, 1, 2, 7, 10, 11, 32, 64, 65, 66, 67, 120, 121, 122, 123, 124, 125, 126, 127])

export function Mappings() {
  const [project, setProject] = useState<Project | null>(null)
  const [groups, setGroups] = useState<Group[]>([])
  const [control, setControl] = useState<Control | null | undefined>(undefined) // undefined = not looked yet
  const [rows, setRows] = useState<Row[]>([])
  const [other, setOther] = useState<string[]>([])
  const [savedText, setSavedText] = useState('')
  const [fileInfo, setFileInfo] = useState<{ path: string; exists: boolean } | null>(null)
  const [picked, setPicked] = useState<PickedTarget | null>(null)
  const [cc, setCc] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn'; text: string } | null>(null)
  const [midiOut, setMidiOut] = useState<MIDIOutput | null>(null)
  const [rawMidi, setRawMidi] = useState<string | null>(null)
  const canTest = !!midiOut || !!rawMidi
  const projectName = useRef<string | null>(null)

  const text = useMemo(() => (project ? writeMappingFile(project.name, rows, other) : ''), [project, rows, other])
  const dirty = project != null && text !== savedText

  const nextCc = useCallback((rs: Row[]) => {
    const used = new Set(rs.map((r) => r.mapping.cc))
    for (let c = FIRST_CC; c < 120; c++) if (!used.has(c) && !RESERVED.has(c)) return c
    return FIRST_CC
  }, [])

  const run = async (label: string, f: () => Promise<void>) => {
    setBusy(label)
    setMsg(null)
    try {
      await f()
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message })
    } finally {
      setBusy('')
    }
  }

  const findControl = async (): Promise<Control | null> => {
    const gs = await api.mcp<{ groups: Group[] }>('list_groups')
    setGroups(gs.groups)
    for (const g of gs.groups) {
      const r = await api.mcp<{ sounds: { index: number; modules: { name: string }[] }[] }>('list_sounds', { group_index: g.index })
      const s = r.sounds.find((x) => x.modules.some((m) => m.name === 'CC Bridge Inst'))
      if (s) {
        const routing = await api.mcp<{ midi_input: { source: string; channel: number } }>('get_sound_routing', { group_index: g.index, sound_index: s.index })
        return { group0: g.index, groupName: g.name, sound0: s.index, channel: routing.midi_input.channel, source: routing.midi_input.source }
      }
    }
    return null
  }

  const load = () =>
    run('Loading the project…', async () => {
      const p = await api.mcp<Project>('get_project')
      setProject(p)
      projectName.current = p.name
      setControl(await findControl())
      const f = await api.readMappings(p.name)
      setFileInfo({ path: f.path, exists: f.exists })
      const parsed = readMappingFile(f.text)
      setRows(parsed.rows)
      setOther(parsed.other)
      setSavedText(f.exists ? writeMappingFile(p.name, parsed.rows, parsed.other) : writeMappingFile(p.name, [], []))
      setCc(String(nextCc(parsed.rows)))
      setPicked(null)
      if (parsed.errors.length) setMsg({ kind: 'warn', text: `Some lines in the file couldn't be read: ${parsed.errors.join('; ')}` })
    })

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Notice when another project is loaded on the device
  const [otherProject, setOtherProject] = useState<string | null>(null)
  useEffect(() => {
    const t = setInterval(async () => {
      try {
        const p = await api.mcp<Project>('get_project')
        setOtherProject(projectName.current != null && p.name !== projectName.current ? p.name : null)
      } catch {
        /* device gone for a moment */
      }
    }, 3000)
    return () => clearInterval(t)
  }, [])

  const addControl = () =>
    run('Adding the CC Control group…', async () => {
      const path = await api.groupPath()
      const p = await api.mcp<Project>('get_project')
      await api.mcp('import_group', { path, group_index: p.group_count })
      const c = await findControl()
      if (!c) throw new Error('The group was added, but no CC Bridge Inst was found in it. Is the plug-in installed (Setup)?')
      setControl(c)
      setProject(await api.mcp<Project>('get_project'))
      setMsg({ kind: 'ok', text: `Added "${c.groupName}" as group ${c.group0 + 1}. Save the project on the Maschine+ to keep it.` })
    })

  const setChannel = (channel: number) =>
    run('Setting the channel…', async () => {
      if (!control) return
      const r = await api.mcp<{ midi_input: { source: string; channel: number } }>('set_sound_routing', {
        group_index: control.group0,
        sound_index: control.sound0,
        midi_input: { source: 'All', channel },
      })
      setControl({ ...control, channel: r.midi_input.channel, source: r.midi_input.source })
    })

  const addPicked = () => {
    if (!picked) return
    const n = Number(cc)
    if (!Number.isInteger(n) || n < 0 || n > 127) return setMsg({ kind: 'error', text: 'The CC number must be 0-127.' })
    const clash = rows.find((r) => r.mapping.cc === n)
    const mapping: Mapping = {
      id: newId(),
      channel: null,
      cc: n,
      group: picked.group,
      sound: picked.sound,
      slot: picked.slot,
      page: picked.page,
      knob: picked.knob,
      param: picked.param,
      min: 0,
      max: 1,
    }
    const next = [...rows, { mapping, label: picked.label }]
    setRows(next)
    setPicked(null)
    setCc(String(nextCc(next)))
    setMsg(clash ? { kind: 'warn', text: `CC ${n} now moves two parameters: "${clash.label || formatMapping(clash.mapping)}" too.` } : null)
  }

  const update = (id: string, change: Partial<Mapping>) =>
    setRows(rows.map((r) => (r.mapping.id === id ? { ...r, mapping: { ...r.mapping, ...change } } : r)))

  const save = () =>
    run('Saving…', async () => {
      if (!project) return
      const path = await api.writeMappings(project.name, text)
      setSavedText(text)
      setFileInfo({ path, exists: true })
      setMsg({ kind: 'ok', text: 'Saved to the Maschine+. The bridge picks it up within a few seconds.' })
    })

  // --- test: a CC sweep through the USB MIDI port, then the knob goes back where it was ----------
  useEffect(() => {
    api.rawMidi().then(setRawMidi).catch(() => setRawMidi(null))
    navigator
      .requestMIDIAccess?.()
      .then((access) => {
        const pick = () => setMidiOut([...access.outputs.values()].find((o) => /maschine/i.test(o.name ?? '')) ?? null)
        pick()
        access.onstatechange = pick
      })
      .catch(() => setMidiOut(null))
  }, [])

  const test = (row: Row) =>
    run(`Testing CC ${row.mapping.cc}…`, async () => {
      if (!canTest || !control) return
      const m = row.mapping
      const where = { ...targetArgs(m), page_index: (m.page ?? 1) - 1 }
      const before = await api.mcp<{ pages: { parameters: { index: number; value: number; display: string }[] }[] }>('get_parameters', where)
      const param = before.pages[0]?.parameters.find((p) => p.index === (m.knob ?? 1) - 1)
      const channel = control.channel === 0 ? 0 : control.channel - 1
      if (midiOut) {
        const values = [...Array.from({ length: 64 }, (_, i) => i * 2), ...Array.from({ length: 64 }, (_, i) => 127 - i * 2)]
        const t0 = performance.now()
        values.forEach((v, i) => midiOut.send([0xb0 | channel, m.cc, v], t0 + i * 25))
        await new Promise((r) => setTimeout(r, values.length * 25 + 500))
      } else {
        await api.rawSweep(channel, m.cc)
        await new Promise((r) => setTimeout(r, 500))
      }
      if (param) await api.mcp('set_parameter', { ...where, parameter_index: param.index, value: param.value })
      setMsg({ kind: 'ok', text: `Swept CC ${m.cc} up and down and put "${m.param}" back to ${param?.display ?? 'where it was'}. Check the Log tab if nothing moved.` })
    })

  if (!project) return <p className="muted">{busy || msg?.text}</p>

  const groupName = (g: number) => groups.find((x) => x.index === g - 1)?.name

  return (
    <div className="mappings">
      <div className="projecthead">
        <div>
          <div className="muted small">Project on the Maschine+</div>
          <h2>{project.name}</h2>
        </div>
        <button onClick={load} disabled={!!busy}>
          Reload
        </button>
      </div>
      {otherProject && (
        <p className="warn">
          The Maschine+ now has "{otherProject}" open. {dirty ? 'Save or drop your changes here, then ' : ''}
          <button className="link" onClick={load}>
            switch to it
          </button>
          .
        </p>
      )}
      {!project.file && <p className="warn">This project hasn't been saved on the Maschine+ yet. Save it there first: its mappings are kept under its name.</p>}

      <section>
        <h3>CC Control group</h3>
        {control === undefined ? (
          <p className="muted">Looking…</p>
        ) : control === null ? (
          <div className="row">
            <span>This project has no CC Control group yet. The bridge only hears MIDI through it.</span>
            <button className="primary" onClick={addControl} disabled={!!busy}>
              Add CC Control group
            </button>
          </div>
        ) : (
          <div className="row">
            <span>
              Group {control.group0 + 1} "{control.groupName}", sound {control.sound0 + 1}, listens on
            </span>
            <select value={control.channel} onChange={(e) => setChannel(Number(e.target.value))} disabled={!!busy}>
              <option value={0}>all channels</option>
              {Array.from({ length: 16 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  channel {i + 1}
                </option>
              ))}
            </select>
            {control.source !== 'All' && <span className="muted">from {control.source}</span>}
            <span className="muted">Send your CCs on this channel. A channel of its own keeps other MIDI out.</span>
          </div>
        )}
      </section>

      <section>
        <div className="row spread">
          <h3>Mappings</h3>
          <div className="row">
            {dirty && <span className="warn">Not saved</span>}
            <button className="primary" onClick={save} disabled={!dirty || !!busy}>
              Save to Maschine+
            </button>
          </div>
        </div>
        {rows.length === 0 ? (
          <p className="muted">No mappings yet. Pick a parameter below.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>CC</th>
                <th>Controls</th>
                <th title="Parameter value at CC 0 and at CC 127">Range</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const m = r.mapping
                const problem = liveProblem(m)
                return (
                  <tr key={m.id}>
                    <td>
                      <input
                        className="num"
                        type="number"
                        min={0}
                        max={127}
                        value={m.cc}
                        onChange={(e) => update(m.id, { cc: Math.max(0, Math.min(127, Number(e.target.value) || 0)) })}
                      />
                    </td>
                    <td>
                      <div>{r.label || `"${m.param}"`}</div>
                      <div className="muted small">
                        group {m.group}
                        {groupName(m.group) ? ` (${groupName(m.group)})` : ''} / {m.sound == null ? 'group chain' : `sound ${m.sound}`} / slot {m.slot}
                        {m.page != null ? ` / page ${m.page} knob ${m.knob}` : ''}
                      </div>
                      {problem && <div className="error small">{problem}</div>}
                    </td>
                    <td className="range">
                      <input className="num" type="number" step={0.05} min={0} max={1} value={m.min} onChange={(e) => update(m.id, { min: Math.max(0, Math.min(1, Number(e.target.value))) })} />
                      –
                      <input className="num" type="number" step={0.05} min={0} max={1} value={m.max} onChange={(e) => update(m.id, { max: Math.max(0, Math.min(1, Number(e.target.value))) })} />
                    </td>
                    <td className="actions">
                      <button
                        onClick={() => test(r)}
                        disabled={!canTest || !control || dirty || !!busy}
                        title={!canTest ? 'Connect the Maschine+ by USB to test' : dirty ? 'Save first' : 'Sweep this CC and put the knob back'}
                      >
                        Test
                      </button>
                      <button className="link" onClick={() => setRows(rows.filter((x) => x.mapping.id !== m.id))}>
                        Remove
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
        {fileInfo && <p className="muted small">File on the SD card: {fileInfo.exists ? fileInfo.path : `${fileInfo.path} (created when you save)`}</p>}
      </section>

      <section>
        <h3>Add a mapping</h3>
        <p className="muted small">Pick a parameter from the project. Only parameters the Maschine+ can automate are clickable.</p>
        <Picker client={mcpClient} onPick={setPicked} />
        {picked && (
          <div className="newmap row">
            <span>
              <b>{picked.label}</b>
            </span>
            <label>
              CC <input className="num" type="number" min={0} max={127} value={cc} onChange={(e) => setCc(e.target.value)} />
            </label>
            <button className="primary" onClick={addPicked}>
              Add
            </button>
            <button className="link" onClick={() => setPicked(null)}>
              Cancel
            </button>
          </div>
        )}
      </section>

      {(busy || msg) && <div className={`status ${msg?.kind ?? ''}`}>{busy || msg?.text}</div>}
    </div>
  )
}
