import { fingerprint } from './fingerprint'

function backup(slot: Record<string, unknown> = {}) {
  return {
    updateTime: 1,
    slot1: {
      format: 'GOOD',
      dbMeta: { name: 'Main', gender: 'F', lastEdit: 1 },
      weapons: [
        { id: 'a', key: 'DullBlade' },
        { id: 'b', key: 'HuntersBow' },
      ],
      ...slot,
    },
  }
}
const base = fingerprint(backup())

describe('fingerprint', () => {
  it('ignores the top-level updateTime', () => {
    expect(fingerprint({ ...backup(), updateTime: 999 })).toBe(base)
  })

  it('ignores dbMeta.lastEdit', () => {
    const dbMeta = { name: 'Main', gender: 'F', lastEdit: 999 }
    expect(fingerprint(backup({ dbMeta }))).toBe(base)
  })

  it('ignores display_* view state', () => {
    const display_artifact = { sortType: 'level' }
    expect(fingerprint(backup({ display_artifact }))).toBe(base)
  })

  it('ignores the order of records', () => {
    const weapons = [...backup().slot1.weapons].reverse()
    expect(fingerprint(backup({ weapons }))).toBe(base)
  })

  it('ignores the order of object keys', () => {
    const dbMeta = { lastEdit: 1, gender: 'F', name: 'Main' }
    expect(fingerprint(backup({ dbMeta }))).toBe(base)
  })

  it('detects a slot rename', () => {
    const dbMeta = { name: 'Alt', gender: 'F', lastEdit: 1 }
    expect(fingerprint(backup({ dbMeta }))).not.toBe(base)
  })

  it('detects a gender change', () => {
    const dbMeta = { name: 'Main', gender: 'M', lastEdit: 1 }
    expect(fingerprint(backup({ dbMeta }))).not.toBe(base)
  })

  it('detects a reordered array inside a record', () => {
    const first = backup({ teams: [{ targets: ['x', 'y'] }] })
    const second = backup({ teams: [{ targets: ['y', 'x'] }] })
    expect(fingerprint(first)).not.toBe(fingerprint(second))
  })

  it('detects the same data moving to another slot', () => {
    const { slot1 } = backup()
    expect(fingerprint({ slot2: slot1 })).not.toBe(fingerprint({ slot1 }))
  })
})
