/**
 * Apps installed or removed on any server of the boat from the console, and
 * a server's restart that loads them. Each order is an entry of a dataset
 * with no master, so it reaches its server while that one is off too; only
 * that server carries it out, through its own App Store with its own admin
 * token, and its result goes back as an entry of its own.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'

import type { DatasetDefinition, DatasetEntry, IncomingEntry } from './api.js'
import { isPackageName, isVersion } from './installed-apps.js'
import { callServer, PeerHttpError } from './peer-client.js'

export const ORDERS_DATASET = 'signalk-multihelm/app-orders'
const FILE = 'app-orders.json'
const KEY = /^(order|result)-([A-Za-z0-9_-]{16,43})$/
/** A server off for longer than this does not carry out what was ordered before. */
export const ORDER_MAX_AGE_MS = 7 * 24 * 60 * 60_000
/** A restart is wanted now, not when a server that was off comes back. */
export const RESTART_MAX_AGE_MS = 10 * 60_000
/** Orders and their results are forgotten this long after they were made. */
export const KEEP_MS = 14 * 24 * 60 * 60_000
const MAX_ERROR_LENGTH = 500

const ServerId = Type.String({ minLength: 1, maxLength: 64, pattern: '^[\\w-]+$' })

export const AppOrderSchema = Type.Object({
  server: ServerId,
  action: Type.Union([Type.Literal('install'), Type.Literal('remove'), Type.Literal('restart')]),
  name: Type.Optional(Type.String({ maxLength: 214 })),
  version: Type.Optional(Type.String({ maxLength: 64 })),
  /** When it was ordered, by the clock of the server it was ordered on. */
  at: Type.Integer({ minimum: 0 })
})
export type AppOrder = Static<typeof AppOrderSchema>

export const OrderResultSchema = Type.Object({
  server: ServerId,
  state: Type.Union([Type.Literal('running'), Type.Literal('done'), Type.Literal('failed')]),
  error: Type.Optional(Type.String({ maxLength: MAX_ERROR_LENGTH })),
  at: Type.Integer({ minimum: 0 })
})
export type OrderResult = Static<typeof OrderResultSchema>

export interface OrdersState {
  orders: Record<string, AppOrder>
  results: Record<string, OrderResult>
}

const OrdersFileSchema = Type.Object({
  orders: Type.Record(Type.String(), AppOrderSchema),
  results: Type.Record(Type.String(), OrderResultSchema)
})

/** An order as sent or received, with nothing but its own fields, if it is one this server would carry out. */
export function parseOrder(raw: unknown): AppOrder | null {
  if (!Value.Check(AppOrderSchema, raw)) {
    return null
  }
  const { server, action, name, version, at } = raw
  switch (action) {
    case 'install':
      return name !== undefined &&
        isPackageName(name) &&
        version !== undefined &&
        isVersion(version)
        ? { server, action, name, version, at }
        : null
    case 'remove':
      return name !== undefined && isPackageName(name) && version === undefined
        ? { server, action, name, at }
        : null
    case 'restart':
      return name === undefined && version === undefined ? { server, action, at } : null
  }
}

export function orderId(): string {
  return crypto.randomBytes(16).toString('base64url')
}

