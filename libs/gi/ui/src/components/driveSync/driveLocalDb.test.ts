import { loadJsonOrB64GzipFromStorage } from '@genshin-optimizer/common/database'
import {
  applyBackup,
  type BackupFile,
  buildBackup,
  getSyncBase,
  hasData,
  hasUnsyncedChanges,
  isBackupFile,
  recordSync,
} from './driveLocalDb'
import { fingerprint } from './fingerprint'
import { MemoryStorage } from './memoryStorage'
import {
  openActiveDb,
  populate,
  seedInactiveSlot,
  storageSnapshot,
} from './testUtils'

const FOREIGN_KEYS = {
  sro_dbIndex: '1',
  sro_char_March7th: '{"level":1}',
  zzz_extraDatabase_2: 'zzz-blob',
  'other-site.token': 'secret',
  theme: 'dark',
}
const NEWER_DB_VERSION = 9999

// What Drive hands back: the backup after a JSON round trip.
const download = (backup: BackupFile): BackupFile =>
  JSON.parse(JSON.stringify(backup))

// A backup with data in all four slots, leaving storage empty afterwards.
function fourSlotBackup(): BackupFile {
  populate(openActiveDb())
  for (const slot of [2, 3, 4] as const)
    seedInactiveSlot(slot, (db) => {
      populate(db)
      db.dbMeta.set({ name: `Account ${slot}` })
    })
  const backup = download(buildBackup())
  localStorage.clear()
  return backup
}

