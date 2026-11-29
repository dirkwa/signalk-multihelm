/**
 * On a server that records no tracks itself, answers this server's Track API
 * from the paired server that does: the master where it records them,
 * otherwise the first other one. Which server records is where the user runs
 * the tracks plugin, on the master's list or placed, so the track is kept
 * once on the boat and every station's chartplotter shows it.
 */

import type { Context } from '@signalk/server-api'
import type {
  TrackFeature,
  TrackProvider,
  TracksRequest,
  TracksResponse
} from '@signalk/server-api/tracks'

import { PeerHttpError } from './peer-client.js'
import type { SharingPeer } from './shared-data.js'

export const TRACKS_PATH = '/signalk/v2/api/tracks'
/** The id this plugin's own track provider is registered under. */
export const OWN_PROVIDER_ID = 'signalk-multihelm'
const HTTP_BAD_REQUEST = 400
const HTTP_NOT_FOUND = 404

export interface RecorderTracksHost {
  /** The paired servers that answered lately, with their pairing token. */
  peers: () => SharingPeer[]
  masterId: () => string | null
  /** A GET on a peer's REST API, its JSON; throws `PeerHttpError` on any status but 2xx. */
  get: (peer: SharingPeer, path: string) => Promise<unknown>
  /** A plugin on this server other than Multihelm provides tracks. */
  recordsHere: () => Promise<boolean>
  selfContext: () => string
  register: (provider: TrackProvider) => void
  unregister: () => void
  debug: (msg: string) => void
}

/** The request back as the Track API query the recording server parses, its own vessel named `self`. */
export function tracksQuery(request: TracksRequest, selfContext: string): string {
  const params = new URLSearchParams()
  params.set(
    'contexts',
    request.contexts === undefined
      ? '*'
      : request.contexts.map((c) => (c === selfContext ? 'vessels.self' : c)).join(',')
  )
  if (request.from !== undefined) {
    params.set('from', request.from.toString())
  }
  if (request.to !== undefined) {
    params.set('to', request.to.toString())
  }
  if (request.duration !== undefined) {
    params.set('duration', request.duration.toString())
  }
  if (request.bbox !== undefined) {
    params.set('bbox', request.bbox.join(','))
    params.set('clip', String(request.clip !== false))
  }
  if (request.resolution !== undefined) {
    params.set('resolution', request.resolution.toString())
  }
  if (request.maxPoints !== undefined) {
    params.set('maxPoints', String(request.maxPoints))
  }
  if (request.epsilon !== undefined) {
    params.set('epsilon', String(request.epsilon))
  } else if (request.simplify !== undefined) {
    params.set('simplify', String(request.simplify))
  }
  if (request.times !== undefined) {
    params.set('times', String(request.times))
  }
  if (request.properties !== undefined && request.properties.length > 0) {
    params.set('properties', request.properties.join(','))
  }
  if (request.geometry !== undefined) {
    params.set('geometry', String(request.geometry))
  }
  return params.toString()
}

/** Whether a `_providers` answer names a track provider other than a Multihelm serving another's. */
export function recordsTracks(providers: unknown): boolean {
  return (
    typeof providers === 'object' &&
    providers !== null &&
    Object.keys(providers).some((id) => id !== OWN_PROVIDER_ID)
  )
}

/** What of the server's API tells which plugins provide tracks here. */
export interface TrackApiHere {
  getFeatures: () => Promise<{ plugins: { id: string }[] }>
  getTrackApi: (providerId: string) => Promise<unknown>
}

/** The Track API is there from Signal K 2.33.0 on. */
export function hasTrackApi(app: object): app is TrackApiHere {
  const api = app as Partial<Record<string, unknown>>
  return [
    api.getFeatures,
    api.getTrackApi,
    api.registerTrackApiProvider,
    api.unregisterTrackApiProvider
  ].every((f) => typeof f === 'function')
}

/** Whether a plugin on this server other than Multihelm is registered as a track provider. */
export async function recordsTracksHere(app: TrackApiHere): Promise<boolean> {
  const { plugins } = await app.getFeatures()
  const registered = await Promise.all(
    plugins
      .filter(({ id }) => id !== OWN_PROVIDER_ID)
      .map(({ id }) =>
        app.getTrackApi(id).then(
          () => true,
          () => false
        )
      )
  )
  return registered.includes(true)
}

/** Whether a peer's Track API answered for certain, rather than not at all. */
function answered(error: unknown): boolean {
  return error instanceof PeerHttpError
}

/** Of track ids, one the recording server cannot hold: 400 for a malformed id, 404 for none. */
function notThere(error: unknown): boolean {
  return (
    error instanceof PeerHttpError &&
    (error.status === HTTP_NOT_FOUND || error.status === HTTP_BAD_REQUEST)
  )
}

export class RecorderTracks {
  private recorder: SharingPeer | null = null
  private registered = false
  /** Only the latest check may act on its answer; stop() outdates every check in flight. */
  private latestCheck = 0
  private readonly provider: TrackProvider = {
    getTracks: (request) =>
      this.read<TracksResponse>(`?${tracksQuery(request, this.host.selfContext())}`),
    getTrackContexts: (request) =>
      this.read<Context[]>(`/contexts?${tracksQuery(request, this.host.selfContext())}`),
    getTrack: (id) =>
      this.read<TrackFeature>(`/${encodeURIComponent(id)}`).catch((error: unknown) => {
        if (notThere(error)) {
          return undefined
        }
        throw error
      })
  }

  constructor(private readonly host: RecorderTracksHost) {}

  /** Serves the tracks of the server that records them, while this one records none. */
  async check(): Promise<void> {
    const thisCheck = ++this.latestCheck
    const [here, recorder] = await Promise.all([this.host.recordsHere(), this.findRecorder()])
    if (thisCheck !== this.latestCheck) {
      return
    }
    if (here || recorder === null) {
      this.withdraw()
      return
    }
    if (recorder.id !== this.recorder?.id) {
      this.host.debug(`Multihelm: serving the tracks ${recorder.name} records`)
    }
    this.recorder = recorder
    if (!this.registered) {
      this.host.register(this.provider)
      this.registered = true
    }
  }

  stop(): void {
    this.latestCheck++
    this.withdraw()
  }

  private withdraw(): void {
    this.recorder = null
    if (this.registered) {
      this.host.unregister()
      this.registered = false
      this.host.debug('Multihelm: no longer serving the tracks of another server')
    }
  }

  /**
   * The master if it records tracks, otherwise the first other server that
   * does. One that records them now and does not answer this time stays it.
   */
  private async findRecorder(): Promise<SharingPeer | null> {
    const master = this.host.masterId()
    const peers = [...this.host.peers()].sort(
      (a, b) => Number(b.id === master) - Number(a.id === master) || a.id.localeCompare(b.id)
    )
    for (const peer of peers) {
      try {
        if (recordsTracks(await this.host.get(peer, `${TRACKS_PATH}/_providers`))) {
          return peer
        }
      } catch (error) {
        if (!answered(error) && peer.id === this.recorder?.id) {
          return peer
        }
        this.host.debug(
          `Multihelm: cannot ask ${peer.name} for its tracks: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
    return null
  }

  private async read<T>(query: string): Promise<T> {
    const recorder = this.recorder
    if (recorder === null) {
      throw new Error('no paired server records tracks')
    }
    return (await this.host.get(recorder, `${TRACKS_PATH}${query}`)) as T
  }
}
