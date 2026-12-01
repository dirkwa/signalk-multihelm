import {
  accessRequestsUrl,
  ago,
  compareVersions,
  newestVersion,
  peerName,
  roleNotice,
  versionText,
  type Notice
} from '../configpanel/view.js'
import { ConfigSchema } from '../config.js'
import type { AppOrder, OrdersState } from '../app-orders.js'
import type { InstalledApp, ServerApps } from '../installed-apps.js'
import type { Placement } from '../placement.js'
import type { PlanSettings, ServerPlan } from '../plan.js'
import type { Status } from '../status.js'

export type ServerState = 'online' | 'offline' | 'waiting-approval' | 'needs-pairing'

export interface ServerColumn {
  id: string
  name: string
  /** The server this console is served by. */
  here: boolean
  master: boolean
  /** The boat's choice of master names it; it may not have taken over yet. */
  chosen: boolean
  /** It follows the boat's choice of master, so the console can make it the master. */
  choosable: boolean
  state: ServerState
  versions: string
  /** The Multihelm version it runs, when it says. */
  multihelm?: string
  lastSeen?: number
  /** Paired with this server, but this server is not paired with it. */
  oneWay: boolean
  /** The address this server pairs with it at, for a server it pairs with. */
  url?: string
  /** Where this server can pair with a one-way server, when it is announced on the network. */
  pairUrl?: string
}

export interface InstalledPlugin {
  id: string
  name: string
  enabled: boolean
}

export interface Attention extends Notice {
  link?: { href: string; text: string }
  /** Offers to ask for Multihelm's admin access on this server again. */
  askAgain?: true
}

export const SETTINGS_URL = '/admin/#/serverConfiguration/plugins/signalk-multihelm'
const OWN_ACCESS_URL = '/admin/#/security/access/requests'

/** This server first, then the servers it pairs with, then those that only pair with it. */
export function serverColumns(status: Status): ServerColumn[] {
  const chosen = status.masterChoice?.serverId ?? ''
  const isChosen = (id: string): boolean => chosen !== '' && chosen === id
  const follows = new Set(status.followsChoice ?? [])
  const here: ServerColumn = {
    id: status.serverId ?? '',
    name: status.name,
    here: true,
    master: status.role === 'master',
    chosen: isChosen(status.serverId ?? ''),
    choosable: status.followsChoice !== undefined,
    state: 'online',
    versions: versionText(status),
    oneWay: false
  }
  const peers = status.peers.map((peer): ServerColumn => ({
    id: peer.id,
    name: peerName(peer, status.discovered),
    here: false,
    master: status.master !== null && status.master.id === peer.id,
    chosen: isChosen(peer.id),
    choosable: follows.has(peer.id),
    state: peer.state === 'paired' ? (peer.online === true ? 'online' : 'offline') : peer.state,
    versions: versionText(peer),
    url: peer.url,
    ...(peer.multihelm === undefined ? {} : { multihelm: peer.multihelm }),
    ...(peer.lastSeen === undefined ? {} : { lastSeen: peer.lastSeen }),
    oneWay: false
  }))
  const known = new Set([here.id, ...peers.map((p) => p.id)])
  const pairedBy = status.pairedBy
    .filter((server) => !known.has(server.id))
    .map((server): ServerColumn => ({
      id: server.id,
      name: server.name,
      here: false,
      master: false,
      chosen: isChosen(server.id),
      choosable: follows.has(server.id),
      state: server.online ? 'online' : 'offline',
      versions: versionText(server),
      lastSeen: server.lastSeen,
      oneWay: true,
      ...pairingAddress(server.name, status.discovered)
    }))
  return [here, ...peers, ...pairedBy]
}

/** A server that follows the choice and is not the one chosen; the master too, while another is chosen. */
export function offersMaster(column: ServerColumn, columns: ServerColumn[]): boolean {
  return column.choosable && !column.chosen && (!column.master || columns.some((c) => c.chosen))
}

function pairingAddress(name: string, discovered: Status['discovered']): { pairUrl?: string } {
  const found = discovered.find(
    (server) => server.name.toLowerCase() === name.toLowerCase() && server.answers !== false
  )
  return found === undefined ? {} : { pairUrl: found.url }
}

const PLAN_VERSION = [0, 10, 0]

function knowsPlan(version: string): boolean {
  return atLeast(version, PLAN_VERSION)
}

