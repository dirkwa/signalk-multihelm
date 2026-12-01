/**
 * The plugins and webapps installed on each server, so the settings can show
 * what the other servers of the boat have and this one lacks: a fresh
 * install knows none of the apps set up elsewhere. Only package names,
 * versions and whether a plugin is on travel between servers.
 */

import {
  callPeer,
  callServer,
  PeerHttpError,
  ROUTE_PREFIX,
  type PeerAddress
} from './peer-client.js'
import { withoutAccess } from './own-access.js'
import type { OwnAccessState } from './status.js'

export const INSTALLED_ROUTE = '/installed'
const HTTP_NOT_FOUND = 404
/** A server's list is read again at most this often. */
const LIST_MAX_AGE_MS = 60_000

export interface InstalledApp {
  /** The npm package name. */
  name: string
  version: string
  /** The name the user knows it by. */
  title: string
  plugin: boolean
  webapp: boolean
  /** Whether the plugin is on; null for a webapp alone. */
  enabled: boolean | null
  /**
   * For a plugin, its settings for a boat with several servers: those of its
   * configuration named `multihelm…` that are true or false, empty when it
   * has none. Older Multihelm versions leave it out.
   */
  multihelm?: Record<string, boolean>
}

const MULTIHELM_SETTING = /^multihelm[A-Za-z0-9]{1,60}$/

