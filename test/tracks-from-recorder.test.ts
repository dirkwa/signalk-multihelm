import type { TrackProvider, TracksRequest } from '@signalk/server-api/tracks'
import { describe, expect, it, vi } from 'vitest'

import { PeerHttpError } from '../src/peer-client.js'
import type { SharingPeer } from '../src/shared-data.js'
import {
  RecorderTracks,
  TRACKS_PATH,
  hasTrackApi,
  recordingProvider,
  recordsTracksHere,
  tracksQuery
} from '../src/tracks-from-recorder.js'

/** Temporal values reach the provider as objects that print as ISO 8601. */
const iso = (text: string): never => ({ toString: () => text }) as never

const SELF = 'vessels.urn:mrn:imo:mmsi:211000001'

function peer(id: string): SharingPeer {
  return { id, name: `server ${id}`, url: `http://${id}.local:3000`, token: `token-${id}` }
}

function fakeHost() {
  const state = {
    peers: [peer('b'), peer('a')],
    master: null as string | null,
    /** Per peer id: its `_providers` answer, or the error asking it throws. */
    providers: new Map<string, unknown>(),
    here: false,
    /** Per path asked of the recorder, the answer or the error. */
    answers: new Map<string, unknown>(),
    hold: null as Promise<void> | null,
    requested: [] as { peer: string; token: string; path: string }[],
    provider: null as TrackProvider | null,
    registrations: 0
  }
  const tracks = new RecorderTracks({
    peers: () => state.peers,
    masterId: () => state.master,
    get: async (to, path) => {
      state.requested.push({ peer: to.id, token: to.token, path })
      const answer = path.endsWith('/_providers')
        ? state.providers.get(to.id)
        : (state.answers.get(path) ?? { from: to.id, path })
      await (state.hold ?? Promise.resolve())
      if (answer instanceof Error) {
        throw answer
      }
      if (answer === undefined) {
        throw new PeerHttpError(404, `HTTP 404 from ${path}`)
      }
      return answer
    },
    recordsHere: () => Promise.resolve(state.here),
    selfContext: () => SELF,
    register: (provider) => {
      state.provider = provider
      state.registrations++
    },
    unregister: () => {
      state.provider = null
    },
    debug: () => undefined
  })
  return { state, tracks }
}

const RECORDS = { tracks: { isDefault: true } }

describe('tracksQuery', () => {
  it('writes the request back as the Track API query the recording server parses', () => {
    const request: TracksRequest = {
      contexts: [SELF, 'vessels.urn:mrn:imo:mmsi:244000002'] as never,
      from: iso('2026-11-30T06:00:00Z'),
      to: iso('2026-11-30T12:00:00Z'),
      bbox: [4.1, 51.8, 4.6, 52.1],
      clip: false,
      resolution: iso('PT1M'),
      maxPoints: 500,
      epsilon: 5,
      simplify: true,
      times: true,
      properties: ['navigation.speedOverGround'] as never,
      geometry: false
    }
    expect(Object.fromEntries(new URLSearchParams(tracksQuery(request, SELF, 'tracks')))).toEqual({
      provider: 'tracks',
      contexts: 'vessels.self,vessels.urn:mrn:imo:mmsi:244000002',
      from: '2026-11-30T06:00:00Z',
      to: '2026-11-30T12:00:00Z',
      bbox: '4.1,51.8,4.6,52.1',
      clip: 'false',
      resolution: 'PT1M',
      maxPoints: '500',
      epsilon: '5',
      times: 'true',
      properties: 'navigation.speedOverGround',
      geometry: 'false'
    })
  })

  it('names no context for every context within a window, `*` without one, and clips only when asked to', () => {
    const query = (request: TracksRequest) =>
      Object.fromEntries(new URLSearchParams(tracksQuery(request, SELF, 'tracks')))
    expect(
      query({ from: iso('2026-11-30T06:00:00Z'), bbox: [4.1, 51.8, 4.6, 52.1], simplify: false })
    ).toEqual({
      provider: 'tracks',
      from: '2026-11-30T06:00:00Z',
      bbox: '4.1,51.8,4.6,52.1',
      clip: 'false',
      simplify: 'false'
    })
    expect(
      query({ to: iso('2026-11-30T12:00:00Z'), bbox: [4.1, 51.8, 4.6, 52.1], clip: true })
    ).toEqual({
      provider: 'tracks',
      contexts: '*',
      to: '2026-11-30T12:00:00Z',
      bbox: '4.1,51.8,4.6,52.1',
      clip: 'true'
    })
  })
})