function maxAge(order: AppOrder): number {
  return order.action === 'restart' ? RESTART_MAX_AGE_MS : ORDER_MAX_AGE_MS
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH - 1)}…` : text
}

export interface AppOrdersHost {
  serverId: string
  dir: string
  /** The orders changed here, to be offered to the peers. */
  changed: () => void
  /** Carries out an order for this server; throws with what went wrong. */
  carryOut: (order: AppOrder) => Promise<void>
  /** Whether what an order asked for holds now, for one a restart cut short. */
  holds: (order: AppOrder) => boolean
  error: (msg: string) => void
  now?: () => number
  /** Resolves once the instance this one replaces has finished writing the file. */
  after?: Promise<unknown>
}

export class AppOrders {
  private readonly file: string
  private state: OrdersState
  private writes: Promise<unknown> = Promise.resolve()
  private working: Promise<void> | null = null
  private stopped = false
  private readonly instance = crypto.randomBytes(6).toString('hex')

  constructor(private readonly host: AppOrdersHost) {
    this.file = path.join(host.dir, FILE)
    this.state = this.read()
    if (host.after !== undefined) {
      this.writes = host.after.then(() => {
        this.state = this.read()
      })
    }
  }

  get(): OrdersState {
    return this.state
  }

  /** Settles what a restart cut short, forgets old orders, and carries out those waiting. */
  async start(): Promise<void> {
    await this.queued(async () => {
      const now = this.now()
      const results = { ...this.state.results }
      for (const [id, result] of Object.entries(results)) {
        const order = this.state.orders[id]
        if (result.server === this.host.serverId && result.state === 'running') {
          results[id] =
            order !== undefined && this.host.holds(order)
              ? { server: result.server, state: 'done', at: now }
              : {
                  server: result.server,
                  state: 'failed',
                  error: 'The server restarted before it was done; order it again.',
                  at: now
                }
        }
      }
      const next = this.pruned({ orders: this.state.orders, results }, now)
      if (JSON.stringify(next) !== JSON.stringify(this.state)) {
        await this.write(next)
        this.host.changed()
      }
    })
    this.work()
  }

  /** Resolves once the writes under way have finished; nothing is written after them. */
  stop(): Promise<void> {
    this.stopped = true
    return this.writes.then(() => undefined)
  }

  /** An order made from the console here; returns its id. */
  async add(order: AppOrder): Promise<string> {
    const id = orderId()
    await this.queued(() =>
      this.write({ ...this.state, orders: { ...this.state.orders, [id]: order } })
    )
    this.host.changed()
    if (order.server === this.host.serverId) {
      this.work()
    }
    return id
  }

  /** Resolves once the orders waiting for this server have been carried out. */
  idle(): Promise<void> {
    return this.working ?? Promise.resolve()
  }

  readonly dataset: DatasetDefinition = {
    id: ORDERS_DATASET,
    isValidKey: (key) => KEY.test(key),

    list: (): Promise<DatasetEntry[]> =>
      Promise.resolve([
        ...Object.entries(this.state.orders).map(([id, order]) => ({
          key: `order-${id}`,
          meta: order,
          files: []
        })),
        ...Object.entries(this.state.results).map(([id, result]) => ({
          key: `result-${id}`,
          meta: result,
          files: []
        }))
      ]),

    apply: (entry: IncomingEntry): Promise<boolean> => {
      const [, kind, id] = KEY.exec(entry.key) ?? []
      if (kind === undefined || id === undefined || entry.files.length > 0) {
        return Promise.reject(new Error(`not an app order: ${entry.key}`))
      }
      if (kind === 'order') {
        const order = parseOrder(entry.meta)
        if (order === null) {
          return Promise.reject(new Error(`not an app order: ${entry.key}`))
        }
        return this.queued(async () => {
          await this.write({ ...this.state, orders: { ...this.state.orders, [id]: order } })
          if (order.server === this.host.serverId) {
            this.work()
          }
          return true
        })
      }
      if (!Value.Check(OrderResultSchema, entry.meta)) {
        return Promise.reject(new Error(`not an order's result: ${entry.key}`))
      }
      const result = entry.meta
      return this.queued(async () => {
        // Only the server an order is for says how it went.
        if (result.server === this.host.serverId && this.state.results[id] !== undefined) {
          return false
        }
        await this.write({ ...this.state, results: { ...this.state.results, [id]: result } })
        return true
      })
    },

    remove: (key: string): Promise<boolean> => {
      const [, kind, id] = KEY.exec(key) ?? []
      if (kind === undefined || id === undefined) {
        return Promise.resolve(true)
      }
      return this.queued(async () => {
        const result = this.state.results[id]
        if (kind === 'result' && result?.server === this.host.serverId) {
          return false
        }
        const orders = { ...this.state.orders }
        const results = { ...this.state.results }
        if (kind === 'order') {
          // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
          delete orders[id]
        } else {
          // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
          delete results[id]
        }
        await this.write({ orders, results })
        return true
      })
    }
  }

  private work(): void {
    if (this.working !== null || this.stopped) {
      return
    }
    this.working = this.carryOutWaiting()
      .catch((error: unknown) => {
        if (!this.stopped) {
          this.host.error(`Multihelm: app orders: ${errorText(error)}`)
        }
      })
      .finally(() => {
        this.working = null
      })
  }

  private async carryOutWaiting(): Promise<void> {
    for (;;) {
      if (this.stopped) {
        return
      }
      const next = Object.entries(this.state.orders)
        .filter(
          ([id, order]) =>
            order.server === this.host.serverId && this.state.results[id] === undefined
        )
        .sort(([, a], [, b]) => a.at - b.at)[0]
      if (next === undefined) {
        return
      }
      const [id, order] = next
      if (this.now() - order.at > maxAge(order)) {
        await this.settle(id, {
          state: 'failed',
          error: 'Ordered too long ago; order it again.'
        })
        continue
      }
      // A restart is recorded as done first, or it would be carried out again after it.
      await this.settle(id, { state: order.action === 'restart' ? 'done' : 'running' })
      try {
        await this.host.carryOut(order)
        if (order.action !== 'restart') {
          await this.settle(id, { state: 'done' })
        }
      } catch (error) {
        await this.settle(id, { state: 'failed', error: errorText(error) })
      }
    }
  }

  private async settle(
    id: string,
    result: Pick<OrderResult, 'state'> & { error?: string }
  ): Promise<void> {
    await this.queued(() =>
      this.write({
        ...this.state,
        results: {
          ...this.state.results,
          [id]: { server: this.host.serverId, ...result, at: this.now() }
        }
      })
    )
    this.host.changed()
  }

  private pruned(state: OrdersState, now: number): OrdersState {
    const fresh = Object.entries(state.orders).filter(([, order]) => now - order.at <= KEEP_MS)
    const kept = new Set(fresh.map(([id]) => id))
    return {
      orders: Object.fromEntries(fresh),
      // A peer's result can arrive before its order does.
      results: Object.fromEntries(
        Object.entries(state.results).filter(
          ([id, result]) =>
            kept.has(id) || (state.orders[id] === undefined && now - result.at <= KEEP_MS)
        )
      )
    }
  }

  private now(): number {
    return (this.host.now ?? Date.now)()
  }

  private queued<T>(work: () => Promise<T>): Promise<T> {
    const result = this.writes.then(work)
    this.writes = result.catch(() => undefined)
    return result
  }

  private read(): OrdersState {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      return Value.Check(OrdersFileSchema, raw) ? raw : { orders: {}, results: {} }
    } catch {
      return { orders: {}, results: {} }
    }
  }

  private async write(changed: OrdersState): Promise<void> {
    const state = this.pruned(changed, this.now())
    await fs.promises.mkdir(this.host.dir, { recursive: true })
    const tmp = `${this.file}.${this.instance}.part`
    await fs.promises.writeFile(tmp, JSON.stringify(state))
    // A stopped instance may still finish an order; the one that replaced it owns the file.
    if (this.stopped) {
      await fs.promises.rm(tmp, { force: true })
      throw new Error('Multihelm stopped before this was saved; try again.')
    }
    await fs.promises.rename(tmp, this.file)
    this.state = state
  }
}