function multihelmSettings(configuration: unknown): Record<string, boolean> {
  return isPlainObject(configuration)
    ? Object.fromEntries(
        Object.entries(configuration).filter(
          (entry): entry is [string, boolean] =>
            MULTIHELM_SETTING.test(entry[0]) && typeof entry[1] === 'boolean'
        )
      )
    : {}
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** One entry per package from the answers of `/skServer/plugins` and `/skServer/webapps`. */
export function installedApps(plugins: unknown, webapps: unknown): InstalledApp[] {
  const apps = new Map<string, InstalledApp>()
  for (const p of Array.isArray(plugins) ? plugins : []) {
    if (!isPlainObject(p) || text(p.packageName) === '') {
      continue
    }
    const data = isPlainObject(p.data) ? p.data : {}
    apps.set(text(p.packageName), {
      name: text(p.packageName),
      version: text(p.version),
      title: text(p.name) || text(p.packageName),
      plugin: true,
      webapp: false,
      enabled: data.enabled === true,
      multihelm: multihelmSettings(data.configuration)
    })
  }
  for (const w of Array.isArray(webapps) ? webapps : []) {
    if (!isPlainObject(w) || text(w.name) === '') {
      continue
    }
    const known = apps.get(text(w.name))
    if (known) {
      known.webapp = true
      continue
    }
    const signalk = isPlainObject(w.signalk) ? w.signalk : {}
    apps.set(text(w.name), {
      name: text(w.name),
      version: text(w.version),
      title: text(signalk.displayName) || text(w.name),
      plugin: false,
      webapp: true,
      enabled: null
    })
  }
  return [...apps.values()].sort((a, b) => a.name.localeCompare(b.name))
}

const PACKAGE_NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/

/**
 * An npm package name, scoped or not. A name becomes a path on this server
 * when it is installed, so no segment may be empty, `.` or `..`.
 */
export function isPackageName(name: string): boolean {
  return name.length <= 214 && PACKAGE_NAME.test(name)
}

/** A plain version, as the App Store installs it: no range, alias or URL. */
export function isVersion(version: string): boolean {
  return version.length <= 256 && SEMVER.test(version)
}

/** A list of apps as a peer sends it; what does not fit is left out. */
export function parseInstalled(raw: unknown): InstalledApp[] {
  const list = isPlainObject(raw) && Array.isArray(raw.apps) ? raw.apps : []
  return list.filter(
    (a): a is InstalledApp =>
      isPlainObject(a) &&
      typeof a.name === 'string' &&
      isPackageName(a.name) &&
      typeof a.version === 'string' &&
      isVersion(a.version) &&
      typeof a.title === 'string' &&
      typeof a.plugin === 'boolean' &&
      typeof a.webapp === 'boolean' &&
      (typeof a.enabled === 'boolean' || a.enabled === null) &&
      (a.multihelm === undefined ||
        (isPlainObject(a.multihelm) &&
          Object.entries(a.multihelm).every(
            ([key, value]) => MULTIHELM_SETTING.test(key) && typeof value === 'boolean'
          )))
  )
}

export interface LocalAppsHost {
  /** This server's admin token on itself: the plugin list is admin-only. */
  token: () => Promise<string | null>
  ownUrl: () => string
}

/** This server's own apps, read through its REST API and kept for a minute. */
export class LocalApps {
  private cached: { at: number; apps: InstalledApp[] } | null = null
  private reading: Promise<InstalledApp[] | null> | null = null

  constructor(private readonly host: LocalAppsHost) {}

  /** Null while this server's admin access waits for approval. */
  list(now = Date.now()): Promise<InstalledApp[] | null> {
    if (this.cached && now - this.cached.at < LIST_MAX_AGE_MS) {
      return Promise.resolve(this.cached.apps)
    }
    this.reading ??= this.read(now).finally(() => {
      this.reading = null
    })
    return this.reading
  }

  private async read(now: number): Promise<InstalledApp[] | null> {
    const token = await this.host.token()
    if (token === null) {
      return null
    }
    const base = this.host.ownUrl()
    const [plugins, webapps] = await Promise.all([
      callServer('GET', `${base}/skServer/plugins`, token),
      callServer('GET', `${base}/skServer/webapps`, token)
    ])
    const apps = installedApps(plugins, webapps)
    this.cached = { at: now, apps }
    return apps
  }
}

/** What keeps a server's Multihelm from its admin access there, so it cannot read its apps. */
export type NoAccess = NonNullable<OwnAccessState>

export interface ServerApps {
  /** The server's id; older versions of this report leave it out. */
  id?: string
  name: string
  /** Null when the server could not say, with the reason in `error`. */
  apps: InstalledApp[] | null
  error?: string
  /** Set when it could not say for want of its admin access there. */
  access?: NoAccess
}

export interface AppElsewhere {
  name: string
  title: string
  plugin: boolean
  webapp: boolean
  /** Each server that has it, with its version there. */
  servers: { name: string; version: string }[]
}

export interface AppsReport {
  /** Null while this server cannot read its own list. */
  here: string | null
  /** On another server, not on this one. */
  missing: AppElsewhere[]
  /** On this server at `version`, on another at a different one. */
  versions: (AppElsewhere & { version: string })[]
  /** A plugin on here and on another server, off here and on there. */
  disabled: AppElsewhere[]
  /** The packages the user set aside on this server. */
  hidden: string[]
  /** The servers whose list could not be read. */
  unreadable: { name: string; error: string }[]
  /** Every server's list by id, this one's first; null where it could not be read, with why. */
  servers?: ({ id: string } & Pick<ServerApps, 'apps' | 'error' | 'access'>)[]
}

export function compareApps(
  local: InstalledApp[] | null,
  servers: ServerApps[],
  hidden: readonly string[],
  hereError: string | null = null
): AppsReport {
  const mine = new Map((local ?? []).map((a) => [a.name, a]))
  const elsewhere = new Map<string, { app: InstalledApp; servers: ServerApps[] }>()
  for (const server of servers) {
    for (const app of server.apps ?? []) {
      const entry = elsewhere.get(app.name) ?? { app, servers: [] }
      entry.servers.push(server)
      elsewhere.set(app.name, entry)
    }
  }
  const report: AppsReport = {
    here: local ? null : (hereError ?? 'this server cannot read its own apps yet'),
    missing: [],
    versions: [],
    disabled: [],
    hidden: [...hidden].sort((a, b) => a.localeCompare(b)),
    unreadable: servers
      .filter((s) => s.apps === null)
      .map((s) => ({ name: s.name, error: s.error ?? 'no answer' }))
  }
  if (!local) {
    return report
  }
  const skip = new Set(hidden)
  for (const [name, { app, servers: on }] of [...elsewhere].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    if (skip.has(name)) {
      continue
    }
    const versionOn = (s: ServerApps): string => s.apps?.find((a) => a.name === name)?.version ?? ''
    const entry = (only: ServerApps[]): AppElsewhere => ({
      name,
      title: app.title,
      plugin: app.plugin,
      webapp: app.webapp,
      servers: only.map((s) => ({ name: s.name, version: versionOn(s) }))
    })
    const here = mine.get(name)
    if (!here) {
      report.missing.push(entry(on))
      continue
    }
    const otherVersion = on.filter((s) => versionOn(s) !== here.version)
    if (otherVersion.length > 0) {
      report.versions.push({ ...entry(otherVersion), version: here.version })
    }
    if (here.enabled === false) {
      const enabledThere = on.filter((s) => s.apps?.find((a) => a.name === name)?.enabled === true)
      if (enabledThere.length > 0) {
        report.disabled.push(entry(enabledThere))
      }
    }
  }
  return report
}

const TEXT_MAX = 300

function short(value: unknown): value is string {
  return typeof value === 'string' && value.length <= TEXT_MAX
}

function answerOf(body: string): Record<string, unknown> {
  try {
    const raw: unknown = JSON.parse(body)
    return isPlainObject(raw) ? raw : {}
  } catch {
    return {}
  }
}

/** The answer of a server that cannot read its own apps: what keeps it from its admin access. */
export function parseNoAccess(body: string): NoAccess | null {
  const { access } = answerOf(body)
  if (!isPlainObject(access)) {
    return null
  }
  switch (access.state) {
    case 'waiting-approval':
      return short(access.request) ? { state: 'waiting-approval', request: access.request } : null
    case 'denied':
      return { state: 'denied' }
    case 'failing':
      return short(access.error) ? { state: 'failing', error: access.error } : null
    default:
      return null
  }
}

function noAccessText(access: NoAccess): string {
  switch (access.state) {
    case 'waiting-approval':
      return `its admin access to itself waits for approval there, under Security -> Access Requests (${access.request})`
    case 'denied':
      return "its admin access to itself was denied there; ask for it again in Multihelm's console there"
    case 'failing':
      return `it cannot ask itself for admin access: ${access.error}`
  }
}

/** A peer's apps; a peer with an older Multihelm has no such route. */
export async function peerApps(
  peer: PeerAddress & { id: string; name: string; token: string }
): Promise<ServerApps> {
  try {
    const raw = await callPeer('GET', peer, `${ROUTE_PREFIX}${INSTALLED_ROUTE}`, peer.token)
    return { id: peer.id, name: peer.name, apps: parseInstalled(raw) }
  } catch (error) {
    const unread = { id: peer.id, name: peer.name, apps: null }
    if (!(error instanceof PeerHttpError)) {
      return { ...unread, error: error instanceof Error ? error.message : String(error) }
    }
    if (error.status === HTTP_NOT_FOUND) {
      return { ...unread, error: 'it runs an older Multihelm' }
    }
    const access = parseNoAccess(error.body)
    if (access) {
      return { ...unread, error: noAccessText(access), access }
    }
    const said = answerOf(error.body).error
    return { ...unread, error: short(said) ? said : error.message }
  }
}

/** Why a server's list could not be read, as the report gives it: only what is known. */
function why(
  error?: string | null,
  access?: NoAccess | null
): Pick<ServerApps, 'error' | 'access'> {
  return { ...(error ? { error } : {}), ...(access ? { access } : {}) }
}

export interface AppsOverviewHost {
  local: LocalApps
  serverId: string
  /** The paired servers answering now. */
  peers: () => (PeerAddress & { id: string; name: string; token: string })[]
  hidden: () => string[]
  saveHidden: (names: string[]) => void
  /** What keeps Multihelm from its admin access on this server, which it reads its apps with. */
  ownAccess: () => OwnAccessState
}

/** What the settings show of the apps on the other servers. */
export class AppsOverview {
  constructor(private readonly host: AppsOverviewHost) {}

  async report(): Promise<AppsReport> {
    const [servers, here] = await Promise.all([
      Promise.all(this.host.peers().map((p) => peerApps(p))),
      this.host.local.list().then(
        (apps) => ({ apps, error: null }),
        (error: unknown) => ({
          apps: null,
          error: error instanceof Error ? error.message : String(error)
        })
      )
    ])
    const access = here.apps === null && here.error === null ? this.host.ownAccess() : null
    const hereError = here.error ?? (access ? withoutAccess(access) : null)
    return {
      ...compareApps(here.apps, servers, this.host.hidden(), hereError),
      servers: [
        { id: this.host.serverId, apps: here.apps, ...why(hereError, access) },
        ...servers.map((s) => ({ id: s.id ?? '', apps: s.apps, ...why(s.error, s.access) }))
      ]
    }
  }

  setHidden(name: string, hidden: boolean): void {
    const names = new Set(this.host.hidden())
    if (hidden) {
      names.add(name)
    } else {
      names.delete(name)
    }
    this.host.saveHidden([...names])
  }
}
