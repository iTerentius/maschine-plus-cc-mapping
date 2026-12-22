// Grab: play something on the Deluge, Norns, SuperCollider or Strudel, then turn the last N bars
// into Maschine patterns of exactly that length, ready to play from scenes or arrange.
import { useCallback, useEffect, useState } from 'react'
import type { GrabReport, GrabRequest, Placement, PlanLine, TimingChoice } from '../electron/grab'
import type { Route } from '../electron/grabcore'
import type { GrabState } from '../electron/preload'
import { api } from './api'

type Group = { index: number; name: string }
type Sound = { index: number; name: string; modules?: { name: string }[] }
type Transport = { playing: boolean; tempo: number }
type Opts = { bars: number; beatsPerBar: number; quantize: number; timing: TimingChoice; placement: Placement; startNotes: Record<number, number>; modulation: boolean }

const DEFAULT_OPTS: Opts = { bars: 4, beatsPerBar: 4, quantize: 0, timing: 'auto', placement: 'new-scene', startNotes: {}, modulation: true }
const load = <T,>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key)
    return v ? { ...fallback, ...JSON.parse(v) } : fallback
  } catch {
    return fallback
  }
}
const loadRoutes = (): Route[] => {
  try {
    const rs: Route[] = JSON.parse(localStorage.getItem('grab.routes') ?? '[]')
    // routes saved before Automatic existed become Automatic once
    if (localStorage.getItem('grab.routesVersion') !== '2') {
      localStorage.setItem('grab.routesVersion', '2')
      return rs.map((r) => ({ ...r, target: { kind: 'auto' } }))
    }
    return rs
  } catch {
    return []
  }
}

