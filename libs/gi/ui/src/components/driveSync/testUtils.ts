// Test-only helpers: real GI database seeding.
import {
  DBLocalStorage,
  SandboxStorage,
} from '@genshin-optimizer/common/database'
import { compressToB64Gzip } from '@genshin-optimizer/common/util'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'

export type SlotNum = 1 | 2 | 3 | 4

export function storageSnapshot(): Record<string, string> {
  return Object.fromEntries(Object.entries(localStorage))
}

// One character, its weapon, an artifact and a team.
export function populate(db: ArtCharDatabase): void {
  db.chars.set('HuTao', {
    key: 'HuTao',
    level: 90,
    ascension: 6,
    constellation: 1,
    talent: { auto: 9, skill: 9, burst: 9 },
  })
  db.weapons.new({
    key: 'StaffOfHoma',
    level: 90,
    ascension: 6,
    refinement: 1,
    location: 'HuTao',
    lock: true,
  })
  db.arts.new({
    setKey: 'CrimsonWitchOfFlames',
    slotKey: 'flower',
    level: 20,
    rarity: 5,
    mainStatKey: 'hp',
    location: 'HuTao',
    lock: false,
    substats: [
      { key: 'critRate_', value: 3.9 },
      { key: 'critDMG_', value: 7.8 },
      { key: 'eleMas', value: 23 },
      { key: 'atk_', value: 5.8 },
    ],
  })
  const teamCharId = db.teamChars.new('HuTao')
  db.teams.new({ name: 'Vape', loadoutData: [{ teamCharId } as any] })
}

// The active slot lives directly in localStorage.
export function openActiveDb(slot: SlotNum = 1): ArtCharDatabase {
  return new ArtCharDatabase(slot, new DBLocalStorage(localStorage))
}

// Inactive slots live compressed under extraDatabase_N.
export function seedInactiveSlot(
  slot: SlotNum,
  edit: (db: ArtCharDatabase) => void = populate
): void {
  const storage = new SandboxStorage()
  storage.setDBIndex(slot)
  edit(new ArtCharDatabase(slot, storage))
  localStorage.setItem(
    `extraDatabase_${slot}`,
    compressToB64Gzip(Object.fromEntries(storage.entries))
  )
}