function atLeast(version: string, least: readonly number[]): boolean {
  const parts = version.split(/[.+-]/, 3).map(Number)
  for (const [i, wanted] of least.entries()) {
    const part = parts[i] ?? 0
    if (Number.isNaN(part) || part !== wanted) {
      return !Number.isNaN(part) && part > wanted
    }
  }
  return true
}

/** What a card says when the console cannot change that server's settings. */
export function settingsNote(column: ServerColumn, planned = false): string {
  if (column.oneWay) {
    const goal = planned ? 'To keep both in step' : 'To see and change its settings here'
    return column.pairUrl === undefined
      ? `${goal}, pair this server with ${column.name} too: in Settings, under "Pair with another server", enter its address.`
      : `${goal}, pair this server with ${column.name} too. ${column.name} then asks for your approval.`
  }
  return column.multihelm !== undefined && knowsPlan(column.multihelm)
    ? 'Its settings show here once it has answered this server.'
    : `To change its settings here, update Multihelm on ${column.name} to ${PLAN_VERSION.join('.')} or later.`
}

/** From `/skServer/plugins`; entries without an id are left out. */
export function installedPlugins(raw: unknown): InstalledPlugin[] {
  if (!Array.isArray(raw)) {
    return []
  }
  return raw
    .filter(
      (p): p is { id: string; name?: unknown; data?: { enabled?: unknown } } =>
        typeof p === 'object' && p !== null && typeof (p as { id?: unknown }).id === 'string'
    )
    .map((p) => ({
      id: p.id,
      name: typeof p.name === 'string' && p.name !== '' ? p.name : p.id,
      enabled: p.data?.enabled === true
    }))
}

export interface PluginChoice {
  id: string
  name: string
  installed: boolean
}

