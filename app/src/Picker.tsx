// Browses the open project on the device: group → (group chain | sound) → slot → parameter.
import { useState } from 'react'

type Group = { index: number; name: string; sound_count: number }
type Sound = { index: number; name: string }
type Slot = { index: number; name: string; plugin: boolean }
type Param = { index: number; name: string; automatable?: boolean; display?: string }
type Page = { index: number; name: string; parameters: Param[] }

export type PickedTarget = { group: number; sound: number | null; slot: number; page: number; knob: number; param: string; label: string }

type Client = { call: <T = any>(tool: string, args?: object) => Promise<T> }

/** hiddenGroups: 0-based indexes of groups to leave out of the list (the app hides the CC Control group). */
export function Picker({
  client,
  onPick,
  hiddenGroups,
}: {
  client: Client
  onPick: (t: PickedTarget) => void
  hiddenGroups?: () => Promise<number[]>
}) {
  const [groups, setGroups] = useState<Group[] | null>(null)
  const [hidden, setHidden] = useState(0)
  const [group, setGroup] = useState<Group | null>(null)
  const [sounds, setSounds] = useState<Sound[]>([])
  const [sound, setSound] = useState<Sound | null | 'group'>(null)
  const [slots, setSlots] = useState<Slot[]>([])
  const [slot, setSlot] = useState<Slot | null>(null)
  const [pages, setPages] = useState<Page[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    setErr('')
    try {
      await f()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const loadGroups = () =>
    run(async () => {
      const r = await client.call<{ groups: Group[] }>('list_groups')
      const skip = hiddenGroups ? await hiddenGroups() : []
      const shown = r.groups.filter((g) => !skip.includes(g.index))
      setHidden(r.groups.length - shown.length)
      setGroups(shown)
      setGroup(null)
      setSound(null)
      setSlot(null)
    })

  const pickGroup = (g: Group) =>
    run(async () => {
      setGroup(g)
      setSound(null)
      setSlot(null)
      setSlots([])
      setPages([])
      const r = await client.call<{ sounds: Sound[] }>('list_sounds', { group_index: g.index })
      setSounds(r.sounds)
    })

  const where = (g: Group, s: Sound | 'group') =>
    s === 'group' ? { group_index: g.index, level: 'group' } : { group_index: g.index, level: 'sound', sound_index: s.index }

  const pickSound = (s: Sound | 'group') =>
    run(async () => {
      if (!group) return
      setSound(s)
      setSlot(null)
      setPages([])
      const r = await client.call<{ slots: Slot[] }>('get_chain', where(group, s))
      setSlots(r.slots)
    })

  const pickSlot = (sl: Slot) =>
    run(async () => {
      if (!group || !sound) return
      setSlot(sl)
      const r = await client.call<{ pages: Page[] }>('get_parameters', { ...where(group, sound), slot_index: sl.index })
      setPages(r.pages)
    })

  return (
    <div className="picker">
      <div className="row">
        <button onClick={loadGroups} disabled={busy}>
          {groups ? 'Reload project' : 'Browse project'}
        </button>
        {busy && <span className="muted">loading…</span>}
        {groups && hidden > 0 && !busy && <span className="muted small">The CC Control group is left out: it has nothing to map.</span>}
        {err && <span className="error">{err}</span>}
      </div>
      {groups && (
        <div className="columns">
          <ul>
            <li className="head">Group</li>
            {groups.map((g) => (
              <li key={g.index} className={group?.index === g.index ? 'sel' : ''} onClick={() => pickGroup(g)}>
                {g.index + 1}. {g.name}
              </li>
            ))}
          </ul>
          {group && (
            <ul>
              <li className="head">Chain</li>
              <li className={sound === 'group' ? 'sel' : ''} onClick={() => pickSound('group')}>
                <em>Group chain</em>
              </li>
              {sounds.map((s) => (
                <li key={s.index} className={sound !== 'group' && sound?.index === s.index ? 'sel' : ''} onClick={() => pickSound(s)}>
                  {s.index + 1}. {s.name}
                </li>
              ))}
            </ul>
          )}
          {sound && (
            <ul>
              <li className="head">Slot</li>
              {slots.length === 0 && <li className="muted">empty chain</li>}
              {slots.map((sl) => (
                <li key={sl.index} className={slot?.index === sl.index ? 'sel' : ''} onClick={() => pickSlot(sl)}>
                  {sl.index + 1}. {sl.name}
                  {sl.plugin ? ' (plug-in)' : ''}
                </li>
              ))}
            </ul>
          )}
          {slot && group && sound && (
            <ul className="params">
              <li className="head">Parameter (click to map)</li>
              {pages.map((pg) => (
                <li key={pg.index} className="page">
                  <div className="muted">{pg.name}</div>
                  {pg.parameters.map((p) =>
                    p.automatable === false ? (
                      <div key={p.index} className="param off" title="Can't be modulated">
                        {p.name}
                      </div>
                    ) : (
                      <div
                        key={p.index}
                        className="param"
                        onClick={() =>
                          onPick({
                            group: group.index + 1,
                            sound: sound === 'group' ? null : sound.index + 1,
                            slot: slot.index + 1,
                            page: pg.index + 1,
                            knob: p.index + 1,
                            param: p.name,
                            label: `${group.name} / ${sound === 'group' ? 'group chain' : sound.name} / ${slot.name} / ${p.name}`,
                          })
                        }
                      >
                        <span className="muted">{p.index + 1}</span> {p.name} <span className="muted">{p.display}</span>
                      </div>
                    ),
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