beforeEach(() => {
  vi.stubGlobal('localStorage', new MemoryStorage())
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('buildBackup', () => {
  it('reports no data for untouched storage', () => {
    expect(hasData(buildBackup())).toBe(false)
  })

  it('does not write to storage', () => {
    populate(openActiveDb())
    seedInactiveSlot(2)
    const before = storageSnapshot()
    buildBackup()
    expect(storageSnapshot()).toEqual(before)
  })

  it('throws on a corrupt inactive slot instead of exporting it as empty', () => {
    localStorage.setItem('extraDatabase_3', 'not-json-nor-gzip!!')
    expect(() => buildBackup()).toThrow()
  })

  it('exports the live storage as whichever slot is active', () => {
    populate(openActiveDb(3))
    expect(buildBackup().slot3.characters).toHaveLength(1)
  })
})

describe('export -> restore round trip', () => {
  it('keeps the fingerprint stable for all four slots', () => {
    const backup = fourSlotBackup()
    applyBackup(download(backup))
    expect(fingerprint(buildBackup())).toBe(fingerprint(backup))
  })

  it.each([
    'characters',
    'artifacts',
    'weapons',
    'teams',
    'teamchars',
  ] as const)('restores the %s of an inactive slot', (key) => {
    const backup = fourSlotBackup()
    applyBackup(download(backup))
    // Compared as uploaded: JSON turns holes in team slots into nulls.
    expect(download((buildBackup().slot4 as any)[key])).toEqual(
      download((backup.slot4 as any)[key])
    )
  })

  it('keeps the fingerprint stable when this device has slot 2 active', () => {
    const backup = fourSlotBackup()
    localStorage.setItem('dbIndex', '2')
    applyBackup(download(backup))
    expect(fingerprint(buildBackup())).toBe(fingerprint(backup))
  })

  it('preserves the original lastEdit of each slot', () => {
    const backup = fourSlotBackup()
    applyBackup(download(backup))
    expect(buildBackup().updateTime).toBe(backup.updateTime)
  })
})

describe('applyBackup', () => {
  it('stores inactive slots compressed', () => {
    applyBackup(fourSlotBackup())
    expect(localStorage.getItem('extraDatabase_2')!.startsWith('{')).toBe(false)
  })

  it('stores inactive slots in a form the database can load', () => {
    applyBackup(fourSlotBackup())
    const slot = loadJsonOrB64GzipFromStorage('extraDatabase_2')
    expect(JSON.parse(slot.dbMeta).name).toBe('Account 2')
  })

  it('does not duplicate the active slot into extraDatabase_1', () => {
    applyBackup(fourSlotBackup())
    expect(localStorage.getItem('extraDatabase_1')).toBeNull()
  })

  it('leaves keys that do not belong to the GI database alone', () => {
    const backup = fourSlotBackup()
    for (const [k, v] of Object.entries(FOREIGN_KEYS))
      localStorage.setItem(k, v)
    applyBackup(backup)
    expect(storageSnapshot()).toMatchObject(FOREIGN_KEYS)
  })

  it('removes live records that are not in the backup', () => {
    const backup = fourSlotBackup()
    // An id the backup doesn't use, so only removal can get rid of it.
    const extraId = 'weapon_999'
    openActiveDb().weapons.set(extraId, {
      key: 'DullBlade',
      level: 1,
      ascension: 0,
      refinement: 1,
      location: '',
      lock: false,
    })
    applyBackup(backup)
    expect(localStorage.getItem(extraId)).toBeNull()
  })

  it('leaves a slot untouched when the backup lacks it', () => {
    const backup = fourSlotBackup()
    seedInactiveSlot(2)
    const original = localStorage.getItem('extraDatabase_2')
    applyBackup({ ...backup, slot2: undefined as any })
    expect(localStorage.getItem('extraDatabase_2')).toBe(original)
  })

  it.each([
    1, 3, 8,
  ])('rolls back to the exact original storage when write %i fails', (failingWrite) => {
    const backup = fourSlotBackup()
    populate(openActiveDb())
    seedInactiveSlot(2)
    localStorage.setItem('theme', 'dark')
    const before = storageSnapshot()
    const realSetItem = MemoryStorage.prototype.setItem
    let writes = 0
    vi.spyOn(MemoryStorage.prototype, 'setItem').mockImplementation(function (
      this: MemoryStorage,
      key,
      value
    ) {
      if (++writes === failingWrite) throw new Error('QuotaExceededError')
      realSetItem.call(this, key, value)
    })
    expect(() => applyBackup(backup)).toThrow('QuotaExceededError')
    expect(storageSnapshot()).toEqual(before)
  })

  it('rolls back when the last slot write fails', () => {
    const backup = fourSlotBackup()
    populate(openActiveDb(4))
    const before = storageSnapshot()
    const realSetItem = MemoryStorage.prototype.setItem
    let failed = false
    vi.spyOn(MemoryStorage.prototype, 'setItem').mockImplementation(function (
      this: MemoryStorage,
      key,
      value
    ) {
      if (key === 'extraDatabase_3' && !failed) {
        failed = true
        throw new Error('QuotaExceededError')
      }
      realSetItem.call(this, key, value)
    })
    expect(() => applyBackup(backup)).toThrow('QuotaExceededError')
    expect(storageSnapshot()).toEqual(before)
  })

  it.each([
    ['null', null],
    ['an object without slots', {}],
    ['a slot that is not GOOD', { slot1: { format: 'nope' } }],
  ])('rejects %s without touching storage', (_, value) => {
    populate(openActiveDb())
    const before = storageSnapshot()
    expect(() => applyBackup(value as any)).toThrow('Not a valid backup file')
    expect(storageSnapshot()).toEqual(before)
  })

  it('writes nothing when a later slot has a newer dbVersion', () => {
    const backup = fourSlotBackup()
    backup.slot4.dbVersion = NEWER_DB_VERSION
    populate(openActiveDb())
    const before = storageSnapshot()
    expect(() => applyBackup(backup)).toThrow('not supported')
    expect(storageSnapshot()).toEqual(before)
  })
})

describe('isBackupFile', () => {
  it('accepts a backup holding a single GOOD slot', () => {
    expect(isBackupFile({ slot2: { format: 'GOOD' } })).toBe(true)
  })

  it('rejects a string', () => {
    expect(isBackupFile('GOOD')).toBe(false)
  })
})

describe('sync markers', () => {
  it('returns no base when only the hash is stored', () => {
    localStorage.setItem('drive_base_hash', 'h')
    expect(getSyncBase()).toBeNull()
  })

  it('treats never-synced data as unsynced', () => {
    expect(hasUnsyncedChanges()).toBe(true)
  })

  it('is clean right after recording the current fingerprint', () => {
    recordSync({ hash: fingerprint(buildBackup()), revision: 'r1' })
    expect(hasUnsyncedChanges()).toBe(false)
  })

  it('is dirty after a local edit', () => {
    recordSync({ hash: fingerprint(buildBackup()), revision: 'r1' })
    populate(openActiveDb())
    expect(hasUnsyncedChanges()).toBe(true)
  })
})

describe('untrusted or partial backups', () => {
  const forged = (edit: (slot: any) => void) => {
    const backup = download(fourSlotBackup()) as any
    edit(backup.slot1)
    return backup
  }

  it.each([
    ['another slot', 'extraDatabase_2'],
    ['the auth token', 'drive_access_token'],
  ])('rejects a record id naming %s, leaving storage untouched', (_, id) => {
    const backup = forged((slot) => (slot.artifacts[0].id = id))
    const before = storageSnapshot()
    expect(() => applyBackup(backup)).toThrow('Not a valid backup')
    expect(storageSnapshot()).toEqual(before)
  })

  it('refuses to restore when import would drop a record', () => {
    const backup = forged((slot) =>
      slot.artifacts.push({ id: 'artifact_99', setKey: 'x', slotKey: 'x' })
    )
    const before = storageSnapshot()
    expect(() => applyBackup(backup)).toThrow("can't read")
    expect(storageSnapshot()).toEqual(before)
  })
})