/** The plugins a list can hold, by name: those installed here but Multihelm, then those listed but not installed. */
export function pluginChoices(installed: InstalledPlugin[], listed: string[]): PluginChoice[] {
  const here = installed
    .filter((p) => p.id !== MULTIHELM_ID)
    .map((p) => ({ id: p.id, name: p.name, installed: true }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const missing = listed
    .filter((id) => !installed.some((p) => p.id === id))
    .sort()
    .map((id) => ({ id, name: id, installed: false }))
  return [...here, ...missing]
}

const MULTIHELM_ID = 'signalk-multihelm'

/** What was saved from the console, and the status read made right after the save. */
export interface Saved<T> {
  value: T
  read: number
}

export interface SavedEdits {
  'master-plugins'?: Saved<string[]>
  'shared-plugins'?: Saved<string[]>
  placement?: Saved<Placement>
}

/**
 * What to show: the value saved here until a status read made after the
 * save has come in; a failed read leaves it, and an older read cannot
 * replace a later save, as only a newer read number does.
 */
export function shownAfterSave<T>(fromStatus: T, statusRead: number, saved?: Saved<T>): T {
  return saved !== undefined && statusRead < saved.read ? saved.value : fromStatus
}

/**
 * Where each placed plugin runs now, as this server sees it: on the first
 * server of its list that is online. Servers this one does not know are
 * passed over.
 */
export function placedOn(placement: Placement, columns: ServerColumn[]): Map<string, string[]> {
  const on = new Map<string, string[]>()
  for (const [id, order] of Object.entries(placement)) {
    const host = order.find((server) =>
      columns.some((c) => c.id === server && c.state === 'online')
    )
    if (host !== undefined) {
      on.set(host, [...(on.get(host) ?? []), id])
    }
  }
  return on
}

export function unseenServerName(id: string): string {
  return `a server not seen (${id.slice(0, 8)})`
}

/** A placement's servers by name, in order. */
export function orderText(order: readonly string[], columns: ServerColumn[]): string {
  return order
    .map((id) => columns.find((c) => c.id === id)?.name ?? unseenServerName(id))
    .join(', then ')
}

export function pluginName(id: string, installed: InstalledPlugin[]): string {
  return installed.find((p) => p.id === id)?.name ?? id
}

const OWN_DATASETS: ReadonlyMap<string, string> = new Map([
  ['signalk-multihelm/plan', "Each server's settings"],
  ['signalk-multihelm/master', "The boat's choice of master"],
  ['signalk-multihelm/settings', 'The plugins that run on the master only'],
  ['signalk-multihelm/shared-plugins', 'The plugins with the same settings on every server'],
  ['signalk-multihelm/plugin-config', 'The settings of those plugins'],
  ['signalk-multihelm/placement', 'The servers chosen to run a plugin'],
  ['signalk-multihelm/app-orders', 'Apps to install or remove, and restarts'],
  ['signalk-multihelm/resources', 'Routes, waypoints, regions and notes']
])
const OWN_ORDER = [...OWN_DATASETS.keys()]

export interface DatasetLabel {
  id: string
  name: string
  /** The dataset's own name, under the plugin that registered it. */
  detail?: string
}

/** The datasets kept in step, by name: Multihelm's own as the console lists them, then the plugins'. */
export function keptInStep(ids: string[], installed: InstalledPlugin[]): DatasetLabel[] {
  const own = ids
    .flatMap((id): DatasetLabel[] => {
      const name = OWN_DATASETS.get(id)
      return name === undefined ? [] : [{ id, name }]
    })
    .sort((a, b) => OWN_ORDER.indexOf(a.id) - OWN_ORDER.indexOf(b.id))
  const others = ids
    .filter((id) => !OWN_DATASETS.has(id))
    .map((id): DatasetLabel => {
      const slash = id.indexOf('/')
      return slash <= 0
        ? { id, name: id }
        : { id, name: pluginName(id.slice(0, slash), installed), detail: id.slice(slash + 1) }
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  return [...own, ...others]
}

/**
 * The plugins that run on the master only, as they stand on this server
 * while it is the master: those it lacks or has not started yet.
 */
export function masterPluginProblems(status: Status, installed: InstalledPlugin[]): Attention[] {
  if (status.role !== 'master' || installed.length === 0) {
    return []
  }
  return status.masterPlugins.flatMap((id): Attention[] => {
    const plugin = installed.find((p) => p.id === id)
    if (!plugin) {
      return [{ tone: 'danger', text: `${id} runs on the master only, but is not installed here.` }]
    }
    return plugin.enabled
      ? []
      : [
          {
            tone: 'warning',
            text: `${plugin.name} runs on the master only and is not started here yet.`
          }
        ]
  })
}

/** The panel's notice, but pairing is done in the settings, not below. */
export function consoleRoleNotice(status: Status, now: number): Attention {
  const unpaired =
    status.running &&
    !status.masterConflict &&
    status.role !== 'master' &&
    status.master === null &&
    status.majority !== false &&
    !status.peers.some((p) => p.state === 'paired')
  return unpaired
    ? {
        tone: 'warning',
        text: "No master found: this server is not paired yet. Pair it with the boat's master under Pair with another server below."
      }
    : roleNotice(status, now)
}

/** What needs someone to act besides the role, most pressing first. */
export function attention(status: Status, installed: InstalledPlugin[]): Attention[] {
  const items: Attention[] = []
  if (status.ownAccess?.state === 'waiting-approval') {
    items.push({
      tone: 'warning',
      text: 'Multihelm waits for admin access to this server.',
      link: { href: OWN_ACCESS_URL, text: 'Approve' }
    })
  } else if (status.ownAccess?.state === 'denied') {
    items.push({
      tone: 'danger',
      text: "Admin access to this server was denied, so Multihelm cannot write here, nor read, install or remove this server's apps. Ask again, then approve it under Security → Access Requests.",
      askAgain: true
    })
  } else if (status.ownAccess?.state === 'failing') {
    items.push({
      tone: 'danger',
      text: `Multihelm cannot ask this server for admin access: ${status.ownAccess.error}`,
      askAgain: true
    })
  }
  if (status.controlAccess) {
    const master = status.peers.find((p) => p.id === status.controlAccess?.masterId)
    items.push({
      tone: 'warning',
      text: `The master${master ? `, ${master.name},` : ''} has not approved commands from this server yet.`,
      ...(master ? { link: { href: accessRequestsUrl(master.url), text: 'Approve there' } } : {})
    })
  }
  for (const peer of status.peers) {
    if (peer.state === 'waiting-approval') {
      items.push({
        tone: 'warning',
        text: `Pairing with ${peer.name} waits for approval there.`,
        link: { href: accessRequestsUrl(peer.url), text: 'Approve there' }
      })
    } else if (peer.state === 'needs-pairing') {
      items.push({
        tone: 'danger',
        text: `${peer.name} needs to be paired again${peer.lastError ? `: ${peer.lastError}` : '.'} Tap Pair again on its card.`
      })
    }
  }
  items.push(...masterPluginProblems(status, installed))
  return items
}

export function stateText(column: ServerColumn, now: number): string {
  switch (column.state) {
    case 'online':
      return column.here ? 'This server' : `Online, answered ${ago(column.lastSeen, now)}`
    case 'offline':
      return `Offline, last answered ${ago(column.lastSeen, now)}`
    case 'waiting-approval':
      return 'Waiting for approval'
    case 'needs-pairing':
      return 'Needs pairing again'
  }
}

export const SWITCHES = [
  'syncResources',
  'followVessel',
  'followMetadata',
  'followSourcePriorities',
  'historyFromMaster',
  'autopilotFromMaster',
  'courseFromMaster',
  'alarmsFromMaster',
  'takeSharedData'
] as const satisfies readonly (keyof PlanSettings)[]

export function settingTitle(key: keyof PlanSettings): string {
  const { title } = ConfigSchema.properties[key] as { title?: unknown }
  return typeof title === 'string' ? title : key
}

export function settingHelp(key: keyof PlanSettings): string {
  const { description } = ConfigSchema.properties[key] as { description?: unknown }
  return typeof description === 'string' ? description : ''
}

/** Lines typed one per line, or separated by commas. */
export function linesFromText(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\n,]/)
        .map((line) => line.trim())
        .filter(Boolean)
    )
  ]
}

