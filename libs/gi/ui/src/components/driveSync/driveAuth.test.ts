import { MemoryStorage } from './memoryStorage'

// Only the sign-out marker hook is needed; skip loading the whole GI database.
const clearSyncMarkers = vi.hoisted(() => vi.fn())
vi.mock('./driveLocalDb', () => ({ clearSyncMarkers }))

const NOW = new Date('2026-01-01T00:00:00Z')
const ONE_HOUR_S = 3600

// Fake GSI: the script "loads" asynchronously and only then defines
// window.google. Token requests are answered by the test via `tokenConfigs`.
function stubGoogle({ scriptFails = false } = {}) {
  const tokenConfigs: any[] = []
  const revoke = vi.fn()
  const window: { google?: unknown } = {}
  const appendChild = vi.fn((script: any) =>
    queueMicrotask(() => {
      if (scriptFails) return script.onerror()
      window.google = {
        accounts: {
          oauth2: {
            revoke,
            initTokenClient: (config: any) => ({
              requestAccessToken: () => tokenConfigs.push(config),
            }),
          },
        },
      }
      script.onload()
    })
  )
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', {
    createElement: () => ({ remove: () => {} }),
    head: { appendChild },
  })
  return { tokenConfigs, revoke, appendChild }
}

const loadAuth = () => import('./driveAuth')

function storeToken(expiresInMs = ONE_HOUR_S * 1000) {
  localStorage.setItem('drive_access_token', 'stored-token')
  localStorage.setItem('drive_token_expiry', String(Date.now() + expiresInMs))
}

async function nextTokenRequest(tokenConfigs: any[]) {
  await vi.waitFor(() => expect(tokenConfigs.length).toBeGreaterThan(0))
  return tokenConfigs[0]
}

beforeEach(() => {
  vi.resetModules()
  clearSyncMarkers.mockReset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.stubGlobal('localStorage', new MemoryStorage())
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('signIn', () => {
  it('stores the granted token', async () => {
    const google = stubGoogle()
    const auth = await loadAuth()
    const done = auth.signIn()
    const config = await nextTokenRequest(google.tokenConfigs)
    config.callback({ access_token: 'new-token', expires_in: ONE_HOUR_S })
    await done
    expect(localStorage.getItem('drive_access_token')).toBe('new-token')
  })

  it('rejects when Google returns an error', async () => {
    const google = stubGoogle()
    const auth = await loadAuth()
    const done = auth.signIn()
    const config = await nextTokenRequest(google.tokenConfigs)
    config.callback({ error: 'access_denied' })
    await expect(done).rejects.toThrow('access_denied')
  })

  it('rejects instead of hanging when the popup is blocked', async () => {
    const google = stubGoogle()
    const auth = await loadAuth()
    const done = auth.signIn(true)
    const config = await nextTokenRequest(google.tokenConfigs)
    config.error_callback({ type: 'popup_failed_to_open' })
    await expect(done).rejects.toThrow('popup_failed_to_open')
  })

  it('retries loading the script after a failed load', async () => {
    const google = stubGoogle({ scriptFails: true })
    const auth = await loadAuth()
    await auth.signIn().catch(() => {})
    await auth.signIn().catch(() => {})
    expect(google.appendChild).toHaveBeenCalledTimes(2)
  })
})

describe('signOut', () => {
  it('revokes the token even when the script was never loaded', async () => {
    storeToken()
    const google = stubGoogle()
    const auth = await loadAuth()
    await auth.signOut()
    expect(google.revoke).toHaveBeenCalledWith('stored-token')
  })

  it('reports signed out', async () => {
    storeToken()
    stubGoogle()
    const auth = await loadAuth()
    await auth.signOut()
    expect(auth.isSignedIn()).toBe(false)
  })

  it('clears the sync markers', async () => {
    stubGoogle()
    const auth = await loadAuth()
    await auth.signOut()
    expect(clearSyncMarkers).toHaveBeenCalledTimes(1)
  })

  it('does not load the script when there is no token', async () => {
    const google = stubGoogle()
    const auth = await loadAuth()
    await auth.signOut()
    expect(google.appendChild).not.toHaveBeenCalled()
  })

  it('ignores a token callback that arrives afterwards', async () => {
    const google = stubGoogle()
    const auth = await loadAuth()
    const done = auth.signIn()
    const config = await nextTokenRequest(google.tokenConfigs)
    await auth.signOut()
    config.callback({ access_token: 'late-token', expires_in: ONE_HOUR_S })
    await expect(done).rejects.toThrow('Signed out')
    expect(localStorage.getItem('drive_access_token')).toBeNull()
  })

  it('ignores a sign-in still waiting for the script', async () => {
    const google = stubGoogle()
    const auth = await loadAuth()
    const done = auth.signIn()
    await auth.signOut()
    const config = await nextTokenRequest(google.tokenConfigs)
    config.callback({ access_token: 'late-token' })
    await expect(done).rejects.toThrow('Signed out')
    expect(auth.isSignedIn()).toBe(false)
  })
})

describe('ensureFreshToken', () => {
  it('does not refresh a token that is still valid', async () => {
    storeToken()
    const google = stubGoogle()
    const auth = await loadAuth()
    await auth.ensureFreshToken()
    expect(google.appendChild).not.toHaveBeenCalled()
  })

  it('signs out when an expiring token cannot be renewed', async () => {
    storeToken(30_000) // inside the 60 s refresh buffer
    const google = stubGoogle()
    const auth = await loadAuth()
    const done = auth.ensureFreshToken()
    const config = await nextTokenRequest(google.tokenConfigs)
    config.error_callback({ type: 'popup_closed' })
    await expect(done).rejects.toThrow('popup_closed')
    expect(auth.isSignedIn()).toBe(false)
  })
})

describe('driveRequest', () => {
  it('retries a 401 with the refreshed token', async () => {
    storeToken()
    const google = stubGoogle()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response('ok'))
    vi.stubGlobal('fetch', fetchMock)
    const auth = await loadAuth()
    const done = auth.driveRequest('https://example.test')
    const config = await nextTokenRequest(google.tokenConfigs)
    config.callback({ access_token: 'new-token', expires_in: ONE_HOUR_S })
    await done
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe(
      'Bearer new-token'
    )
  })

  it('shares one refresh between concurrent 401s', async () => {
    storeToken()
    const google = stubGoogle()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, options: any) => {
        const stale = options.headers.Authorization.endsWith('stored-token')
        return new Response(null, { status: stale ? 401 : 200 })
      })
    )
    const auth = await loadAuth()
    const done = Promise.all([
      auth.driveRequest('https://example.test/a'),
      auth.driveRequest('https://example.test/b'),
    ])
    const config = await nextTokenRequest(google.tokenConfigs)
    config.callback({ access_token: 'new-token', expires_in: ONE_HOUR_S })
    await done
    expect(google.tokenConfigs).toHaveLength(1)
  })
})

describe('getDriveEmail', () => {
  it('falls back to the cached email when the request fails', async () => {
    storeToken()
    localStorage.setItem('drive_email', 'cached@example.test')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const auth = await loadAuth()
    expect(await auth.getDriveEmail()).toBe('cached@example.test')
  })
})
