import { strToU8, zipSync } from 'fflate'
import { driveRequest, isSignedIn } from './driveAuth'
import type { BackupFile } from './driveLocalDb'
import {
  applyBackup,
  buildBackup,
  getSyncBase,
  hasData,
  isBackupFile,
  recordSync,
  slotHasData,
  stampSyncTime,
} from './driveLocalDb'
import { fingerprint } from './fingerprint'

const BACKUP_FILENAME = 'go-backup.json'
// A real backup is well under 1 MB. Anything past this is almost certainly
// corrupt, so we refuse to download it and treat the remote as unusable.
const MAX_BACKUP_SIZE = 50 * 1024 * 1024

// Result of reconciling local data with Drive.
export type SyncResult =
  | { type: 'conflict'; data: ConflictData } // user must choose a side
  | { type: 'uploaded' } // no remote backup existed — pushed local up
  | { type: 'restored' } // no local data — pulled remote down (reload)
  | { type: 'synced' } // same content on both sides
  | { type: 'pending' } // only local changed — waiting for a manual Backup
  | { type: 'empty' } // nothing locally and nothing on Drive

export type DriveFileInfo = {
  id: string
  size: number
  revision: string
}

export type ConflictData = {
  driveInfo: DriveFileInfo
  driveUpdateTime: number
  localLastEdit: number
  localSize: number
  // Whether each side moved since the last sync; null when never synced here.
  localChanged: boolean | null
  driveChanged: boolean | null
  sizeRatioWarning: boolean // one side is < 30% the size of the other
  // The remote can't be restored: over the size cap or not a backup.
  driveUnusable: boolean
  // Already-downloaded remote backup, reused when resolving the conflict.
  driveBackup: BackupFile | null
}

const FILE_FIELDS = 'id,size,headRevisionId'

type DriveFile = { id: string; size?: string; headRevisionId?: string }

function toFileInfo(file: DriveFile): DriveFileInfo {
  return {
    id: file.id,
    size: Number.parseInt(file.size ?? '0'),
    revision: file.headRevisionId ?? '',
  }
}

async function findBackupFile(): Promise<DriveFileInfo | null> {
  const res = await driveRequest(
    `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=name='${BACKUP_FILENAME}'&orderBy=modifiedTime desc&fields=files(${FILE_FIELDS})`
  )
  // A failed lookup must never read as "no backup": that leads to overwriting it.
  if (!res.ok) throw new Error(`Google Drive lookup failed: ${res.status}`)
  const data = await res.json()
  const file = data.files?.[0]
  return file ? toFileInfo(file) : null
}

// null when the file can't be used as a backup; network failures still throw.
async function downloadBackup(
  driveInfo: DriveFileInfo
): Promise<BackupFile | null> {
  if (driveInfo.size > MAX_BACKUP_SIZE) return null
  const res = await driveRequest(
    `https://www.googleapis.com/drive/v3/files/${driveInfo.id}?alt=media`
  )
  if (!res.ok) throw new Error(`Download failed: ${res.status}`)
  const text = await res.text()
  try {
    const value = JSON.parse(text)
    return isBackupFile(value) ? value : null
  } catch {
    return null
  }
}

function buildConflictData(
  driveInfo: DriveFileInfo,
  local: BackupFile,
  driveBackup: BackupFile | null
): ConflictData {
  const base = getSyncBase()
  const localSize = new Blob([JSON.stringify(local)]).size
  return {
    driveInfo,
    driveUpdateTime: driveBackup?.updateTime ?? 0,
    localLastEdit: local.updateTime,
    localSize,
    localChanged: base ? base.hash !== fingerprint(local) : null,
    driveChanged: base ? base.revision !== driveInfo.revision : null,
    sizeRatioWarning:
      Math.min(localSize, driveInfo.size) /
        Math.max(localSize, driveInfo.size) <
      0.3,
    driveUnusable: !driveBackup,
    driveBackup,
  }
}