export function planUrl(serverId: string): string {
  return `/plugins/signalk-multihelm/plan/${encodeURIComponent(serverId)}`
}

export const CHARTS_PACKAGE = 'signalk-charts-provider-simple'
export const CHARTS_SETTINGS_URL =
  '/admin/#/serverConfiguration/plugins/signalk-charts-provider-simple'
/** The first charts provider that works with Multihelm. */
const CHARTS_MULTIHELM_VERSION = [2, 18, 0]

export type Task = 'autopilot' | 'course' | 'alarms' | 'history' | 'charts'

export interface TaskCell {
  text: string
  /** Where to change it: this server's plan settings, or the charts plugin's settings there. */
  change?: 'settings' | 'charts'
}

export interface TaskRow {
  task: Task
  title: string
  cells: TaskCell[]
}

const FOLLOWS: Record<Exclude<Task, 'charts'>, keyof PlanSettings> = {
  autopilot: 'autopilotFromMaster',
  course: 'courseFromMaster',
  alarms: 'alarmsFromMaster',
  history: 'historyFromMaster'
}

const TEXTS: Record<
  Exclude<Task, 'charts'>,
  { title: string; master: string; follows: string; own: string; noMaster: string }
> = {
  autopilot: {
    title: 'Autopilot',
    master: 'Sends to it',
    follows: "Operates the master's",
    own: 'Only its own',
    noMaster: 'Only its own, as there is no master'
  },
  course: {
    title: 'Course',
    master: 'Sets it for the boat',
    follows: 'Same as the master',
    own: 'A course of its own',
    noMaster: 'A course of its own, as there is no master'
  },
  alarms: {
    title: 'Alarms',
    master: 'Its own',
    follows: "Its own and the master's",
    own: 'Its own only',
    noMaster: 'Its own only, as there is no master'
  },
  history: {
    title: 'History',
    master: 'Its own',
    follows: "The master's",
    own: 'Its own',
    noMaster: 'Its own, as there is no master'
  }
}

export type ServerAppsById = ReadonlyMap<string, InstalledApp[] | null>

/** Why a server's apps could not be read, by server id. */
export type AppsUnreadById = ReadonlyMap<string, Pick<ServerApps, 'error' | 'access'>>

const CONSOLE_PATH = '/signalk-multihelm/'

export interface AppsUnknown {
  text: string
  link?: { href: string; text: string }
  /** This server can ask for its admin access again from here. */
  askAgain?: true
  /** It can carry out no order now, a restart neither. */
  noOrders: boolean
}

/** What the apps of a server not read say, and what to do about it. */
export function appsUnknown(
  column: ServerColumn,
  unread: Pick<ServerApps, 'error' | 'access'> | undefined
): AppsUnknown {
  const { name, here, url } = column
  const cannot = `${name} cannot read, install or remove its apps, nor restart Signal K`
  const there = here ? '' : ' there'
  const ownConsole =
    here || url === undefined
      ? {}
      : { link: { href: `${url}${CONSOLE_PATH}`, text: `Open Multihelm on ${name}` } }
  const access = unread?.access
  switch (access?.state) {
    case 'waiting-approval': {
      const requests = here ? OWN_ACCESS_URL : url === undefined ? null : accessRequestsUrl(url)
      return {
        text: `${cannot}, until its admin access to itself is approved: under Security → Access Requests${there}, approve ${access.request}.`,
        ...(requests === null
          ? {}
          : { link: { href: requests, text: here ? 'Approve' : 'Approve there' } }),
        noOrders: true
      }
    }
    case 'denied':
      return {
        text: here
          ? `${cannot}: its admin access to itself was denied. Ask for it again, then approve it under Security → Access Requests.`
          : `${cannot}: its admin access to itself was denied there. Ask for it again in Multihelm on ${name}, then approve it there under Security → Access Requests.`,
        ...(here ? { askAgain: true } : ownConsole),
        noOrders: true
      }
    case 'failing':
      return {
        text: `${cannot}: it cannot ask itself for admin access (${access.error}).`,
        ...(here ? { askAgain: true } : ownConsole),
        noOrders: true
      }
    case undefined:
      return unread?.error === undefined
        ? {
            text: `What is installed on ${name} is not known here yet; it shows once ${name} answers.`,
            noOrders: false
          }
        : {
            text: `What is installed on ${name} could not be read: ${unread.error}.`,
            noOrders: false
          }
  }
}

