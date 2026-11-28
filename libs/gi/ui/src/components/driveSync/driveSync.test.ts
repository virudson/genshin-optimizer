import { unzipSync } from 'fflate'
import {
  type BackupFile,
  buildBackup,
  getLastSyncTime,
  getSyncBase,
  recordSync,
} from './driveLocalDb'
import {
  checkRestore,
  downloadBothBackups,
  reconcile,
  uploadToDrive,
} from './driveSync'
import { fingerprint } from './fingerprint'
import { MemoryStorage } from './memoryStorage'
import { openActiveDb, populate, storageSnapshot } from './testUtils'

const REMOTE_REVISION = 'rev-remote'
const UPLOADED_REVISION = 'rev-uploaded'
const OVERSIZE = 50 * 1024 * 1024 + 1

type Remote = {
  content?: string
  size?: number
  listStatus?: number
  downloadStatus?: number
  uploadStatus?: number
}

// Fake Drive. `remote` omitted content means no backup file exists.
function stubDrive(remote: Remote = {}) {
  const fetchMock = vi.fn(async (url: string, options: RequestInit = {}) => {
    if (url.includes('/upload/drive/v3/'))
      return Response.json(
        { id: 'file-1', size: '10', headRevisionId: UPLOADED_REVISION },
        { status: remote.uploadStatus ?? 200 }
      )
    if (url.includes('alt=media'))
      return new Response(remote.content, {
        status: remote.downloadStatus ?? 200,
      })
    const files =
      remote.content === undefined
        ? []
        : [
            {
              id: 'file-1',
              size: String(remote.size ?? remote.content.length),
              headRevisionId: REMOTE_REVISION,
            },
          ]
    return Response.json({ files }, { status: remote.listStatus ?? 200 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const writesOf = (fetchMock: ReturnType<typeof stubDrive>) =>
  fetchMock.mock.calls.filter(([url]) => url.includes('/upload/'))
const downloadsOf = (fetchMock: ReturnType<typeof stubDrive>) =>
  fetchMock.mock.calls.filter(([url]) => url.includes('alt=media'))

function seed(gender: 'F' | 'M' = 'F') {
  const db = openActiveDb()
  populate(db)
  db.dbMeta.set({ gender })
}

// The content of a backup from "another device", leaving storage empty.
function remoteContent(gender: 'F' | 'M' = 'M'): string {
  seed(gender)
  const content = JSON.stringify(buildBackup())
  localStorage.clear()
  localStorage.setItem('drive_access_token', 'token')
  return content
}

beforeEach(() => {
  vi.stubGlobal('localStorage', new MemoryStorage())
  localStorage.setItem('drive_access_token', 'token')
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('reconcile', () => {
  it('returns empty when there is neither a remote nor local data', async () => {
    stubDrive()
    expect(await reconcile()).toEqual({ type: 'empty' })
  })

  it('does not upload empty data', async () => {
    const drive = stubDrive()
    await reconcile()
    expect(writesOf(drive)).toHaveLength(0)
  })

  it('returns uploaded when only local data exists', async () => {
    seed()
    stubDrive()
    expect(await reconcile()).toEqual({ type: 'uploaded' })
  })

  it('creates the file in the app data folder', async () => {
    seed()
    const drive = stubDrive()
    await reconcile()
    const [, options] = writesOf(drive)[0]
    const metadata = (options!.body as FormData).get('metadata') as Blob
    expect(JSON.parse(await metadata.text()).parents).toEqual(['appDataFolder'])
  })

  it('records the uploaded revision as the sync base', async () => {
    seed()
    stubDrive()
    await reconcile()
    expect(getSyncBase()).toEqual({
      hash: fingerprint(buildBackup()),
      revision: UPLOADED_REVISION,
    })
  })

  it('records no sync base when the upload fails', async () => {
    seed()
    stubDrive({ uploadStatus: 500 })
    await expect(reconcile()).rejects.toThrow('Upload failed: 500')
    expect(getSyncBase()).toBeNull()
  })

  it.each([
    403, 500,
  ])('throws and never uploads when the lookup fails with %i', async (listStatus) => {
    seed()
    const drive = stubDrive({ listStatus })
    await expect(reconcile()).rejects.toThrow(`lookup failed: ${listStatus}`)
    expect(writesOf(drive)).toHaveLength(0)
  })

  it('returns synced when the revision and content are unchanged', async () => {
    seed()
    recordSync({
      hash: fingerprint(buildBackup()),
      revision: REMOTE_REVISION,
    })
    stubDrive({ content: 'unused' })
    expect(await reconcile()).toEqual({ type: 'synced' })
  })

  it('returns pending when only local changed', async () => {
    seed()
    recordSync({ hash: 'old-hash', revision: REMOTE_REVISION })
    stubDrive({ content: 'unused' })
    expect(await reconcile()).toEqual({ type: 'pending' })
  })

  it('does not download when the revision is unchanged', async () => {
    seed()
    recordSync({ hash: 'old-hash', revision: REMOTE_REVISION })
    const drive = stubDrive({ content: 'unused' })
    await reconcile()
    expect(downloadsOf(drive)).toHaveLength(0)
  })

  it('returns synced when the remote content equals local', async () => {
    seed()
    stubDrive({ content: JSON.stringify(buildBackup()) })
    expect(await reconcile()).toEqual({ type: 'synced' })
  })

  it('adopts the remote revision when content is equal', async () => {
    seed()
    stubDrive({ content: JSON.stringify(buildBackup()) })
    await reconcile()
    expect(getSyncBase()?.revision).toBe(REMOTE_REVISION)
  })

  it('returns restored when local is empty', async () => {
    stubDrive({ content: remoteContent() })
    expect(await reconcile()).toEqual({ type: 'restored' })
  })

  it('writes the remote data locally when restoring', async () => {
    const content = remoteContent()
    stubDrive({ content })
    await reconcile()
    expect(fingerprint(buildBackup())).toBe(fingerprint(JSON.parse(content)))
  })

  it('leaves a clean sync base after restoring', async () => {
    stubDrive({ content: remoteContent() })
    await reconcile()
    expect(getSyncBase()).toEqual({
      hash: fingerprint(buildBackup()),
      revision: REMOTE_REVISION,
    })
  })

  it('stamps the sync time after restoring', async () => {
    stubDrive({ content: remoteContent() })
    await reconcile()
    expect(getLastSyncTime()).toBeInstanceOf(Date)
  })

  it('returns a conflict when both sides differ', async () => {
    const content = remoteContent('M')
    seed('F')
    stubDrive({ content })
    expect(await reconcile()).toMatchObject({
      type: 'conflict',
      data: { driveUnusable: false, localChanged: null, driveChanged: null },
    })
  })

  it('changes neither side on conflict', async () => {
    const content = remoteContent('M')
    seed('F')
    const before = storageSnapshot()
    const drive = stubDrive({ content })
    await reconcile()
    expect(writesOf(drive)).toHaveLength(0)
    expect(storageSnapshot()).toEqual(before)
  })

  it('reports which sides moved since the last sync', async () => {
    const content = remoteContent('M')
    seed('F')
    recordSync({ hash: fingerprint(buildBackup()), revision: 'rev-old' })
    stubDrive({ content })
    expect(await reconcile()).toMatchObject({
      data: { localChanged: false, driveChanged: true },
    })
  })

  it.each([
    ['unparsable text', '{"slot1":'],
    ['JSON that is not a backup', '{"hello":"world"}'],
    ['an empty file', ''],
    ['JSON null', 'null'],
  ])('flags %s as an unusable conflict', async (_, content) => {
    stubDrive({ content })
    expect(await reconcile()).toMatchObject({
      type: 'conflict',
      data: { driveUnusable: true, driveBackup: null },
    })
  })

  it('flags an oversize remote as unusable', async () => {
    stubDrive({ content: '{}', size: OVERSIZE })
    expect(await reconcile()).toMatchObject({
      type: 'conflict',
      data: { driveUnusable: true },
    })
  })

  it('never downloads an oversize remote', async () => {
    const drive = stubDrive({ content: '{}', size: OVERSIZE })
    await reconcile()
    expect(downloadsOf(drive)).toHaveLength(0)
  })

  it('throws rather than calling the remote corrupt when download fails', async () => {
    stubDrive({ content: '{}', downloadStatus: 500 })
    await expect(reconcile()).rejects.toThrow('Download failed: 500')
  })
})

describe('uploadToDrive', () => {
  it('throws when there is no local data', async () => {
    const drive = stubDrive()
    await expect(uploadToDrive()).rejects.toThrow('No local data to back up')
    expect(drive).not.toHaveBeenCalled()
  })

  it('returns a conflict when the remote moved', async () => {
    const content = remoteContent('M')
    seed('F')
    recordSync({ hash: 'h', revision: 'rev-old' })
    stubDrive({ content })
    expect(await uploadToDrive()).toMatchObject({ driveChanged: true })
  })

  it('does not write when the remote moved', async () => {
    const content = remoteContent('M')
    seed('F')
    const drive = stubDrive({ content })
    await uploadToDrive()
    expect(writesOf(drive)).toHaveLength(0)
  })

  it('does not write over an unusable remote without consent', async () => {
    seed()
    const drive = stubDrive({ content: 'garbage' })
    await uploadToDrive()
    expect(writesOf(drive)).toHaveLength(0)
  })

  it('patches the existing file when the user chose to overwrite', async () => {
    const content = remoteContent('M')
    seed('F')
    const drive = stubDrive({ content })
    await uploadToDrive({ expectedRevision: REMOTE_REVISION })
    const [url, options] = writesOf(drive)[0]
    expect([options!.method, url.split('?')[0]]).toEqual([
      'PATCH',
      'https://www.googleapis.com/upload/drive/v3/files/file-1',
    ])
  })

  it('asks again when the remote moved past the revision the user saw', async () => {
    const content = remoteContent('M')
    seed('F')
    const drive = stubDrive({ content })
    const found = await uploadToDrive({ expectedRevision: 'rev-seen-earlier' })
    expect(found).not.toBeNull()
    expect(writesOf(drive)).toHaveLength(0)
  })

  it('uploads the local backup as the file body', async () => {
    seed()
    const drive = stubDrive()
    await uploadToDrive()
    const file = (writesOf(drive)[0][1]!.body as FormData).get('file') as Blob
    const sent: BackupFile = JSON.parse(await file.text())
    expect(fingerprint(sent)).toBe(fingerprint(buildBackup()))
  })

  it('writes when the remote revision matches the sync base', async () => {
    seed()
    recordSync({ hash: 'h', revision: REMOTE_REVISION })
    const drive = stubDrive({ content: 'unused' })
    await uploadToDrive()
    expect(writesOf(drive)).toHaveLength(1)
  })

  it('never writes when the lookup fails, even when overwriting', async () => {
    seed()
    const drive = stubDrive({ listStatus: 500 })
    await expect(
      uploadToDrive({ expectedRevision: REMOTE_REVISION })
    ).rejects.toThrow('lookup')
    expect(writesOf(drive)).toHaveLength(0)
  })
})

describe('checkRestore', () => {
  it('throws when Drive has no backup', async () => {
    stubDrive()
    await expect(checkRestore()).rejects.toThrow('No backup found')
  })

  it('returns null when both sides match', async () => {
    seed()
    stubDrive({ content: JSON.stringify(buildBackup()) })
    expect(await checkRestore()).toBeNull()
  })

  it('returns the difference when local is empty', async () => {
    stubDrive({ content: remoteContent() })
    expect(await checkRestore()).toMatchObject({ driveUnusable: false })
  })
})

describe('downloadBothBackups', () => {
  // Captures the archive handed to the browser.
  function stubAnchors() {
    const blobs: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      blobs.push(blob as Blob)
      return 'blob:test'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.stubGlobal('document', {
      createElement: () => ({ click: () => {}, remove: () => {} }),
      body: { appendChild: () => {} },
    })
    return async () =>
      Object.keys(unzipSync(new Uint8Array(await blobs[0].arrayBuffer())))
  }

  it('saves one file per non-empty slot on each side', async () => {
    const drive: BackupFile = JSON.parse(remoteContent())
    seed()
    const names = stubAnchors()
    downloadBothBackups(drive)
    expect(await names()).toEqual(['local-slot1.json', 'drive-slot1.json'])
  })

  it('saves only the local side when the remote is unusable', async () => {
    seed()
    const names = stubAnchors()
    downloadBothBackups(null)
    expect(await names()).toEqual(['local-slot1.json'])
  })
})
