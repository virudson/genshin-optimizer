import { Alert, Snackbar } from '@mui/material'
import type { ReactNode } from 'react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react'
import { ConflictModal } from './ConflictModal'
import type { ConflictData } from './driveApi'
import {
  checkRestore,
  downloadBothBackups,
  ensureFreshToken,
  getCachedDriveEmail,
  getDriveEmail,
  getLastSyncTime,
  isSignedIn,
  onAuthChange,
  reconcile,
  restoreFromDrive,
  signIn,
  signOut,
  uploadToDrive,
} from './driveApi'

type Status = 'idle' | 'loading' | 'success' | 'error'

export type DriveSyncContextValue = {
  signedIn: boolean
  status: Status
  lastSync: Date | null
  email: string
  signIn: () => Promise<void>
  signOut: () => void
  backupNow: () => Promise<void>
  restoreNow: () => Promise<void>
  // Changes whenever a sync may have altered what counts as backed up.
  syncVersion: number
  // Drive is known to hold different data that the user hasn't resolved yet.
  differsFromDrive: boolean
  ensureFreshSession: () => Promise<void>
}

const DriveSyncContext = createContext<DriveSyncContextValue | null>(null)

export function useDriveSync(): DriveSyncContextValue {
  const ctx = useContext(DriveSyncContext)
  if (!ctx)
    throw new Error('useDriveSync must be used within a DriveSyncProvider')
  return ctx
}

/**
 * App-wide Google Drive sync state. Mount once near the app root so the conflict
 * modal and status can surface on any page, not only while the settings card is
 * mounted. The only automatic step is one reconciliation per sign-in or page
 * load; everything after is manual — Backup uploads and Restore pulls, both
 * prompting when the other side would lose data. There is no auto-sync loop.
 */