describe('recordingProvider', () => {
  it('takes the default provider, or the first other, but never a Multihelm serving another server', () => {
    expect(recordingProvider(RECORDS)).toBe('tracks')
    expect(
      recordingProvider({ 'signalk-multihelm': { isDefault: true }, tracks: { isDefault: false } })
    ).toBe('tracks')
    expect(recordingProvider({ tracks: { isDefault: false }, other: { isDefault: true } })).toBe(
      'other'
    )
    expect(recordingProvider({ tracks: {}, other: {} })).toBe('tracks')
    expect(recordingProvider({ 'signalk-multihelm': { isDefault: true } })).toBeNull()
    expect(recordingProvider({})).toBeNull()
    expect(recordingProvider(null)).toBeNull()
  })
})

describe('recordsTracksHere', () => {
  const app = (registered: string[]) => ({
    getFeatures: () =>
      Promise.resolve({ plugins: [{ id: 'signalk-multihelm' }, { id: 'tracks' }, { id: 'kip' }] }),
    getTrackApi: (id: string) =>
      registered.includes(id) ? Promise.resolve({}) : Promise.reject(new Error('not found'))
  })

  it('looks for a plugin other than Multihelm registered as a track provider', async () => {
    await expect(recordsTracksHere(app(['tracks', 'signalk-multihelm']))).resolves.toBe(true)
    await expect(recordsTracksHere(app(['signalk-multihelm']))).resolves.toBe(false)
    await expect(recordsTracksHere(app([]))).resolves.toBe(false)
  })
})

describe('hasTrackApi', () => {
  it('needs the whole Track API of Signal K 2.33.0', () => {
    const fn = () => undefined
    expect(
      hasTrackApi({
        getFeatures: fn,
        getTrackApi: fn,
        registerTrackApiProvider: fn,
        unregisterTrackApiProvider: fn
      })
    ).toBe(true)
    expect(hasTrackApi({ getFeatures: fn, getTrackApi: fn, registerTrackApiProvider: fn })).toBe(
      false
    )
  })
})

