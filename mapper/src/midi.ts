// Small Standard MIDI File reader: only what the mapper needs, CC lanes per channel.

export type CcLane = { channel: number; cc: number; events: { tick: number; value: number }[] }
export type MidiCcData = { ppq: number; lengthTicks: number; lanes: CcLane[] }

export function readCcLanes(buf: ArrayBuffer): MidiCcData {
  const d = new DataView(buf)
  let p = 0
  const str = (n: number) => String.fromCharCode(...new Uint8Array(buf, p, n))
  if (str(4) !== 'MThd') throw new Error('Not a MIDI file')
  const headerLen = d.getUint32(4)
  const ntracks = d.getUint16(10)
  const division = d.getUint16(12)
  if (division & 0x8000) throw new Error('SMPTE time division is not supported')
  p = 8 + headerLen

  const lanes = new Map<string, CcLane>()
  let lengthTicks = 0

  for (let t = 0; t < ntracks && p < d.byteLength; t++) {
    if (str(4) !== 'MTrk') throw new Error(`Bad track header at byte ${p}`)
    const len = d.getUint32(p + 4)
    p += 8
    const end = p + len
    let tick = 0
    let status = 0
    const vlq = () => {
      let v = 0
      let b: number
      do {
        b = d.getUint8(p++)
        v = (v << 7) | (b & 0x7f)
      } while (b & 0x80)
      return v
    }
    while (p < end) {
      tick += vlq()
      const b = d.getUint8(p)
      if (b & 0x80) {
        status = b
        p++
      } // else running status: reuse previous status, data byte stays at p
      if (status === 0xff) {
        p++ // meta type
        const n = vlq() // read the length first: `p += vlq()` would use p from before vlq moved it
        p += n
        status = 0 // meta events cancel running status
      } else if (status === 0xf0 || status === 0xf7) {
        const n = vlq()
        p += n
        status = 0
      } else {
        const kind = status & 0xf0
        const ch = (status & 0x0f) + 1
        const a = d.getUint8(p++)
        const twoBytes = kind !== 0xc0 && kind !== 0xd0
        const v = twoBytes ? d.getUint8(p++) : 0
        if (kind === 0xb0) {
          const key = `${ch}:${a}`
          let lane = lanes.get(key)
          if (!lane) lanes.set(key, (lane = { channel: ch, cc: a, events: [] }))
          lane.events.push({ tick, value: v })
        }
      }
    }
    lengthTicks = Math.max(lengthTicks, tick)
    p = end
  }

  for (const lane of lanes.values()) lane.events.sort((x, y) => x.tick - y.tick)
  const sorted = [...lanes.values()].sort((x, y) => x.channel - y.channel || x.cc - y.cc)
  return { ppq: division, lengthTicks, lanes: sorted }
}
