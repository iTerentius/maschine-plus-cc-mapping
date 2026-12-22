// Mappings for the project open on the Maschine+: the CC Control group, the list of CC → parameter
// mappings (saved to projects/<project>.txt on the SD card), and a test sweep per mapping.
// Mappings that share a CC are a macro: shown together under a name, with a Try slider.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, mcpClient } from './api'
import { macroKey, newId, type Mapping } from './mapping'
import { grouped, liveProblem, readMappingFile, targetArgs, writeMappingFile, type MacroNames, type Row } from './mappingFile'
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
  const [macros, setMacros] = useState<MacroNames>({})
  const [addTo, setAddTo] = useState<{ channel: number | null; cc: number } | null>(null) // "+ Target" on a CC
  const [tryValue, setTryValue] = useState<Record<string, number>>({})
  const [savedText, setSavedText] = useState('')
  const [fileInfo, setFileInfo] = useState<{ path: string; exists: boolean } | null>(null)
  const [picked, setPicked] = useState<PickedTarget | null>(null)
  const [cc, setCc] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn'; text: string } | null>(null)
  // Confirmations go away by themselves; warnings and errors stay until closed
  useEffect(() => {
    if (msg?.kind !== 'ok') return
    const t = setTimeout(() => setMsg(null), 4000)
    return () => clearTimeout(t)
  }, [msg])
  const [midiOut, setMidiOut] = useState<MIDIOutput | null>(null)
  const [rawMidi, setRawMidi] = useState<string | null>(null)
  const canTest = !!midiOut || !!rawMidi
  const projectName = useRef<string | null>(null)
  const [problems, setProblems] = useState<Record<string, string>>({}) // mapping id → what's wrong on the device
  const [others, setOthers] = useState<{ name: string; local: boolean; device: boolean }[] | null>(null)

  const text = useMemo(() => (project ? writeMappingFile(project.name, rows, other, macros) : ''), [project, rows, other, macros])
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

  /** Checks each mapping against the project as it is now: is that knob still that parameter? */
  const verify = async (rs: Row[]) => {
    const found: Record<string, string> = {}
    for (const r of rs) {
      const m = r.mapping
      if (m.page == null || m.knob == null || m.sound === '*') continue
      try {
        const res = await api.mcp<{ module?: string; pages: { parameters: { index: number; name: string }[] }[] }>('get_parameters', {
          ...targetArgs(m),
          page_index: m.page - 1,
        })
        const p = res.pages[0]?.parameters.find((x) => x.index === m.knob! - 1)
        if (!p) found[m.id] = `nothing at page ${m.page} knob ${m.knob} of ${res.module ?? 'that slot'} now`
        else if (p.name.toLowerCase() !== m.param.toLowerCase()) found[m.id] = `that knob is "${p.name}" now, not "${m.param}"`
      } catch (e) {
        found[m.id] = (e as Error).message.replace(/^get_parameters: /, '')
      }
    }
    setProblems(found)
  }

  /** Puts a mapping file's contents on screen (replacing what's there) and checks it. */
  const show = (name: string, fileText: string) => {
    const parsed = readMappingFile(fileText)
    setRows(parsed.rows)
    setOther(parsed.other)
    setMacros(parsed.macros)
    setAddTo(null)
    setCc(String(nextCc(parsed.rows)))
    setPicked(null)
    if (parsed.errors.length) setMsg({ kind: 'warn', text: `Some lines in ${name} couldn't be read: ${parsed.errors.join('; ')}` })
    verify(parsed.rows)
    return parsed.rows.length
  }

  const load = () =>
    run('Loading the project…', async () => {
      const p = await api.mcp<Project>('get_project')
      const c = await findControl()
      const f = await api.readMappings(p.name)
      const onDevice = readMappingFile(f.text)
      const deviceText = writeMappingFile(p.name, f.exists ? onDevice.rows : [], f.exists ? onDevice.other : [], f.exists ? onDevice.macros : {})
      const local = await api.localRead(p.name)
      // everything at once, so the local copy is never written for a half-loaded project
      setProject(p)
      projectName.current = p.name
      setControl(c)
      setFileInfo({ path: f.path, exists: f.exists })
      setSavedText(deviceText)
      setOthers(null)
      if (local && local !== deviceText) {
        show('the copy on this computer', local)
        setMsg({ kind: 'warn', text: "Restored edits from this computer that aren't on the Maschine+ yet. Save to send them, or Pull from Maschine+ to drop them." })
      } else show('the file on the Maschine+', deviceText)
    })

  // Keep this computer's copy up to date as you edit
  useEffect(() => {
    if (!project) return
    const t = setTimeout(() => api.localWrite(project.name, text).catch(() => {}), 400)
    return () => clearTimeout(t)
  }, [project, text])

  const pull = () => {
    if (dirty && !window.confirm("Replace your edits with what's on the Maschine+?")) return
    run('Pulling from the Maschine+…', async () => {
      if (!project) return
      const f = await api.readMappings(project.name)
      const onDevice = readMappingFile(f.text)
      const deviceText = writeMappingFile(project.name, f.exists ? onDevice.rows : [], f.exists ? onDevice.other : [], f.exists ? onDevice.macros : {})
      setSavedText(deviceText)
      setFileInfo({ path: f.path, exists: f.exists })
      const n = show('the file on the Maschine+', deviceText)
      setMsg({ kind: 'ok', text: f.exists ? `Pulled ${n} mapping${n === 1 ? '' : 's'} from the Maschine+.` : 'The Maschine+ has no mappings for this project yet.' })
    })
  }

  const exportFile = () =>
    run('Exporting…', async () => {
      if (!project) return
      const path = await api.exportFile(project.name, text)
      if (path) setMsg({ kind: 'ok', text: `Exported to ${path}` })
    })

  const importFile = () =>
    run('Importing…', async () => {
      const f = await api.importFile()
      if (!f) return
      if (rows.length && !window.confirm(`Replace the ${rows.length} mapping(s) here with ${f.name}?`)) return
      const n = show(f.name, f.text)
      setMsg({ kind: 'ok', text: `Imported ${n} mapping${n === 1 ? '' : 's'} from ${f.name}. Check them, then Save to Maschine+.` })
    })

  const copyFrom = (name: string) =>
    run(`Copying from "${name}"…`, async () => {
      if (rows.length && !window.confirm(`Replace the ${rows.length} mapping(s) here with those of "${name}"?`)) return
      const n = show(`"${name}"`, await api.readProject(name))
      setMsg({ kind: 'ok', text: `Copied ${n} mapping${n === 1 ? '' : 's'} from "${name}". Check them, then Save to Maschine+.` })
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
    const channel = addTo && addTo.cc === n ? addTo.channel : null
    const targets = rows.filter((r) => macroKey(r.mapping) === macroKey({ channel, cc: n })).length
    const mapping: Mapping = {
      id: newId(),
      channel,
      cc: n,
      zone: null,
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
    setAddTo(null)
    setCc(String(nextCc(next)))
    setMsg(
      targets
        ? { kind: 'ok', text: `CC ${n} is now a macro with ${targets + 1} targets. Give each its range, and a zone if it should move over only part of the knob.` }
        : null,
    )
  }

  const update = (id: string, change: Partial<Mapping>) =>
    setRows(rows.map((r) => (r.mapping.id === id ? { ...r, mapping: { ...r.mapping, ...change } } : r)))

  /** Changes every mapping of a macro (its CC), keeping its name with it. */
  const updateGroup = (key: string, change: Partial<Mapping>) => {
    const head = rows.find((r) => macroKey(r.mapping) === key)
    if (!head) return
    const newKey = macroKey({ ...head.mapping, ...change })
    if (newKey !== key && macros[key] != null) {
      const { [key]: name, ...rest } = macros
      setMacros({ ...rest, [newKey]: name })
    }
    setRows(rows.map((r) => (macroKey(r.mapping) === key ? { ...r, mapping: { ...r.mapping, ...change } } : r)))
  }

  const setZone = (m: Mapping, lo: number, hi: number) => {
    lo = Math.max(0, Math.min(126, Math.round(lo) || 0))
    hi = Math.max(lo + 1, Math.min(127, Math.round(hi) || 0))
    update(m.id, { zone: lo === 0 && hi === 127 ? null : [lo, hi] })
  }

  const startAddTo = (m: Mapping) => {
    setAddTo({ channel: m.channel, cc: m.cc })
    setCc(String(m.cc))
    document.querySelector('.addmapping')?.scrollIntoView({ behavior: 'smooth' })
  }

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

  // Never let a test hang the screen: give up after 20 s
  const withTimeout = <T,>(p: Promise<T>, ms: number, what: string) =>
    Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} took too long and was stopped.`)), ms))])

  const test = (group: Row[]) =>
    run(`Testing CC ${group[0].mapping.cc}…`, () => withTimeout(testSweep(group), 20000, 'The test'))

  /** The channel the CC Control sound listens on, 0-based for a MIDI status byte. */
  const controlChannel = () => (!control || control.channel === 0 ? 0 : control.channel - 1)

  // Try: send the slider's value as the knob would; the parameters move for real
  const tryCc = (key: string, cc: number, value: number) => {
    setTryValue((t) => ({ ...t, [key]: value }))
    if (rawMidi) api.sendCc(controlChannel(), cc, value).catch((e) => setMsg({ kind: 'error', text: (e as Error).message }))
    else midiOut?.send([0xb0 | controlChannel(), cc, value])
  }

  const testSweep = async (group: Row[]) => {
    {
      if (!canTest || !control) return
      const m = group[0].mapping
      // where each target is now, to put it back afterwards
      const restore: { where: object; index: number; value: number; display: string; param: string }[] = []
      for (const r of group) {
        const t = r.mapping
        const where = { ...targetArgs(t), page_index: (t.page ?? 1) - 1 }
        const before = await api.mcp<{ pages: { parameters: { index: number; value: number; display: string }[] }[] }>('get_parameters', where)
        const p = before.pages[0]?.parameters.find((x) => x.index === (t.knob ?? 1) - 1)
        if (p) restore.push({ where, index: p.index, value: p.value, display: p.display, param: t.param })
      }
      const channel = controlChannel()
      if (midiOut) {
        const values = [...Array.from({ length: 64 }, (_, i) => i * 2), ...Array.from({ length: 64 }, (_, i) => 127 - i * 2)]
        const t0 = performance.now()
        values.forEach((v, i) => midiOut.send([0xb0 | channel, m.cc, v], t0 + i * 25))
        await new Promise((r) => setTimeout(r, values.length * 25 + 500))
      } else {
        await api.rawSweep(channel, m.cc)
        await new Promise((r) => setTimeout(r, 500))
      }
      for (const r of restore) await api.mcp('set_parameter', { ...r.where, parameter_index: r.index, value: r.value })
      setMsg({
        kind: 'ok',
        text: `Swept CC ${m.cc} up and down and put ${restore.map((r) => `"${r.param}" back to ${r.display}`).join(', ') || 'it back'}. Check the Log tab if nothing moved.`,
      })
    }
  }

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
          The Maschine+ now has "{otherProject}" open. {dirty ? "Your edits here are kept on this computer; " : ''}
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
            {dirty && <span className="warn">Not on the Maschine+ yet</span>}
            <button onClick={pull} disabled={!!busy} title="Replace what's here with the mappings saved on the Maschine+">
              Pull from Maschine+
            </button>
            <button className="primary" onClick={save} disabled={!dirty || !!busy}>
              Save to Maschine+
            </button>
          </div>
        </div>
        {rows.length === 0 ? (
          <p className="muted">No mappings yet. Pick a parameter below.</p>
        ) : (
          <table className="maptable">
            <thead>
              <tr>
                <th>CC</th>
                <th>Controls</th>
                <th title="Parameter value at the bottom and at the top of the knob (or of its zone)">Range</th>
                <th title="The part of the knob's travel (CC values) this parameter moves over. Below it the parameter stays at the range's first value, above it at the second.">Zone</th>
                <th />
              </tr>
            </thead>
            {grouped(rows).map((group) => {
              const head = group[0].mapping
              const key = macroKey(head)
              const isMacro = group.length > 1
              const ccInput = (
                <input
                  className="num"
                  type="number"
                  min={0}
                  max={127}
                  value={head.cc}
                  onChange={(e) => updateGroup(key, { cc: Math.max(0, Math.min(127, Number(e.target.value) || 0)) })}
                />
              )
              const testButton = (
                <button
                  onClick={() => test(group)}
                  disabled={!canTest || !control || dirty || !!busy}
                  title={!canTest ? 'Connect the Maschine+ by USB to test' : dirty ? 'Save first' : 'Sweep this CC and put the parameters back'}
                >
                  Test
                </button>
              )
              const addButton = (
                <button className="link" onClick={() => startAddTo(head)} title="Add another parameter to this CC (a macro)">
                  + Target
                </button>
              )
              return (
                <tbody key={key} className={isMacro ? 'macro' : ''}>
                  {isMacro && (
                    <tr className="macrohead">
                      <td>{ccInput}</td>
                      <td colSpan={3}>
                        <div className="row">
                          <input
                            className="macroname"
                            placeholder={`Macro on CC ${head.cc}`}
                            value={macros[key] ?? ''}
                            onChange={(e) => setMacros({ ...macros, [key]: e.target.value })}
                          />
                          <span className="muted small">{group.length} targets</span>
                          <label
                            className="try"
                            title={!canTest ? 'Connect the Maschine+ by USB to try' : dirty ? 'Save first: the bridge uses what is on the Maschine+' : 'Sends this CC like the knob would. The parameters really move.'}
                          >
                            Try
                            <input
                              type="range"
                              min={0}
                              max={127}
                              value={tryValue[key] ?? 0}
                              disabled={!canTest || !control || dirty}
                              onChange={(e) => tryCc(key, head.cc, Number(e.target.value))}
                            />
                            <span className="num small">{tryValue[key] ?? '–'}</span>
                          </label>
                        </div>
                      </td>
                      <td className="actions">
                        {testButton}
                        {addButton}
                      </td>
                    </tr>
                  )}
                  {group.map((r) => {
                    const m = r.mapping
                    const problem = liveProblem(m)
                    const [lo, hi] = m.zone ?? [0, 127]
                    return (
                      <tr key={m.id} className={isMacro ? 'target' : ''}>
                        <td>{isMacro ? '' : ccInput}</td>
                        <td>
                          <div>{r.label || `"${m.param}"`}</div>
                          <div className="muted small">
                            group {m.group}
                            {groupName(m.group) ? ` (${groupName(m.group)})` : ''} / {m.sound == null ? 'group chain' : `sound ${m.sound}`} / slot {m.slot}
                            {m.page != null ? ` / page ${m.page} knob ${m.knob}` : ''}
                          </div>
                          {(problem || problems[m.id]) && <div className="error small">{problem || problems[m.id]}</div>}
                        </td>
                        <td className="range">
                          <input className="num" type="number" step={0.05} min={0} max={1} value={m.min} onChange={(e) => update(m.id, { min: Math.max(0, Math.min(1, Number(e.target.value))) })} />
                          –
                          <input className="num" type="number" step={0.05} min={0} max={1} value={m.max} onChange={(e) => update(m.id, { max: Math.max(0, Math.min(1, Number(e.target.value))) })} />
                          <button className="link invert" onClick={() => update(m.id, { min: m.max, max: m.min })} title="Reverse: the parameter goes down as the knob goes up">
                            ⇅
                          </button>
                        </td>
                        <td className={`range ${m.zone ? '' : 'fullzone'}`}>
                          <input className="num" type="number" min={0} max={126} value={lo} onChange={(e) => setZone(m, Number(e.target.value), hi)} />
                          –
                          <input className="num" type="number" min={1} max={127} value={hi} onChange={(e) => setZone(m, lo, Number(e.target.value))} />
                        </td>
                        <td className="actions">
                          {!isMacro && testButton}
                          {!isMacro && addButton}
                          <button className="link" onClick={() => setRows(rows.filter((x) => x.mapping.id !== m.id))}>
                            Remove
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              )
            })}
          </table>
        )}
        <div className="row">
          <button onClick={exportFile} disabled={!!busy || rows.length === 0}>
            Export…
          </button>
          <button onClick={importFile} disabled={!!busy}>
            Import…
          </button>
          <select
            value=""
            disabled={!!busy}
            onFocus={() => others === null && api.listProjects().then(setOthers).catch(() => setOthers([]))}
            onMouseDown={() => others === null && api.listProjects().then(setOthers).catch(() => setOthers([]))}
            onChange={(e) => e.target.value && copyFrom(e.target.value)}
          >
            <option value="">Copy from another project…</option>
            {(others ?? [])
              .filter((o) => o.name !== project.name)
              .map((o) => (
                <option key={o.name} value={o.name}>
                  {o.name} {o.local && o.device ? '' : o.local ? '(this computer)' : '(Maschine+)'}
                </option>
              ))}
            {others === null && <option disabled>loading…</option>}
          </select>
        </div>
        {fileInfo && (
          <p className="muted small">
            On the Maschine+: {fileInfo.exists ? fileInfo.path : `${fileInfo.path} (created when you save)`}. A copy is kept on this computer as you edit.
          </p>
        )}
      </section>

      <section className="addmapping">
        <h3>{addTo ? `Add a target to CC ${addTo.cc}` : 'Add a mapping'}</h3>
        <p className="muted small">
          Pick a parameter from the project. Only parameters the Maschine+ can automate are clickable.
          {addTo ? ' It joins the macro on that CC.' : ' Give it a CC that is already used to make a macro: one knob, several parameters.'}
          {addTo && (
            <>
              {' '}
              <button className="link" onClick={() => setAddTo(null)}>
                Cancel
              </button>
            </>
          )}
        </p>
        <Picker
          client={mcpClient}
          onPick={setPicked}
          hiddenGroups={async () => {
            const c = await findControl()
            setControl(c)
            return c ? [c.group0] : []
          }}
        />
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

      {(busy || msg) && (
        <div className={`status ${busy ? '' : (msg?.kind ?? '')}`} role="status">
          <span>{busy || msg?.text}</span>
          {!busy && msg && (
            <button className="link close" onClick={() => setMsg(null)} aria-label="Close">
              ✕
            </button>
          )}
        </div>
      )}
    </div>
  )
}
