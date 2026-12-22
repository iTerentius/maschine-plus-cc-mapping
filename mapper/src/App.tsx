import { useEffect, useMemo, useState } from 'react'
import './App.css'
import { McpClient } from './mcp'
import { formatMapping, formatMappings, loadStored, newId, parseMappings, store, validate, type Mapping } from './mapping'
import { readCcLanes, type MidiCcData } from './midi'
import { Picker, type PickedTarget } from './Picker'
import { applyPlan, buildPlan, laneForMapping, type Plan, type PlanOptions } from './plan'

const DEFAULT_URL = 'http://maschine-plus.local:3019/mcp'
const USB_URL = 'http://192.168.99.1:3019/mcp'

type Project = { name: string; file: string | null; modified: boolean; tempo: number; group_count: number }
type Pattern = { index: number; name: string; length_ticks: number; focused: boolean }

export default function App() {
  const [url, setUrl] = useState(() => localStorage.getItem('mplus-url') ?? DEFAULT_URL)
  const [client, setClient] = useState<McpClient | null>(null)
  const [server, setServer] = useState('')
  const [project, setProject] = useState<Project | null>(null)
  const [connErr, setConnErr] = useState('')

  const [mappings, setMappings] = useState<Mapping[]>(loadStored)
  const [text, setText] = useState('')
  const [textOpen, setTextOpen] = useState(false)
  const [textErrors, setTextErrors] = useState<string[]>([])

  const [picked, setPicked] = useState<PickedTarget | null>(null)
  const [form, setForm] = useState({ channel: '', cc: '74', allSounds: false, min: '0', max: '1' })
  const [formErr, setFormErr] = useState('')

  const [midi, setMidi] = useState<{ name: string; data: MidiCcData } | null>(null)
  const [midiErr, setMidiErr] = useState('')
  const [patterns, setPatterns] = useState<Record<number, { list: Pattern[]; tpb: number }>>({})
  const [chosen, setChosen] = useState<Record<number, number>>({}) // group0 → pattern index0
  const [stepTicks, setStepTicks] = useState(240)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState<string[]>([])
  const [confirm, setConfirm] = useState(false)

  useEffect(() => store(mappings), [mappings])

  const connect = async () => {
    setConnErr('')
    localStorage.setItem('mplus-url', url)
    const c = new McpClient(url)
    try {
      const info = await c.connect()
      setClient(c)
      setServer(`${info.name} ${info.version}`)
      setProject(await c.call<Project>('get_project'))
      const ns = await c.call<{ step_ticks: number }>('get_note_settings')
      setStepTicks(ns.step_ticks)
    } catch (e) {
      setClient(null)
      setConnErr(`${(e as Error).message}. Is the MCP Server on, and the address right?`)
    }
  }

  // --- mappings --------------------------------------------------------------------------------
  const addPicked = () => {
    if (!picked) return
    const m: Mapping = {
      id: newId(),
      channel: form.channel ? Number(form.channel) : null,
      cc: Number(form.cc),
      zone: null,
      group: picked.group,
      sound: picked.sound == null ? null : form.allSounds ? '*' : picked.sound,
      slot: picked.slot,
      page: picked.page,
      knob: picked.knob,
      param: picked.param,
      min: Number(form.min),
      max: Number(form.max),
    }
    const err = validate(m)
    setFormErr(err ?? '')
    if (!err) setMappings([...mappings, m])
  }

  const openText = () => {
    setText(formatMappings(mappings))
    setTextErrors([])
    setTextOpen(true)
  }
  const saveText = () => {
    const { mappings: ms, errors } = parseMappings(text)
    setTextErrors(errors)
    if (errors.length === 0) {
      setMappings(ms)
      setTextOpen(false)
    }
  }
  const download = () => {
    const blob = new Blob([`# Maschine+ CC mappings\n${formatMappings(mappings)}\n`], { type: 'text/plain' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'mplus-cc-map.txt'
    a.click()
    URL.revokeObjectURL(a.href)
  }
  const openFile = async (f: File) => {
    const { mappings: ms, errors } = parseMappings(await f.text())
    setTextErrors(errors)
    if (errors.length === 0) setMappings(ms)
  }

  // --- render ----------------------------------------------------------------------------------
  const usedGroups = useMemo(() => [...new Set(mappings.map((m) => m.group - 1))].sort((a, b) => a - b), [mappings])

  const loadMidi = async (f: File) => {
    setMidiErr('')
    setPlan(null)
    try {
      setMidi({ name: f.name, data: readCcLanes(await f.arrayBuffer()) })
    } catch (e) {
      setMidiErr((e as Error).message)
    }
  }

  const loadPatterns = async () => {
    if (!client) return
    const next: typeof patterns = {}
    const pick: typeof chosen = { ...chosen }
    for (const g of usedGroups) {
      try {
        const r = await client.call<{ patterns: Pattern[]; ticks_per_beat: number; focused_pattern_index: number | null }>('list_patterns', { group_index: g })
        next[g] = { list: r.patterns, tpb: r.ticks_per_beat }
        if (pick[g] == null && r.patterns.length) pick[g] = r.focused_pattern_index ?? 0
      } catch (e) {
        setLog((l) => [...l, `Group ${g + 1}: ${(e as Error).message}`])
      }
    }
    setPatterns(next)
    setChosen(pick)
  }

  const planOptions = (): PlanOptions => {
    const tpb = Object.values(patterns)[0]?.tpb ?? 960
    const patternByGroup: PlanOptions['patternByGroup'] = {}
    for (const g of usedGroups) {
      const p = patterns[g]?.list.find((x) => x.index === chosen[g])
      if (p) patternByGroup[g] = { index0: p.index, lengthTicks: p.length_ticks }
    }
    return { stepTicks, ticksPerBeat: tpb, patternByGroup }
  }

  const preview = async () => {
    if (!client || !midi) return
    setBusy(true)
    setConfirm(false)
    try {
      setPlan(await buildPlan(client, midi.data, mappings, planOptions()))
    } catch (e) {
      setLog((l) => [...l, `Preview failed: ${(e as Error).message}`])
    } finally {
      setBusy(false)
    }
  }

  const apply = async () => {
    if (!client || !plan) return
    setBusy(true)
    try {
      await applyPlan(client, plan, planOptions(), (s) => setLog((l) => [...l, s]))
      setLog((l) => [...l, 'Done. Each parameter is one undo step on the device.'])
      setProject(await client.call<Project>('get_project'))
    } catch (e) {
      setLog((l) => [...l, `Stopped: ${(e as Error).message}`])
    } finally {
      setBusy(false)
      setConfirm(false)
    }
  }

  return (
    <main>
      <header>
        <h1>Maschine+ CC Mapper</h1>
        <p className="muted">Map MIDI CC lanes (from a Deluge song) onto Maschine parameters, then write them as modulation.</p>
      </header>

      <section>
        <h2>1. Device</h2>
        <div className="row">
          <input className="url" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button onClick={connect}>{client ? 'Reconnect' : 'Connect'}</button>
          <button className="link" onClick={() => setUrl(USB_URL)}>USB address</button>
          <button className="link" onClick={() => setUrl(DEFAULT_URL)}>Network address</button>
        </div>
        {connErr && <p className="error">{connErr}</p>}
        {client && project && (
          <p>
            {server} · project <b>{project.name}</b> · {project.tempo} BPM · {project.group_count} groups
            {project.modified && <span className="warn"> · unsaved changes</span>} · step grid {stepTicks} ticks
          </p>
        )}
      </section>

      <section>
        <h2>2. Mappings</h2>
        {mappings.length === 0 && <p className="muted">No mappings yet. Pick a parameter below, or edit as text.</p>}
        {mappings.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Mapping</th>
                <th>In MIDI file</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {mappings.map((m) => (
                <tr key={m.id}>
                  <td>
                    <code>{formatMapping(m)}</code>
                  </td>
                  <td>{midi ? (laneForMapping(midi.data, m).lane ? `${laneForMapping(midi.data, m).lane!.events.length} events` : <span className="muted">no lane</span>) : ''}</td>
                  <td>
                    <button className="link" onClick={() => setMappings(mappings.filter((x) => x.id !== m.id))}>
                      remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="row">
          <button onClick={openText}>Edit as text</button>
          <button onClick={download} disabled={!mappings.length}>
            Download
          </button>
          <label className="file">
            Open file… <input type="file" accept=".txt,text/plain" onChange={(e) => e.target.files?.[0] && openFile(e.target.files[0])} />
          </label>
        </div>
        {textOpen && (
          <div className="textedit">
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={8} spellCheck={false} />
            <p className="muted">
              One per line: <code>ch 1 cc 74 -&gt; group 2 / sound * / slot 1 / page 6 / knob 3 / "Cutoff" [0.2..0.8]</code>. Numbers start at 1. Leave out{' '}
              <code>ch</code> for any channel, <code>/ sound …</code> for the group's own chain, <code>/ page … / knob …</code> to find the parameter by name
              alone, the range for 0..1. <code>#</code> starts a comment.
            </p>
            <div className="row">
              <button onClick={saveText}>Use this</button>
              <button className="link" onClick={() => setTextOpen(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {textErrors.map((e, i) => (
          <p key={i} className="error">
            {e}
          </p>
        ))}

        {client ? (
          <>
            <h3>Pick a target on the device</h3>
            <Picker client={client} onPick={setPicked} />
            {picked && (
              <div className="newmap">
                <div>
                  Target: <b>{picked.label}</b>
                </div>
                <div className="row">
                  <label>
                    Channel <input value={form.channel} placeholder="any" size={4} onChange={(e) => setForm({ ...form, channel: e.target.value })} />
                  </label>
                  <label>
                    CC <input value={form.cc} size={4} onChange={(e) => setForm({ ...form, cc: e.target.value })} />
                  </label>
                  {picked.sound != null && (
                    <label>
                      <input type="checkbox" checked={form.allSounds} onChange={(e) => setForm({ ...form, allSounds: e.target.checked })} /> every sound in the group
                    </label>
                  )}
                  <label>
                    CC 0 → <input value={form.min} size={4} onChange={(e) => setForm({ ...form, min: e.target.value })} />
                  </label>
                  <label>
                    CC 127 → <input value={form.max} size={4} onChange={(e) => setForm({ ...form, max: e.target.value })} />
                  </label>
                  <button onClick={addPicked}>Add mapping</button>
                </div>
                {formErr && <p className="error">{formErr}</p>}
              </div>
            )}
          </>
        ) : (
          <p className="muted">Connect to pick targets from the open project.</p>
        )}
      </section>

      <section>
        <h2>3. Write CC automation to the device</h2>
        <div className="row">
          <label className="file">
            Load MIDI file… <input type="file" accept=".mid,.midi" onChange={(e) => e.target.files?.[0] && loadMidi(e.target.files[0])} />
          </label>
          {midi && (
            <span>
              {midi.name}: {midi.data.lanes.length} CC lanes ({midi.data.lanes.map((l) => `ch ${l.channel} cc ${l.cc}`).join(', ') || 'none'})
            </span>
          )}
        </div>
        {midiErr && <p className="error">{midiErr}</p>}
        <p className="muted">
          Use a track file from <code>deluge_to_midi.py</code> (<code>tracks/*.mid</code>). Modulation goes into one pattern per group; pick which.
        </p>
        {client && midi && (
          <>
            <button onClick={loadPatterns} disabled={!usedGroups.length}>
              Load patterns of mapped groups
            </button>
            {usedGroups.map((g) =>
              patterns[g] ? (
                <div key={g} className="row">
                  Group {g + 1} pattern:
                  <select value={chosen[g] ?? ''} onChange={(e) => setChosen({ ...chosen, [g]: Number(e.target.value) })}>
                    {patterns[g].list.map((p) => (
                      <option key={p.index} value={p.index}>
                        {p.index + 1}. {p.name} ({p.length_ticks / patterns[g].tpb / 4} bars)
                      </option>
                    ))}
                  </select>
                  {patterns[g].list.length === 0 && <span className="muted">no patterns; one will be created</span>}
                </div>
              ) : null,
            )}
            <div className="row">
              <button onClick={preview} disabled={busy || !mappings.length}>
                Preview
              </button>
            </div>
          </>
        )}
        {plan && (
          <div className="plan">
            {plan.notes.map((n, i) => (
              <p key={i} className="warn">
                {n}
              </p>
            ))}
            {plan.items.length === 0 ? (
              <p>Nothing to write: no mapping matched a CC lane and a parameter.</p>
            ) : (
              <>
                <table>
                  <thead>
                    <tr>
                      <th>Lane</th>
                      <th>Target</th>
                      <th>Knob now</th>
                      <th>Steps</th>
                      <th>Clamped</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.items.map((it, i) => (
                      <tr key={i}>
                        <td>
                          ch {it.lane.channel} cc {it.lane.cc}
                        </td>
                        <td>
                          group {it.group0 + 1} / {it.targetName} / slot {it.slot0 + 1} / page {it.page0 + 1} / knob {it.param0 + 1} / "{it.param}"
                        </td>
                        <td>{it.base.toFixed(3)}</td>
                        <td>{it.steps.length}</td>
                        <td>{it.clipped || ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="muted">
                  Writing focuses each group's chosen pattern and adds modulation to it. Each parameter is one undo step. Steps already there for the same
                  parameter are kept.
                </p>
                {project?.modified && <p className="warn">The project has unsaved changes. Save it on the device first if you want a way back beyond undo.</p>}
                <label>
                  <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> Write {plan.items.length} parameter
                  {plan.items.length === 1 ? '' : 's'} into the open project
                </label>{' '}
                <button onClick={apply} disabled={!confirm || busy}>
                  Write to Maschine
                </button>
              </>
            )}
          </div>
        )}
        {log.length > 0 && <pre className="log">{log.join('\n')}</pre>}
      </section>
    </main>
  )
}