export function DriveSyncProvider({ children }: { children: ReactNode }) {
  const [signedIn, setSignedIn] = useState(isSignedIn())
  const [status, setStatus] = useState<Status>('idle')
  const [message, setMessage] = useState('')
  const [severity, setSeverity] = useState<'success' | 'error'>('success')
  const [conflict, setConflict] = useState<ConflictData | null>(null)
  // Hydrate from the persisted sync time so a refresh shows "synced" right away
  // instead of flashing "not synced" until initialSync resolves.
  const [lastSync, setLastSync] = useState<Date | null>(() =>
    isSignedIn() ? getLastSyncTime() : null
  )
  const [email, setEmail] = useState(() =>
    isSignedIn() ? getCachedDriveEmail() : ''
  )
  const [initialCheckDone, setInitialCheckDone] = useState(false)

  const [syncVersion, setSyncVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [differsFromDrive, setDiffersFromDrive] = useState(false)

  const showConflict = useCallback((data: ConflictData) => {
    setDiffersFromDrive(true)
    setConflict(data)
  }, [])

  // driveApi owns auth; mirror its state instead of re-deriving it in every
  // handler. Any token mint or clear (incl. a failed silent refresh) flips this.
  useEffect(
    () =>
      onAuthChange(() => {
        setSignedIn(isSignedIn())
        // Reconcile again after the next sign-in, however this one ended.
        if (!isSignedIn()) setInitialCheckDone(false)
      }),
    []
  )

  // Fetch the connected account's email for display.
  useEffect(() => {
    if (!signedIn) {
      setEmail('')
      return
    }
    let cancelled = false
    getDriveEmail().then((e) => {
      if (!cancelled) setEmail(e)
    })
    return () => {
      cancelled = true
    }
  }, [signedIn])

  useEffect(() => {
    if (status === 'success' || status === 'error') setSeverity(status)
  }, [status])

  // Once per sign-in or page load: reconcile with Drive. Prompts only when the
  // user has to choose; otherwise seeds, restores into an empty DB, or waits.
  useEffect(() => {
    if (!signedIn || initialCheckDone) return
    setInitialCheckDone(true)

    async function initialCheck() {
      // Holds the same lock as the buttons, so they can't race this upload.
      setBusy(true)
      setStatus('loading')
      try {
        const result = await reconcile()
        if (result.type === 'restored') {
          window.location.reload()
          return
        }
        if (result.type === 'conflict') showConflict(result.data)
        else setDiffersFromDrive(false)
        setStatus('idle')
      } catch (e: any) {
        setStatus('error')
        setMessage(e.message)
      } finally {
        setBusy(false)
        setLastSync(getLastSyncTime())
        setSyncVersion((v) => v + 1)
      }
    }

    initialCheck()
  }, [signedIn, initialCheckDone, showConflict])

  // Shared handling for user actions: one at a time, errors in the snackbar.
  async function run(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setStatus('loading')
    try {
      await fn()
      setStatus((s) => (s === 'loading' ? 'idle' : s))
    } catch (e: any) {
      setStatus('error')
      setMessage(e.message)
    } finally {
      setBusy(false)
      setLastSync(getLastSyncTime())
      setSyncVersion((v) => v + 1)
    }
  }

  function handleSignIn() {
    return run(() => signIn())
  }

  // Stable identity: the settings card re-subscribes whenever this changes.
  const ensureFreshSession = useCallback(async () => {
    if (!isSignedIn()) return
    try {
      await ensureFreshToken()
    } catch {
      setStatus('error')
      setMessage('Google Drive session expired — please sign in again')
    }
  }, [])

  function handleSignOut() {
    setLastSync(null)
    setConflict(null)
    setDiffersFromDrive(false)
    signOut().catch(() => {
      setStatus('error')
      setMessage(
        'Signed out here, but Google access could not be revoked. Remove it from your Google Account.'
      )
    })
  }

  function done(text: string) {
    setConflict(null)
    setDiffersFromDrive(false)
    setStatus('success')
    setMessage(text)
  }

  function handleBackupNow() {
    return run(async () => {
      const found = await uploadToDrive()
      if (found) showConflict(found)
      else done('Saved to Google Drive')
    })
  }

  function handleRestoreNow() {
    return run(async () => {
      const found = await checkRestore()
      if (found) showConflict(found)
      else done('Already in sync with Google Drive')
    })
  }

  function handleUseDrive() {
    if (!conflict?.driveBackup) return
    const { driveBackup, driveInfo } = conflict
    return run(async () => {
      restoreFromDrive(driveBackup, driveInfo.revision)
      done('Restored from Google Drive — reloading...')
      // At once: the in-memory DB is stale and must not write over the restore.
      window.location.reload()
    })
  }

  function handleUseLocal() {
    return run(async () => {
      const newer = await uploadToDrive({
        expectedRevision: conflict?.driveInfo.revision,
      })
      if (newer) showConflict(newer)
      else done('Local data saved to Google Drive')
    })
  }

  function handleDownloadBackups() {
    return run(async () => downloadBothBackups(conflict?.driveBackup ?? null))
  }

  const value: DriveSyncContextValue = {
    signedIn,
    status,
    lastSync,
    email,
    signIn: handleSignIn,
    signOut: handleSignOut,
    backupNow: handleBackupNow,
    restoreNow: handleRestoreNow,
    syncVersion,
    differsFromDrive,
    ensureFreshSession,
  }

  return (
    <DriveSyncContext.Provider value={value}>
      {children}

      <ConflictModal
        open={!!conflict}
        data={conflict}
        busy={busy}
        onCancel={() => setConflict(null)}
        onUseDrive={handleUseDrive}
        onUseLocal={handleUseLocal}
        onDownloadBackups={handleDownloadBackups}
      />

      <Snackbar
        open={status === 'success' || status === 'error'}
        autoHideDuration={4000}
        onClose={() => setStatus('idle')}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
      >
        <Alert
          severity={severity}
          variant="filled"
          onClose={() => setStatus('idle')}
          sx={{
            fontSize: '1rem',
            alignItems: 'center',
            '& .MuiAlert-icon': { fontSize: 26 },
          }}
        >
          {message}
        </Alert>
      </Snackbar>
    </DriveSyncContext.Provider>
  )
}