/**
 * For each task, what every server on the board does, from its plan entry and,
 * for charts, its charts provider's settings; `apps` is null until they are read.
 */
export function whoDoesWhat(
  columns: ServerColumn[],
  plan: Record<string, ServerPlan> | undefined,
  apps: ServerAppsById | null
): TaskRow[] {
  const anyMaster = columns.some((c) => c.master)
  const rows = (Object.keys(TEXTS) as (keyof typeof TEXTS)[]).map((task): TaskRow => ({
    task,
    title: TEXTS[task].title,
    cells: columns.map((column) => planCell(task, column, plan?.[column.id], anyMaster))
  }))
  return [
    ...rows,
    {
      task: 'charts',
      title: 'Charts',
      cells: columns.map((column) => chartsCell(column, apps?.get(column.id), anyMaster))
    }
  ]
}

function planCell(
  task: keyof typeof TEXTS,
  column: ServerColumn,
  entry: ServerPlan | undefined,
  anyMaster: boolean
): TaskCell {
  const texts = TEXTS[task]
  if (column.master) {
    return entry === undefined ? { text: texts.master } : { text: texts.master, change: 'settings' }
  }
  if (entry === undefined) {
    return { text: 'Not known' }
  }
  if (entry.settings[FOLLOWS[task]] !== true) {
    return { text: texts.own, change: 'settings' }
  }
  return { text: anyMaster ? texts.follows : texts.noMaster, change: 'settings' }
}

function chartsCell(
  column: ServerColumn,
  apps: InstalledApp[] | null | undefined,
  anyMaster: boolean
): TaskCell {
  if (apps === undefined || apps === null) {
    return { text: 'Not known' }
  }
  const charts = apps.find((a) => a.name === CHARTS_PACKAGE && a.plugin)
  if (charts === undefined) {
    return { text: 'No charts provider' }
  }
  if (charts.enabled !== true) {
    return { text: 'Charts provider off', change: 'charts' }
  }
  if (!atLeast(charts.version, CHARTS_MULTIHELM_VERSION)) {
    return {
      text: `Only its own; update the charts provider to ${CHARTS_MULTIHELM_VERSION.join('.')} or later`,
      change: 'charts'
    }
  }
  if (charts.multihelm === undefined) {
    return { text: 'Not known', change: 'charts' }
  }
  // The charts provider's own defaults: no copy, the master's charts shown.
  const copy = charts.multihelm.multihelmLocalCopy === true
  const fromMaster = charts.multihelm.multihelmFromMaster !== false
  if (column.master) {
    return { text: copy ? "Its own, and a copy of the others'" : 'Its own', change: 'charts' }
  }
  const master = fromMaster && anyMaster
  const text =
    copy && master
      ? "Its own, a copy of the others', and the master's"
      : copy
        ? "Its own, and a copy of the others'"
        : master
          ? "Its own, and the master's without a copy"
          : 'Its own only'
  return { text, change: 'charts' }
}

/** Multihelm is not offered for removal: a server without it would no longer hear the console. */
export const OWN_PACKAGE = 'signalk-multihelm'

export interface OfferedApp {
  name: string
  title: string
  /** The newest version on the other servers. */
  version: string
  /** The version on this server, when it has an older one. */
  here?: string
  /** "USVMAIN 1.4.0, Salon 1.3.2" */
  from: string
}

/**
 * What a server has, and what the other servers have that it lacks or has
 * in an older version; null while its own list is not known.
 */