/** The version of a package installed in the server's folder, where the App Store installs; null when none. */
export function installedVersion(configPath: string | undefined, name: string): string | null {
  if (configPath === undefined || !isPackageName(name)) {
    return null
  }
  try {
    const raw: unknown = JSON.parse(
      fs.readFileSync(path.join(configPath, 'node_modules', name, 'package.json'), 'utf8')
    )
    const version = (raw as { version?: unknown } | null)?.version
    return typeof version === 'string' ? version : null
  } catch {
    return null
  }
}

/** How long an install or removal may take before it counts as failed. */
export const SETTLE_MS = 15 * 60_000
const POLL_MS = 3_000

export interface OwnAppStoreHost {
  /** Multihelm's admin token on this server; null while it waits for approval. */
  token: () => Promise<string | null>
  ownUrl: () => string
  /** The version installed in the server's own folder, or null. */
  installedVersion: (name: string) => string | null
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

interface InstallLog {
  version?: unknown
  isRemove?: unknown
  code?: unknown
  log?: unknown
}

/** This server's App Store, reached through its own REST API. */
export class OwnAppStore {
  constructor(private readonly host: OwnAppStoreHost) {}

  holds(order: AppOrder): boolean {
    switch (order.action) {
      case 'install':
        return order.name !== undefined && this.host.installedVersion(order.name) === order.version
      case 'remove':
        return order.name !== undefined && this.host.installedVersion(order.name) === null
      case 'restart':
        return true
    }
  }

