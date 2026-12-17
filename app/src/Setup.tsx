// The setup checklist: each step says what's wrong in plain words and what to do.
import { useEffect, useState } from 'react'
import { api, type Status } from './api'

type Check = { ok: boolean | null; title: string; detail: React.ReactNode }

export function bridgeState(s: Status | null): 'missing' | 'outdated' | 'restart' | 'ok' | 'unknown' {
  if (!s?.files) return 'unknown'
  if (!s.files.installedMd5) return 'missing'
  if (s.files.installedMd5 !== s.bundledMd5) return 'outdated'
  if (s.files.staleInMemory) return 'restart'
  return 'ok'
}

export function Setup({ status, refresh }: { status: Status | null; refresh: () => Promise<void> }) {
  const [password, setPassword] = useState('')
  const [keyBusy, setKeyBusy] = useState(false)
  const [keyErr, setKeyErr] = useState('')
  const [installBusy, setInstallBusy] = useState(false)
  const [installLog, setInstallLog] = useState<string[]>([])
  const [installErr, setInstallErr] = useState('')

  useEffect(() => api.onInstallProgress((s) => setInstallLog((l) => [...l, s])), [])

  if (!status) return <p className="muted">Checking the Maschine+…</p>

  const installKey = async () => {
    setKeyBusy(true)
    setKeyErr('')
    try {
      await api.installKey(password)
      setPassword('')
      await refresh()
    } catch (e) {
      const msg = (e as Error).message
      setKeyErr(/host key|REMOTE HOST IDENTIFICATION/i.test(msg) ? `${msg} (If the Maschine+ was reset or reflashed, use "Forget device key" and try again.)` : msg)
    } finally {
      setKeyBusy(false)
    }
  }

  const install = async () => {
    setInstallBusy(true)
    setInstallErr('')
    setInstallLog([])
    try {
      await api.install()
      await refresh()
    } catch (e) {
      setInstallErr((e as Error).message)
    } finally {
      setInstallBusy(false)
    }
  }

  const locked = /lock/i.test(status.customVstsError ?? '')
  const vstsOff = !!status.customVstsError && !locked
  const bridge = bridgeState(status)

  const checks: Check[] = [
    {
      ok: !status.mcpError,
      title: 'Maschine+ with MCP Server on',
      detail: status.mcpError ? (
        <>Can't reach it: {status.mcpError}. On the Maschine+: SETTINGS › SYSTEM › ADVANCED, switch on MCP Server.</>
      ) : (
        <>
          {status.app?.product} {status.app?.version} at {status.host}
        </>
      ),
    },
    {
      ok: locked ? false : vstsOff ? null : true,
      title: 'Advanced features unlocked',
      detail: locked ? (
        <>On the Maschine+: SETTINGS › SYSTEM › ADVANCED › UNLOCK. Unlocking can't be undone.</>
      ) : vstsOff ? (
        <>Unlocked. Custom VSTs is off; Install switches it on.</>
      ) : (
        <>Unlocked, Custom VSTs on.</>
      ),
    },
    {
      ok: !!status.ssh,
      title: 'SSH login',
      detail: status.ssh ? (
        <>This app can log in. The root password isn't needed again.</>
      ) : (
        <div className="stack">
          <span>
            On the Maschine+: SETTINGS › SYSTEM › ADVANCED, switch on <b>SSH Access</b>. It shows a root password <b>once</b>: write it down, then
            enter it here. The app uses it one time, to set up its own login.
          </span>
          <div className="row">
            <input type="password" placeholder="root password from the display" value={password} onChange={(e) => setPassword(e.target.value)} />
            <button className="primary" onClick={installKey} disabled={keyBusy || !password}>
              {keyBusy ? 'Connecting…' : 'Connect'}
            </button>
            <button className="link" onClick={() => api.forgetHostKey().then(() => setKeyErr(''))}>
              Forget device key
            </button>
          </div>
          {keyErr && <span className="error">{keyErr}</span>}
        </div>
      ),
    },
    {
      ok: bridge === 'ok' ? true : bridge === 'restart' ? null : false,
      title: 'CC Bridge on the Maschine+',
      detail:
        bridge === 'unknown' ? (
          <>Needs SSH login first.</>
        ) : (
          <div className="stack">
            <span>
              {bridge === 'missing' && 'Not installed yet.'}
              {bridge === 'outdated' && 'An older version is installed.'}
              {bridge === 'restart' && 'Installed. Restart the Maschine+ (power off and on) to use this version: Maschine keeps running the old one until then.'}
              {bridge === 'ok' && 'Installed and up to date.'}
              {status.files && !status.files.groupFile && ' The CC Control group file is missing.'}
            </span>
            {(bridge === 'missing' || bridge === 'outdated' || (status.files && !status.files.groupFile)) && (
              <div className="row">
                <button className="primary" onClick={install} disabled={installBusy || locked || !!status.mcpError}>
                  {installBusy ? 'Installing…' : bridge === 'outdated' ? 'Update' : 'Install'}
                </button>
                <span className="muted">Copies the plug-in and the CC Control group to the SD card and has Maschine scan for it.</span>
              </div>
            )}
            {installLog.length > 0 && <pre className="log small">{installLog.join('\n')}</pre>}
            {installErr && <span className="error">{installErr}</span>}
          </div>
        ),
    },
  ]

  return (
    <div className="setup">
      <ol className="checks">
        {checks.map((c, i) => (
          <li key={i} className={c.ok === true ? 'ok' : c.ok === false ? 'bad' : 'wait'}>
            <span className="mark">{c.ok === true ? '✓' : c.ok === false ? '!' : '…'}</span>
            <div>
              <div className="title">{c.title}</div>
              <div className="detail">{c.detail}</div>
            </div>
          </li>
        ))}
      </ol>
      <button onClick={refresh}>Check again</button>
    </div>
  )
}