export function Grab({ visible }: { visible: boolean }) {
  const [st, setSt] = useState<GrabState | null>(null)
  const [stErr, setStErr] = useState('')
  const [transport, setTransport] = useState<Transport | null>(null)
  const [groups, setGroups] = useState<Group[]>([])
  const [sounds, setSounds] = useState<Record<number, Sound[]>>({})
  const [routes, setRoutes] = useState<Route[]>(loadRoutes)
  const [opts, setOpts] = useState<Opts>(() => load('grab.opts', DEFAULT_OPTS))
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn'; text: string } | null>(null)
  const [report, setReport] = useState<GrabReport | null>(null)
  const [plan, setPlan] = useState<PlanLine[] | null>(null)
  const [planTick, setPlanTick] = useState(0)

  useEffect(() => localStorage.setItem('grab.routes', JSON.stringify(routes)), [routes])
  useEffect(() => localStorage.setItem('grab.opts', JSON.stringify(opts)), [opts])
  useEffect(() => api.onGrabProgress((s) => setBusy(s)), [])

  // Inputs and clock: often while visible
  useEffect(() => {
    if (!visible) return
    let alive = true
    const tick = () =>
      api
        .grabState()
        .then((s) => alive && (setSt(s), setStErr('')))
        .catch((e) => alive && setStErr((e as Error).message))
    tick()
    const t = setInterval(tick, 250)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [visible])

  // Maschine transport: once a second while visible, and not during a grab
  useEffect(() => {
    if (!visible || busy) return
    let alive = true
    const tick = () =>
      api
        .mcp<Transport>('get_transport')
        .then((t) => alive && setTransport(t))
        .catch(() => alive && setTransport(null))
    tick()
    const t = setInterval(tick, 1000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [visible, busy])

  const loadGroups = useCallback(async () => {
    const gs = await api.mcp<{ groups: Group[] }>('list_groups')
    setGroups(gs.groups)
    const all: Record<number, Sound[]> = {}
    for (const g of gs.groups) all[g.index] = (await api.mcp<{ sounds: Sound[] }>('list_sounds', { group_index: g.index })).sounds
    setSounds(all)
  }, [])
  useEffect(() => {
    if (visible) loadGroups().catch((e) => setMsg({ kind: 'error', text: (e as Error).message }))
  }, [visible, loadGroups])

  // What the Maschine+ does with each channel (from its MIDI routing), shown under the routes
  useEffect(() => {
    if (!visible || busy) return
    let alive = true
    api
      .grabPlan(routes, opts.startNotes)
      .then((p) => alive && setPlan(p))
      .catch(() => alive && setPlan(null))
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, routes, opts.startNotes, planTick])

  const setPort = (key: string, s: { listen: boolean; thru: boolean }) =>
    api
      .grabPort(key, s)
      .then(setSt)
      .catch((e) => setMsg({ kind: 'error', text: (e as Error).message }))

  const addRoute = (channel?: number) =>
    setRoutes((rs) => {
      const used = new Set(rs.map((r) => r.channel))
      const ch = channel ?? Array.from({ length: 16 }, (_, i) => i + 1).find((c) => !used.has(c)) ?? 1
      if (used.has(ch)) return rs
      return [...rs, { channel: ch, group: groups[0]?.index ?? 0, target: { kind: 'auto' as const } }].sort((a, b) => a.channel - b.channel)
    })
  const updRoute = (i: number, r: Route) => setRoutes(routes.map((x, k) => (k === i ? r : x)))

  const grab = async (dryRun: boolean) => {
    setMsg(null)
    setBusy(dryRun ? 'Checking…' : 'Grabbing…')
    try {
      const req: GrabRequest = { ...opts, routes, dryRun }
      const r = await api.grab(req)
      setReport(r)
      const notes = (r.preview ?? []).reduce((n, p) => n + p.notes.length, 0) + r.parts.reduce((n, p) => n + p.notes, 0)
      const modSteps = r.modulation.reduce((n, m) => n + m.steps, 0)
      if (dryRun)
        setMsg({
          kind: notes || modSteps ? 'ok' : 'warn',
          text: `${notes} notes${modSteps ? ` and ${r.modulation.length} modulated knob(s)` : ''} in those ${r.bars} bars (${r.timing}). Nothing written.`,
        })
      else {
        const unmatched = r.parts.flatMap((p) => p.unmatched)
        setMsg({
          kind: unmatched.length ? 'warn' : 'ok',
          text:
            `Grabbed ${r.bars} bar${r.bars === 1 ? '' : 's'} into ${r.parts.filter((p) => p.pattern !== null).length} pattern(s)` +
            (r.scene !== null ? `, scene ${r.scene + 1}` : '') +
            '.' +
            (unmatched.length ? ` Some notes have no pad: ${unmatched.join(', ')}.` : ''),
        })
        loadGroups().catch(() => {})
      }
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message })
    } finally {
      setBusy('')
    }
  }

  const listening = st?.ports.some((p) => p.listen) ?? false
  const timingNow = (() => {
    const c = st?.clock
    if (c?.aligned && c.running && c.pos !== null) {
      const bar = Math.floor(c.pos / (24 * opts.beatsPerBar)) + 1
      const beat = Math.floor((c.pos % (24 * opts.beatsPerBar)) / 24) + 1
      return `MIDI clock from ${c.port}: ${c.bpm?.toFixed(1)} BPM, bar ${bar}.${beat}`
    }
    if (transport?.playing) return `Maschine+ playing at ${transport.tempo} BPM: bars as Maschine counts them`
    if (c?.bpm) return `Clock from ${c.port} at ${c.bpm.toFixed(1)} BPM but no Start seen: bar 1 is your first note`
    return `No clock, Maschine+ stopped: ${transport ? `${transport.tempo} BPM, ` : ''}bar 1 is your first note`
  })()

  return (
    <div className="grab">
      <section>
        <h3>Inputs</h3>
        <p className="muted small">
          Listen to the ports your instruments come in on. "Pass to Maschine+" forwards everything from that port to the Maschine+ over USB,
          for when the device is plugged into this computer instead. Programs (Strudel, SuperCollider) should send to the MIDI port{' '}
          <b>CC Bridge</b> instead of to the Maschine+: the app hears it and passes it on.
        </p>
        {stErr && <p className="error">{stErr}</p>}
        {st && (
          <>
            <PortTable ports={st.ports.filter((p) => p.listen || p.maschine)} setPort={setPort} />
            {st.ports.some((p) => !p.listen && !p.maschine) && (
              <details>
                <summary className="muted small">Other ports ({st.ports.filter((p) => !p.listen && !p.maschine).length})</summary>
                <PortTable ports={st.ports.filter((p) => !p.listen && !p.maschine)} setPort={setPort} />
              </details>
            )}
          </>
        )}
        <div className="row small">
          <span className="muted">Channels heard:</span>
          {(st?.channels ?? Array(16).fill('')).map((c, i) => (
            <button
              key={i}
              className={`chan ${c}`}
              title={routes.some((r) => r.channel === i + 1) ? `Channel ${i + 1} has a route` : `Add a route for channel ${i + 1}`}
              onClick={() => addRoute(i + 1)}
            >
              {i + 1}
            </button>
          ))}
        </div>
      </section>

      <section>
        <h3>Where each channel goes</h3>
        <p className="muted small">
          Automatic does what the Maschine+ does with that channel live: a sound with its own MIDI input on it plays the notes at their pitch;
          a group on its default input plays them as pads (pad 1 on the group's Start Note), or at their pitch on the focused sound in keyboard
          mode. Change the routing on the Maschine+ and the plan below follows.
        </p>
        <table className="routes">
          <tbody>
            {routes.map((r, i) => (
              <tr key={r.channel}>
                <td>
                  Ch{' '}
                  <select value={r.channel} onChange={(e) => updRoute(i, { ...r, channel: Number(e.target.value) })}>
                    {Array.from({ length: 16 }, (_, c) => c + 1).map((c) => (
                      <option key={c} value={c} disabled={c !== r.channel && routes.some((x) => x.channel === c)}>
                        {c}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select
                    value={r.target.kind === 'auto' ? 'auto' : 'manual'}
                    onChange={(e) => updRoute(i, { ...r, target: e.target.value === 'auto' ? { kind: 'auto' } : { kind: 'kit' } })}
                  >
                    <option value="auto">Automatic</option>
                    <option value="manual">Choose…</option>
                  </select>
                </td>
                {r.target.kind !== 'auto' ? (
                  <>
                    <td>
                      <select value={r.group} onChange={(e) => updRoute(i, { ...r, group: Number(e.target.value) })}>
                        {groups.map((g) => (
                          <option key={g.index} value={g.index}>
                            {g.index + 1}. {g.name}
                          </option>
                        ))}
                        {!groups.some((g) => g.index === r.group) && <option value={r.group}>group {r.group + 1} (not in this project)</option>}
                      </select>
                    </td>
                    <td>
                      <select
                        value={r.target.kind === 'kit' ? 'kit' : String(r.target.sound)}
                        onChange={(e) => updRoute(i, { ...r, target: e.target.value === 'kit' ? { kind: 'kit' } : { kind: 'sound', sound: Number(e.target.value) } })}
                      >
                        <option value="kit">Pads (from the Start Note)</option>
                        {(sounds[r.group] ?? Array.from({ length: 16 }, (_, k) => ({ index: k, name: '' }))).map((s) => (
                          <option key={s.index} value={s.index}>
                            Sound {s.index + 1}
                            {s.name ? `: ${s.name}` : ''} (notes at their pitch)
                          </option>
                        ))}
                      </select>
                    </td>
                  </>
                ) : (
                  <td colSpan={2} />
                )}
                <td>
                  <button onClick={() => setRoutes(routes.filter((_, k) => k !== i))}>Remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {plan && plan.length > 0 && (
          <ul className="plan small">
            {plan.map((p, k) => (
              <li key={k} className={p.route ? '' : 'warn'}>
                Ch {p.channel} → {p.group !== null ? `${p.group + 1}. ${p.groupName || groups.find((g) => g.index === p.group)?.name || ''}: ` : ''}
                {p.how}
                {p.route?.target.kind === 'kit' && p.group !== null && (
                  <label className="startnote">
                    {' '}
                    Start Note{' '}
                    <input
                      className="num"
                      type="number"
                      min={0}
                      max={112}
                      value={opts.startNotes[p.group] ?? 36}
                      onChange={(e) => setOpts({ ...opts, startNotes: { ...opts.startNotes, [p.group!]: Number(e.target.value) } })}
                    />{' '}
                    <span className="muted">set it to the group's Start Note on the Maschine+ (36 = C1 there)</span>
                  </label>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="row">
          <button onClick={() => addRoute()} disabled={routes.length >= 16}>
            Add channel
          </button>
          <button
            onClick={() => {
              loadGroups().catch((e) => setMsg({ kind: 'error', text: (e as Error).message }))
              setPlanTick((t) => t + 1)
            }}
          >
            Reload project
          </button>
        </div>
      </section>

      <section>
        <h3>Grab</h3>
        <div className="row">
          <label>
            Last{' '}
            <select value={opts.bars} onChange={(e) => setOpts({ ...opts, bars: Number(e.target.value) })}>
              {[1, 2, 4, 8, 16, 32].map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>{' '}
            bars of{' '}
            <select value={opts.beatsPerBar} onChange={(e) => setOpts({ ...opts, beatsPerBar: Number(e.target.value) })}>
              {[2, 3, 4, 5, 6, 7].map((b) => (
                <option key={b} value={b}>
                  {b}/4
                </option>
              ))}
            </select>
          </label>
          <label>
            Quantise{' '}
            <select value={opts.quantize} onChange={(e) => setOpts({ ...opts, quantize: Number(e.target.value) })}>
              <option value={0}>off</option>
              <option value={120}>1/32</option>
              <option value={240}>1/16</option>
              <option value={480}>1/8</option>
            </select>
          </label>
          <label>
            Timing{' '}
            <select value={opts.timing} onChange={(e) => setOpts({ ...opts, timing: e.target.value as TimingChoice })}>
              <option value="auto">automatic</option>
              <option value="clock">MIDI clock</option>
              <option value="maschine">Maschine+ playhead</option>
              <option value="free">free (bar 1 = first note)</option>
            </select>
          </label>
          <label>
            Put it in{' '}
            <select value={opts.placement} onChange={(e) => setOpts({ ...opts, placement: e.target.value as Placement })}>
              <option value="new-scene">a new scene</option>
              <option value="current-scene">the current scene</option>
              <option value="pattern-only">no scene (pattern only)</option>
            </select>
          </label>
          <label title="CC moves on CCs mapped in the Mappings tab become Maschine modulation (one value per step) of the mapped parameter, in that group's new pattern">
            <input type="checkbox" checked={opts.modulation} onChange={(e) => setOpts({ ...opts, modulation: e.target.checked })} /> knob moves (mapped CCs)
            as modulation
          </label>
        </div>
        <p className="muted small">{timingNow}</p>
        <div className="row">
          <button className="primary big" onClick={() => grab(false)} disabled={!!busy || !routes.length || !listening}>
            Grab {opts.bars} bar{opts.bars === 1 ? '' : 's'}
          </button>
          <button onClick={() => grab(true)} disabled={!!busy || !routes.length || !listening}>
            Check first
          </button>
          {busy && <span className="muted">{busy}</span>}
          {!listening && <span className="muted small">Tick "listen" on an input first.</span>}
          {listening && !routes.length && <span className="muted small">Add a channel route first.</span>}
        </div>
        <p className="muted small">
          With clock or the Maschine+ playhead, Grab takes the last complete bars; pressed after the first beat of a bar, it waits for that bar
          to end. "A new scene" switches the Maschine+ to the Idea Space. Each Grab makes new patterns and never changes existing ones.
        </p>
        {report && (
          <ul className="report small">
            {(report.preview ?? []).map((p) => (
              <li key={p.route.channel}>
                Ch {p.route.channel}: {p.notes.length} notes, {p.events.length} controller moves
              </li>
            ))}
            {report.modulation.map((m) => (
              <li key={`m${m.cc}-${m.group}-${m.param}`}>
                CC {m.cc} → {m.param} (group {m.group + 1}): {m.steps} modulation steps{report.dryRun ? ' would be written' : ''}
              </li>
            ))}
            {report.modulationNotes.map((n) => (
              <li key={n} className="warn">
                {n}
              </li>
            ))}
            {report.parts.map((p) => (
              <li key={p.channel}>
                Ch {p.channel} → group {p.group + 1}
                {p.pattern !== null ? `, pattern ${p.pattern + 1}: ${p.notes} notes${p.events ? `, ${p.events} controller moves` : ''}` : `: ${p.skipped}`}
                {p.unmatched.length > 0 && <span className="warn"> (no pad for notes {p.unmatched.join(', ')})</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {msg && (
        <div className={`status ${msg.kind}`}>
          {msg.text}
          <button className="close" onClick={() => setMsg(null)}>
            ✕
          </button>
        </div>
      )}
    </div>
  )
}

type Port = GrabState['ports'][number]

/** "Midi Through:Midi Through Port-0" (ALSA client:port) → "Midi Through Port-0" */
const portLabel = (key: string) => {
  const i = key.indexOf(':')
  return i > 0 && key.slice(i + 1).startsWith(key.slice(0, i)) ? key.slice(i + 1) : key.replace(':', ': ')
}

function PortTable({ ports, setPort }: { ports: Port[]; setPort: (key: string, s: { listen: boolean; thru: boolean }) => void }) {
  return (
    <table className="ports">
      <tbody>
        {ports.map((p) => (
          <tr key={p.key}>
            <td>
              <span className={`dot ${p.activeMsAgo !== null && p.activeMsAgo < 400 ? 'on' : ''}`} /> {portLabel(p.key)}
              {p.clock && <span className="tag">clock</span>}
            </td>
            <td>
              <label>
                <input type="checkbox" checked={p.listen} onChange={(e) => setPort(p.key, { listen: e.target.checked, thru: e.target.checked && p.thru })} /> listen
              </label>
            </td>
            <td>
              {p.maschine ? (
                <span className="muted small">what the Maschine+ sends out (its clock), not what is sent to it</span>
              ) : (
                <label>
                  <input type="checkbox" checked={p.thru} onChange={(e) => setPort(p.key, { listen: p.listen || e.target.checked, thru: e.target.checked })} /> pass to
                  Maschine+
                </label>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
