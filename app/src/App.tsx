import { useCallback, useEffect, useRef, useState } from 'react'
import './App.css'
import { api, type Status } from './api'
import { Mappings } from './Mappings'
import { Grab } from './Grab'
import { Setup, bridgeState } from './Setup'

type Tab = 'setup' | 'mappings' | 'grab' | 'log'

export default function App() {
  const [host, setHost] = useState(() => localStorage.getItem('ccbridge-host') ?? '')
  const [found, setFound] = useState<{ host: string; name: string }[] | null>(null)
  const [connected, setConnected] = useState<{ host: string; server: string } | null>(null)
  const [connErr, setConnErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status | null>(null)
  const [tab, setTab] = useState<Tab>('setup')
  const [version, setVersion] = useState('')

  useEffect(() => {
    api.appInfo().then((i) => setVersion(i.version))
  }, [])

  const refresh = useCallback(async () => {
    setStatus(await api.status())
  }, [])

  const connect = async (h: string) => {
    setBusy(true)
    setConnErr('')
    try {
      const c = await api.connect(h)
      localStorage.setItem('ccbridge-host', c.host)
      setHost(c.host)
      setConnected(c)
      const s = await api.status()
      setStatus(s)
      setTab(s.ssh && bridgeState(s) !== 'missing' && bridgeState(s) !== 'unknown' ? 'mappings' : 'setup')
    } catch (e) {
      setConnErr(`${(e as Error).message}. Is the Maschine+ on, with MCP Server switched on, and on this network or USB cable?`)
    } finally {
      setBusy(false)
    }
  }

  const find = async () => {
    setBusy(true)
    setConnErr('')
    try {
      const f = await api.find()
      setFound(f)
      // One Maschine+ by USB answers on several addresses; they're in order of preference
      if (f.length >= 1) await connect(f[0].host)
      else setConnErr("No Maschine+ answered. Check that it's on, with MCP Server switched on (SETTINGS › SYSTEM › ADVANCED).")
    } finally {
      setBusy(false)
    }
  }

  // First start: look for it straight away
  useEffect(() => {
    if (host) connect(host).catch(() => {})
    else find()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const ready = !!status?.ssh && ['ok', 'restart', 'outdated'].includes(bridgeState(status))

  return (
    <div className="app">
      <header>
        <div className="brand">
          <span className="logo">CC</span>
          <div>
            <div className="name">CC Bridge</div>
            <div className="muted small">MIDI CC → Maschine+ parameters · {version}</div>
          </div>
        </div>
        <div className="conn">
          {connected ? (
            <>
              <span className="dot on" /> {connected.server} at {connected.host}
              <button className="link" onClick={() => setConnected(null)}>
                change
              </button>
            </>
          ) : (
            <span className="muted">
              <span className="dot" /> not connected
            </span>
          )}
        </div>
      </header>

      {!connected ? (
        <main className="connect">
          <h2>Find your Maschine+</h2>
          <p className="muted">It has to be on, with MCP Server switched on, and connected by USB cable or on the same network as this computer.</p>
          <div className="row">
            <button className="primary" onClick={find} disabled={busy}>
              {busy ? 'Looking…' : 'Look for it'}
            </button>
            <span className="muted">or enter its address:</span>
            <input value={host} placeholder="maschine-plus.local" onChange={(e) => setHost(e.target.value)} />
            <button onClick={() => connect(host)} disabled={busy || !host}>
              Connect
            </button>
          </div>
          {found && found.length > 1 && connErr && (
            <div className="row">
              Found:
              {found.map((f) => (
                <button key={f.host} onClick={() => connect(f.host)}>
                  {f.host}
                </button>
              ))}
            </div>
          )}
          {connErr && <p className="error">{connErr}</p>}
        </main>
      ) : (
        <>
          <nav>
            <button className={tab === 'setup' ? 'sel' : ''} onClick={() => setTab('setup')}>
              Setup {status && !ready && <span className="badge">!</span>}
            </button>
            <button className={tab === 'mappings' ? 'sel' : ''} onClick={() => setTab('mappings')} disabled={!ready}>
              Mappings
            </button>
            <button className={tab === 'grab' ? 'sel' : ''} onClick={() => setTab('grab')} disabled={!status?.app}>
              Grab
            </button>
            <button className={tab === 'log' ? 'sel' : ''} onClick={() => setTab('log')} disabled={!status?.ssh}>
              Log
            </button>
          </nav>
          <main>
            {tab === 'setup' && <Setup status={status} refresh={refresh} />}
            {/* kept alive when hidden, so edits survive switching tabs */}
            {ready && (
              <div hidden={tab !== 'mappings'}>
                <Mappings />
              </div>
            )}
            {status?.app && (
              <div hidden={tab !== 'grab'}>
                <Grab visible={tab === 'grab'} />
              </div>
            )}
            {tab === 'log' && <Log />}
          </main>
        </>
      )}
    </div>
  )
}

function Log() {
  const [text, setText] = useState('')
  const [follow, setFollow] = useState(true)
  const pre = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (follow && pre.current) pre.current.scrollTop = pre.current.scrollHeight
  }, [text, follow])
  useEffect(() => {
    let alive = true
    const tick = () =>
      api
        .readLog(80)
        .then((t) => alive && setText(t))
        .catch((e) => alive && setText((e as Error).message))
    tick()
    const t = follow ? setInterval(tick, 2000) : undefined
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [follow])
  return (
    <div>
      <div className="row">
        <label>
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> follow
        </label>
        <span className="muted small">The last 80 lines of CC Bridge/bridge.log on the SD card: every CC that arrives and what the bridge did with it.</span>
      </div>
      <pre className="log" ref={pre}>
        {text || 'No log yet: the bridge writes one once a project with the CC Control group is open.'}</pre>
    </div>
  )
}