async function writeBackup(
  local: BackupFile,
  existing: DriveFileInfo | null
): Promise<void> {
  const metadata = {
    name: BACKUP_FILENAME,
    mimeType: 'application/json',
    ...(existing ? {} : { parents: ['appDataFolder'] }),
  }
  const form = new FormData()
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json' })
  )
  form.append(
    'file',
    new Blob([JSON.stringify(local)], { type: 'application/json' })
  )

  const path = existing ? `files/${existing.id}` : 'files'
  const res = await driveRequest(
    `https://www.googleapis.com/upload/drive/v3/${path}?uploadType=multipart&fields=${FILE_FIELDS}`,
    { method: existing ? 'PATCH' : 'POST', body: form }
  )
  if (!res.ok) throw new Error(`Upload failed: ${res.status}`)

  const { revision } = toFileInfo(await res.json())
  recordSync({ hash: fingerprint(local), revision })
  stampSyncTime()
}

/**
 * Back up local data. Returns a conflict instead of uploading when Drive holds
 * a revision this device hasn't accounted for. `expectedRevision` is the one the
 * user saw and chose to overwrite.
 */
export async function uploadToDrive({
  expectedRevision,
}: {
  expectedRevision?: string
} = {}): Promise<ConflictData | null> {
  if (!isSignedIn()) throw new Error('Not signed in')

  const local = buildBackup()
  if (!hasData(local)) throw new Error('No local data to back up')

  const existing = await findBackupFile()
  const known = expectedRevision ?? getSyncBase()?.revision
  if (existing && existing.revision !== known) {
    const remote = await downloadBackup(existing)
    const sameContent = remote && fingerprint(remote) === fingerprint(local)
    if (!sameContent) return buildConflictData(existing, local, remote)
  }
  await writeBackup(local, existing)
  return null
}

// Three-way reconciliation of local data, the Drive file, and what they looked
// like at the last sync. Never overwrites either side if both may hold edits.
export async function reconcile(): Promise<SyncResult> {
  if (!isSignedIn()) throw new Error('Not signed in')

  const driveInfo = await findBackupFile()
  let local = buildBackup()

  if (!driveInfo) {
    if (!hasData(local)) return { type: 'empty' }
    await writeBackup(local, null)
    return { type: 'uploaded' }
  }

  const base = getSyncBase()
  if (base?.revision === driveInfo.revision)
    return { type: base.hash === fingerprint(local) ? 'synced' : 'pending' }

  const remote = await downloadBackup(driveInfo)
  local = buildBackup()
  if (remote) {
    const localHash = fingerprint(local)
    if (fingerprint(remote) === localHash) {
      recordSync({ hash: localHash, revision: driveInfo.revision })
      return { type: 'synced' }
    }
    if (!hasData(local)) {
      restoreFromDrive(remote, driveInfo.revision)
      return { type: 'restored' }
    }
  }
  return {
    type: 'conflict',
    data: buildConflictData(driveInfo, local, remote),
  }
}

// Explicit "Restore" action: the difference to resolve, or null if none.
export async function checkRestore(): Promise<ConflictData | null> {
  if (!isSignedIn()) throw new Error('Not signed in')

  const driveInfo = await findBackupFile()
  if (!driveInfo) throw new Error('No backup found in Google Drive')

  const remote = await downloadBackup(driveInfo)
  const local = buildBackup()
  if (remote && fingerprint(remote) === fingerprint(local)) {
    recordSync({ hash: fingerprint(local), revision: driveInfo.revision })
    return null
  }
  return buildConflictData(driveInfo, local, remote)
}

export function restoreFromDrive(backup: BackupFile, revision: string): void {
  applyBackup(backup)
  // Fingerprint what was actually stored, which import may have normalised.
  recordSync({ hash: fingerprint(buildBackup()), revision })
  stampSyncTime()
}

// Save both sides before a destructive choice, as one archive of GOOD files (one
// per non-empty slot) that each load through the normal database upload.
export function downloadBothBackups(driveBackup: BackupFile | null): void {
  const sides = { local: buildBackup(), drive: driveBackup }
  const files: Record<string, Uint8Array> = {}
  for (const [side, backup] of Object.entries(sides))
    for (const n of [1, 2, 3, 4] as const) {
      const slot = backup?.[`slot${n}`]
      if (slot && slotHasData(slot))
        files[`${side}-slot${n}.json`] = strToU8(JSON.stringify(slot))
    }

  const url = URL.createObjectURL(
    new Blob([zipSync(files) as BlobPart], { type: 'application/zip' })
  )
  const a = document.createElement('a')
  a.href = url
  a.download = 'go-backups.zip'
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoking in the same tick can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