describe('RecorderTracks', () => {
  it("serves the master's tracks where it records them, before another server's", async () => {
    const { state, tracks } = fakeHost()
    state.master = 'b'
    state.providers.set('a', RECORDS)
    state.providers.set('b', RECORDS)
    await tracks.check()
    expect(state.registrations).toBe(1)
    const answer = await state.provider?.getTracks({ contexts: [SELF] as never })
    const path = `${TRACKS_PATH}?provider=tracks&contexts=vessels.self`
    expect(answer).toEqual({ from: 'b', path })
    expect(state.requested.at(-1)).toEqual({ peer: 'b', token: 'token-b', path })
  })

  it('serves the tracks of the first other server that records them where the master does not', async () => {
    const { state, tracks } = fakeHost()
    state.master = 'b'
    state.providers.set('b', { 'signalk-multihelm': { isDefault: true } })
    state.peers = [peer('b'), peer('d'), peer('c')]
    state.providers.set('c', RECORDS)
    state.providers.set('d', RECORDS)
    await tracks.check()
    await state.provider?.getTrackContexts({ from: iso('2026-11-30T06:00:00Z') })
    expect(state.requested.at(-1)).toMatchObject({
      peer: 'c',
      path: `${TRACKS_PATH}/contexts?provider=tracks&from=2026-11-30T06%3A00%3A00Z`
    })
  })

  it('asks only the recording provider of a server that still serves another server itself', async () => {
    const { state, tracks } = fakeHost()
    state.providers.set('a', {
      'signalk-multihelm': { isDefault: true },
      'signalk-questdb-tracks': { isDefault: false }
    })
    await tracks.check()
    await state.provider?.getTracks({ contexts: [SELF] as never })
    expect(state.requested.at(-1)?.path).toBe(
      `${TRACKS_PATH}?provider=signalk-questdb-tracks&contexts=vessels.self`
    )
  })

  it('serves none while this server records tracks itself', async () => {
    const { state, tracks } = fakeHost()
    state.providers.set('a', RECORDS)
    await tracks.check()
    expect(state.provider).not.toBeNull()
    state.here = true
    await tracks.check()
    expect(state.provider).toBeNull()
    state.here = false
    await tracks.check()
    expect(state.provider).not.toBeNull()
    expect(state.registrations).toBe(2)
  })

  it('stops once no server says it records tracks, or the one that did is gone', async () => {
    const { state, tracks } = fakeHost()
    state.providers.set('a', RECORDS)
    await tracks.check()
    state.providers.set('a', {})
    await tracks.check()
    expect(state.provider).toBeNull()
    state.providers.set('a', RECORDS)
    await tracks.check()
    state.peers = [peer('b')]
    await tracks.check()
    expect(state.provider).toBeNull()
  })

  it('keeps the server it serves while it fails to answer, not once it refuses', async () => {
    const { state, tracks } = fakeHost()
    state.providers.set('a', RECORDS)
    await tracks.check()
    state.providers.set('a', new Error('timeout after 30000 ms'))
    await tracks.check()
    expect(state.provider).not.toBeNull()
    state.providers.set('a', new PeerHttpError(503, 'HTTP 503'))
    await tracks.check()
    expect(state.provider).not.toBeNull()
    await state.provider?.getTracks({ contexts: [SELF] as never })
    expect(state.requested.at(-1)?.path).toContain('provider=tracks')
    state.providers.set('a', new PeerHttpError(401, 'HTTP 401'))
    await tracks.check()
    expect(state.provider).toBeNull()
    state.providers.set('a', RECORDS)
    await tracks.check()
    state.providers.set('a', new PeerHttpError(404, 'HTTP 404'))
    await tracks.check()
    expect(state.provider).toBeNull()
  })

  it('takes no server that does not answer for one it serves', async () => {
    const { state, tracks } = fakeHost()
    state.providers.set('a', new Error('timeout after 30000 ms'))
    await tracks.check()
    expect(state.provider).toBeNull()
  })

  it('reads one track by its id there, none where the recording server holds no such track', async () => {
    const { state, tracks } = fakeHost()
    state.providers.set('a', RECORDS)
    await tracks.check()
    const id = 'tracks:urn:mrn:imo:mmsi:211000001'
    await state.provider?.getTrack?.(id)
    expect(state.requested.at(-1)?.path).toBe(
      `${TRACKS_PATH}/tracks%3Aurn%3Amrn%3Aimo%3Ammsi%3A211000001`
    )
    state.answers.set(
      `${TRACKS_PATH}/${encodeURIComponent(id)}`,
      new PeerHttpError(404, 'HTTP 404')
    )
    await expect(state.provider?.getTrack?.(id)).resolves.toBeUndefined()
    state.answers.set(
      `${TRACKS_PATH}/${encodeURIComponent(id)}`,
      new PeerHttpError(500, 'HTTP 500')
    )
    await expect(state.provider?.getTrack?.(id)).rejects.toThrow('HTTP 500')
  })

  it('asks every server at once', async () => {
    const { state, tracks } = fakeHost()
    state.providers.set('a', RECORDS)
    let release = (): void => undefined
    state.hold = new Promise((resolve) => {
      release = resolve
    })
    const checking = tracks.check()
    await Promise.resolve()
    expect(state.requested.map((r) => r.peer).sort()).toEqual(['a', 'b'])
    release()
    await checking
    expect(state.provider).not.toBeNull()
  })

  it('runs a check asked for while one runs after it, rather than throw that one away', async () => {
    const { state, tracks } = fakeHost()
    state.providers.set('a', RECORDS)
    const asked = () => state.requested.filter((r) => r.path.endsWith('/_providers')).length
    const held = () => {
      let release = (): void => undefined
      state.hold = new Promise((resolve) => {
        release = resolve
      })
      return release
    }
    const releaseFirst = held()
    const first = tracks.check()
    const second = tracks.check()
    await Promise.resolve()
    expect(asked()).toBe(2)
    const releaseSecond = held()
    releaseFirst()
    await vi.waitFor(() => {
      expect(state.registrations).toBe(1)
    })
    expect(asked()).toBe(4)
    releaseSecond()
    await Promise.all([first, second])
    expect(state.registrations).toBe(1)
  })

  it('does not register for a check that stop() outdated', async () => {
    const { state, tracks } = fakeHost()
    state.providers.set('a', RECORDS)
    let release = (): void => undefined
    state.hold = new Promise((resolve) => {
      release = resolve
    })
    const checking = tracks.check()
    tracks.stop()
    release()
    await checking
    expect(state.registrations).toBe(0)
  })
})