  async carryOut(order: AppOrder): Promise<void> {
    const token = await this.host.token()
    if (token === null) {
      throw new Error(
        "Multihelm's admin access on this server waits for approval under Security -> Access Requests."
      )
    }
    const base = `${this.host.ownUrl()}/skServer`
    if (order.action === 'restart') {
      await callServer('PUT', `${base}/restart`, token)
      return
    }
    const name = order.name ?? ''
    const parts = name.split('/').map(encodeURIComponent).join('/')
    const logUrl = `${base}/appstore/installLog/${parts}`
    const before = JSON.stringify(await this.installLog(logUrl, token))
    if (order.action === 'install') {
      await callServer(
        'POST',
        `${base}/appstore/install/${parts}/${encodeURIComponent(order.version ?? '')}`,
        token
      )
    } else {
      await callServer('POST', `${base}/appstore/remove/${parts}`, token, {})
    }
    await this.settled(order, logUrl, token, before)
  }

  /**
   * Waits for the App Store to finish: its install log says so, or the package on disk shows it.
   * The log is this attempt's once it is running or differs from the one read before it began.
   */
  private async settled(
    order: AppOrder,
    logUrl: string,
    token: string,
    before: string
  ): Promise<void> {
    const sleep = this.host.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    const now = this.host.now ?? Date.now
    const until = now() + SETTLE_MS
    let current = false
    while (now() < until) {
      const log = await this.installLog(logUrl, token)
      const ours =
        log !== null &&
        (order.action === 'remove' ? log.isRemove === true : log.version === order.version)
      current ||= ours && (log.code === undefined || JSON.stringify(log) !== before)
      if (ours && current && typeof log.code === 'number') {
        if (log.code === 0) {
          return
        }
        const lines = typeof log.log === 'string' ? log.log.trim().split('\n') : []
        throw new Error(
          `The App Store could not ${order.action} it (npm exit code ${String(log.code)}): ${lines.at(-1) ?? ''}`
        )
      }
      if ((log === null || !ours || log.code !== undefined) && this.holds(order)) {
        return
      }
      await sleep(POLL_MS)
    }
    throw new Error(
      `Not done after ${String(SETTLE_MS / 60_000)} minutes; see the App Store on that server.`
    )
  }

  private async installLog(url: string, token: string): Promise<InstallLog | null> {
    try {
      const raw = await callServer('GET', url, token)
      return typeof raw === 'object' && raw !== null ? raw : null
    } catch (error) {
      if (error instanceof PeerHttpError) {
        return null
      }
      throw error
    }
  }
}