export function serverAppChoices(
  column: ServerColumn,
  columns: ServerColumn[],
  apps: ServerAppsById | null
): { installed: InstalledApp[]; offered: OfferedApp[] } | null {
  const own = apps?.get(column.id)
  if (own === undefined || own === null) {
    return null
  }
  const others = new Map<string, { app: InstalledApp; on: { name: string; version: string }[] }>()
  for (const other of columns) {
    if (other.id === column.id) {
      continue
    }
    for (const app of apps?.get(other.id) ?? []) {
      const found = others.get(app.name) ?? { app, on: [] }
      found.on.push({ name: other.name, version: app.version })
      others.set(app.name, found)
    }
  }
  const offered: OfferedApp[] = []
  for (const [name, { app, on }] of others) {
    const version = newestVersion(on.map((o) => o.version))
    const mine = own.find((a) => a.name === name)
    if (mine !== undefined && compareVersions(version, mine.version) <= 0) {
      continue
    }
    offered.push({
      name,
      title: app.title,
      version,
      ...(mine === undefined ? {} : { here: mine.version }),
      from: on.map((o) => `${o.name} ${o.version}`).join(', ')
    })
  }
  const byTitle = (a: { title: string }, b: { title: string }): number =>
    a.title.localeCompare(b.title)
  return { installed: [...own].sort(byTitle), offered: offered.sort(byTitle) }
}

export interface OrderLine {
  id: string
  text: string
  state: string
  tone: 'info' | 'success' | 'danger'
}

function orderAction(order: AppOrder): string {
  switch (order.action) {
    case 'install':
      return `Install ${order.name ?? ''} ${order.version ?? ''}`
    case 'remove':
      return `Remove ${order.name ?? ''}`
    case 'restart':
      return 'Restart Signal K'
  }
}

/** The orders for a server, newest first, with how each went. */
function serverOrders(
  column: ServerColumn,
  state: OrdersState | undefined
): { mine: [string, AppOrder][]; restarted: number } {
  const mine = Object.entries(state?.orders ?? {}).filter(([, order]) => order.server === column.id)
  const restarted = Math.max(
    0,
    ...mine
      .filter(([id, order]) => order.action === 'restart' && state?.results[id]?.state === 'done')
      .map(([id]) => state?.results[id]?.at ?? 0)
  )
  return { mine, restarted }
}

/** The packages with an order for the server that has not failed, and that no restart has loaded yet. */
export function orderedApps(column: ServerColumn, state: OrdersState | undefined): Set<string> {
  const { mine, restarted } = serverOrders(column, state)
  return new Set(
    mine
      .filter(
        ([id, order]) =>
          order.name !== undefined &&
          state?.results[id]?.state !== 'failed' &&
          (state?.results[id]?.at ?? Infinity) >= restarted
      )
      .map(([, order]) => order.name ?? '')
  )
}

/** An order this console made, by its id, before the status lists it. */
export type SentOrders = Record<string, { server: string; name: string }>

/** The sent orders the status does not list yet; the same object when there is none to drop. */
export function unlisted(sent: SentOrders, state: OrdersState | undefined): SentOrders {
  const kept = Object.entries(sent).filter(([id]) => state?.orders[id] === undefined)
  return kept.length === Object.keys(sent).length ? sent : Object.fromEntries(kept)
}

/** The apps ordered for the server from this console that the status read back does not list yet. */
export function sentApps(
  column: ServerColumn,
  sent: SentOrders,
  state: OrdersState | undefined
): string[] {
  return Object.entries(sent)
    .filter(([id, order]) => order.server === column.id && state?.orders[id] === undefined)
    .map(([, order]) => order.name)
}

export function orderLines(column: ServerColumn, state: OrdersState | undefined): OrderLine[] {
  const { mine, restarted } = serverOrders(column, state)
  return mine
    .sort(([, a], [, b]) => b.at - a.at)
    .map(([id, order]): OrderLine => {
      const result = state?.results[id]
      const text = orderAction(order)
      switch (result?.state) {
        case undefined:
          return {
            id,
            text,
            state:
              column.state === 'online' ? 'Waiting' : `Waits until ${column.name} answers again`,
            tone: 'info'
          }
        case 'running':
          return { id, text, state: 'Under way', tone: 'info' }
        case 'done':
          return {
            id,
            text,
            state:
              order.action === 'restart' || result.at < restarted
                ? 'Done'
                : 'Done; restart Signal K there to load it',
            tone: 'success'
          }
        case 'failed':
          return { id, text, state: `Failed: ${result.error ?? 'no reason given'}`, tone: 'danger' }
      }
    })
}
