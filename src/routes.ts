/**
 * Routes under `/plugins/signalk-multihelm/`.
 *
 * Peers read `hello`, `manifest`, `file`, `vessel-settings`, `shared-data` and `installed` with the readonly device token
 * they got when pairing, so those are registered with readonly access
 * (`router.access`, signalk-server 2.31 and later). Without it plugin routes
 * are admin-only, a readonly token cannot reach them, and `status` says
 * Multihelm is unavailable. `master/…` serves the master's answers to anyone
 * who may read here. Pairing and the status page stay admin-only.
 */

import type { IRouter, Request, Response } from 'express'

import type { DiscoveredServer } from './discovery.js'
import {
  INSTALLED_ROUTE,
  isPackageName,
  type AppsOverview,
  type LocalApps
} from './installed-apps.js'
import { parsePluginIds, type PluginList } from './master-plugins.js'
import { MASTER_ROUTE, type MasterProxy } from './master-proxy.js'
import type { Multihelm } from './multihelm.js'
import type { HelloFrom } from './peer-client.js'
import { parsePlacement, type PluginPlacement } from './placement.js'
import { ORDERS_DATASET, parseOrder, type AppOrders } from './app-orders.js'
import { isChoosableId, MASTER_DATASET } from './boat-master.js'
import { isServerPlan, type PlanControl } from './plan.js'
import type { SharedPluginConfig } from './shared-config.js'
import { SHARED_DATA_ROUTE, type DataSharer } from './shared-data.js'
import type { OwnAccessState, Status } from './status.js'
import type { VesselSettings } from './vessel-settings.js'

type Handler = (req: Request, res: Response) => void | Promise<void>

interface AccessScopedRouter {
  get: (path: string, handler: Handler) => AccessScopedRouter
}

type RouterWithAccess = IRouter & {
  access?: (level: 'readonly' | 'readwrite' | 'admin') => AccessScopedRouter
}

const MAX_URL_LENGTH = 300

function queryString(req: Request, name: string): string {
  const value = (req.query as Record<string, unknown>)[name]
  return typeof value === 'string' ? value : ''
}

const SERVER_ID = /^[\w-]{1,64}$/
const VERSION = /^[\w.+-]{1,32}$/

/** The server asking, when it said; what does not fit is left out. */
function helloFrom(req: Request): HelloFrom | null {
  const serverId = queryString(req, 'from')
  const name = queryString(req, 'name').trim().slice(0, 100)
  if (!SERVER_ID.test(serverId) || name === '') {
    return null
  }
  const signalk = queryString(req, 'signalk')
  const multihelm = queryString(req, 'multihelm')
  const master = queryString(req, 'master')
  const acting = queryString(req, 'acting')
  const masterTerm = queryString(req, 'masterTerm')
  return {
    serverId,
    name,
    ...(master === '1' || master === '0' ? { master: master === '1' } : {}),
    ...(acting === '1' || acting === '0' ? { acting: acting === '1' } : {}),
    ...(/^\d{1,9}$/.test(masterTerm) ? { masterTerm: Number(masterTerm) } : {}),
    ...(VERSION.test(signalk) ? { signalk } : {}),
    ...(VERSION.test(multihelm) ? { multihelm } : {})
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function registerRoutes(
  router: IRouter,
  multihelm: () => Multihelm | null,
  discovered: () => DiscoveredServer[],
  vesselSettings: () => VesselSettings | null = () => null,
  masterProxy: () => MasterProxy | null = () => null,
  ownAccess: () => OwnAccessState = () => null,
  masterPlugins: () => PluginList | null = () => null,
  controlAccess: () => Status['controlAccess'] = () => null,
  sharedPlugins: () => { list: PluginList; config: SharedPluginConfig } | null = () => null,
  dataSharer: () => DataSharer | null = () => null,
  apps: () => { local: LocalApps; overview: AppsOverview } | null = () => null,
  boatPlan: () => PlanControl | null = () => null,
  placement: () => PluginPlacement | null = () => null,
  appOrders: () => AppOrders | null = () => null,
  askOwnAccessAgain: () => Promise<unknown> = () => Promise.resolve()
): void {
  const scoped = (router as RouterWithAccess).access
  const available = typeof scoped === 'function'
  const readonly: AccessScopedRouter = available
    ? scoped.call(router, 'readonly')
    : {
        get(path, handler) {
          router.get(path, handler)
          return this
        }
      }

  const running =
    (handler: (mh: Multihelm, req: Request, res: Response) => void | Promise<void>) =>
    async (req: Request, res: Response): Promise<void> => {
      const mh = multihelm()
      if (!mh) {
        res.status(503).json({ error: 'Multihelm is not running' })
        return
      }
      try {
        await handler(mh, req, res)
      } catch (error) {
        res.status(500).json({ error: errorText(error) })
      }
    }

  readonly.get(
    '/hello',
    running((mh, req, res) => {
      const from = helloFrom(req)
      if (from) {
        mh.sawPairedServer(from)
      }
      res.json(mh.hello(from?.serverId))
    })
  )

  readonly.get(
    '/vessel-settings',
    running((_mh, _req, res) => {
      const settings = vesselSettings()
      if (!settings) {
        res.status(501).json({ error: 'this server does not expose its vessel settings' })
        return
      }
      res.json(settings)
    })
  )

  readonly.get(
    '/manifest',
    running((mh, req, res) => {
      const since = Number(queryString(req, 'since') || '0')
      if (!Number.isInteger(since) || since < 0) {
        res.status(400).json({ error: 'since must be a non-negative integer' })
        return
      }
      const manifest = mh.manifest(queryString(req, 'dataset'), since)
      if (!manifest) {
        res.status(404).json({ error: 'no such dataset' })
        return
      }
      res.json(manifest)
    })
  )

  readonly.get(
    '/file',
    running((mh, req, res) => {
      const file = mh.servableFile(
        queryString(req, 'dataset'),
        queryString(req, 'key'),
        queryString(req, 'file')
      )
      if (!file) {
        res.status(404).json({ error: 'no such file' })
        return
      }
      // Only files the dataset lists get here; the server's data dir sits under `.signalk`.
      res.sendFile(file, { acceptRanges: true, dotfiles: 'allow' })
    })
  )

  readonly.get(SHARED_DATA_ROUTE, (req, res) => {
    const sharer = dataSharer()
    if (!sharer) {
      res.status(503).json({ error: 'Multihelm is not running' })
      return
    }
    sharer.serve(req, res)
  })

  readonly.get(
    INSTALLED_ROUTE,
    running(async (_mh, _req, res) => {
      const list = await apps()?.local.list()
      if (!list) {
        // What keeps it from its admin access, for the console of the server asking.
        const access = list === null ? ownAccess() : null
        res.status(503).json({
          error: 'this server cannot read its own apps yet',
          ...(access ? { access } : {})
        })
        return
      }
      res.json({ apps: list })
    })
  )

  const forwardToMaster: Handler = (req, res) => {
    const proxy = masterProxy()
    if (!proxy) {
      res.status(503).json({ error: 'Multihelm is not running' })
      return
    }
    proxy.forward(req.url.slice(MASTER_ROUTE.length), req, res)
  }
  // The master's answer goes to whoever may read here; this server's own security decides who that is.
  // Express 4, which signalk-server runs, and Express 5 spell a wildcard differently.
  try {
    readonly.get(`${MASTER_ROUTE}/*`, forwardToMaster)
  } catch {
    readonly.get(`${MASTER_ROUTE}/*path`, forwardToMaster)
  }

  router.get('/status', (_req: Request, res: Response) => {
    const mh = multihelm()
    const hello = mh?.hello()
    const status: Status = {
      available,
      running: mh !== null,
      serverId: mh?.serverId ?? null,
      name: hello?.name ?? '',
      ...(hello?.signalk ? { signalk: hello.signalk } : {}),
      ...(hello?.multihelm ? { multihelm: hello.multihelm } : {}),
      role: mh?.role() ?? null,
      master: mh?.master() ?? null,
      masterConflict: mh?.masterConflict() ?? false,
      majority: mh?.hasMajority() ?? true,
      datasets: mh?.datasetIds() ?? [],
      peers: mh?.peerInfo() ?? [],
      pairedBy: mh?.pairedByInfo() ?? [],
      discovered: mh ? discovered() : [],
      ownAccess: mh ? ownAccess() : null,
      masterPlugins: masterPlugins()?.ids() ?? [],
      sharedPlugins: sharedPlugins()?.list.ids() ?? [],
      controlAccess: mh ? controlAccess() : null,
      plan: mh ? (boatPlan()?.plan.servers() ?? {}) : {},
      placement: mh ? (placement()?.get() ?? {}) : {},
      appOrders: mh
        ? (appOrders()?.get() ?? { orders: {}, results: {} })
        : { orders: {}, results: {} },
      masterChoice: mh ? (boatPlan()?.master.choice() ?? null) : null,
      followsChoice: mh
        ? [
            mh.serverId,
            ...mh.peersWithDataset(MASTER_DATASET),
            ...mh
              .pairedByInfo()
              .filter((s) => s.followsChoice === true)
              .map((s) => s.id)
          ]
        : [],
      takesAppOrders: mh ? [mh.serverId, ...mh.peersWithDataset(ORDERS_DATASET)] : []
    }
    res.json(status)
  })

  router.post(
    '/peers',
    running(async (mh, req, res) => {
      const url = (req.body as { url?: unknown } | undefined)?.url
      if (typeof url !== 'string' || url.length === 0 || url.length > MAX_URL_LENGTH) {
        res.status(400).json({ error: 'url is required' })
        return
      }
      try {
        res.json(await mh.pair(url))
      } catch (error) {
        res.status(400).json({ error: errorText(error) })
      }
    })
  )

  router.delete(
    '/peers',
    running(async (mh, req, res) => {
      const url = queryString(req, 'url')
      res.status((await mh.unpair(url)) ? 200 : 404).json({ removed: url })
    })
  )

  router.delete(
    '/paired-by',
    running((mh, req, res) => {
      const id = queryString(req, 'id')
      res.status(mh.forgetPairedBy(id) ? 200 : 404).json({ removed: id })
    })
  )

  const putPluginList = (
    route: string,
    lists: () => { list: PluginList; added?: (ids: string[]) => Promise<void> } | null
  ): void => {
    router.put(route, async (req: Request, res: Response) => {
      const target = lists()
      if (!target) {
        res.status(503).json({ error: 'Multihelm is not running' })
        return
      }
      const ids = parsePluginIds((req.body as { plugins?: unknown } | undefined)?.plugins)
      if (!ids) {
        res.status(400).json({ error: 'plugins must be a list of plugin ids' })
        return
      }
      const before = target.list.ids()
      try {
        await target.list.set(ids)
        await target.added?.(ids.filter((id) => !before.includes(id)))
        res.json({ plugins: target.list.ids() })
      } catch (error) {
        res.status(500).json({ error: errorText(error) })
      }
    })
  }

  putPluginList('/master-plugins', () => {
    const list = masterPlugins()
    return list ? { list } : null
  })
  putPluginList('/shared-plugins', () => {
    const shared = sharedPlugins()
    return shared ? { list: shared.list, added: (ids) => shared.config.seed(ids) } : null
  })

  router.post(
    '/own-access',
    running(async (_mh, _req, res) => {
      await askOwnAccessAgain()
      res.json({ ownAccess: ownAccess() })
    })
  )

  router.post('/app-orders', async (req: Request, res: Response) => {
    const target = appOrders()
    if (!target) {
      res.status(503).json({ error: 'Multihelm is not running' })
      return
    }
    const order = parseOrder({ ...(req.body as object | undefined), at: Date.now() })
    if (!order) {
      res.status(400).json({
        error:
          'an order names a server and an action: install with a package name and version, remove with a package name, or restart'
      })
      return
    }
    try {
      res.json({ id: await target.add(order) })
    } catch (error) {
      res.status(500).json({ error: errorText(error) })
    }
  })

  router.put('/placement', async (req: Request, res: Response) => {
    const target = placement()
    if (!target) {
      res.status(503).json({ error: 'Multihelm is not running' })
      return
    }
    const wanted = parsePlacement((req.body as { plugins?: unknown } | undefined)?.plugins)
    if (!wanted) {
      res.status(400).json({ error: 'plugins must map plugin ids to lists of server ids' })
      return
    }
    const onMaster = masterPlugins()?.ids() ?? []
    const both = Object.keys(wanted).filter((id) => onMaster.includes(id))
    if (both.length > 0) {
      res.status(400).json({ error: `${both.join(', ')} already run on the master only` })
      return
    }
    try {
      await target.set(wanted)
      res.json({ plugins: target.get() })
    } catch (error) {
      res.status(500).json({ error: errorText(error) })
    }
  })

  router.put(
    '/plan/:serverId',
    running(async (mh, req, res) => {
      const control = boatPlan()
      const serverId = String(req.params.serverId)
      if (!control) {
        res.status(503).json({ error: 'Multihelm is not running' })
        return
      }
      if (!control.plan.get(serverId)) {
        res.status(404).json({
          error:
            'that server has no entry in the plan; it runs an older Multihelm or was never seen'
        })
        return
      }
      if (!isServerPlan(req.body)) {
        res.status(400).json({ error: "not a server's plan" })
        return
      }
      const plan = req.body
      await control.plan.set(serverId, plan)
      if (serverId === mh.serverId) {
        control.applyOwn(plan.settings)
      }
      res.json(plan)
    })
  )

  router.put(
    '/master',
    running(async (mh, req, res) => {
      const control = boatPlan()
      if (!control) {
        res.status(503).json({ error: 'Multihelm is not running' })
        return
      }
      const serverId = (req.body as { serverId?: unknown } | undefined)?.serverId
      const known =
        serverId === '' ||
        serverId === mh.serverId ||
        mh.peerInfo().some((p) => p.state === 'paired' && p.id === serverId) ||
        mh.pairedByInfo().some((s) => s.id === serverId)
      if (!isChoosableId(serverId) || !known) {
        res.status(400).json({ error: 'not a server of this boat' })
        return
      }
      res.json(await control.master.choose(serverId))
    })
  )

  router.get(
    '/apps',
    running(async (_mh, _req, res) => {
      const overview = apps()?.overview
      if (!overview) {
        res.status(503).json({ error: 'Multihelm is not running' })
        return
      }
      res.json(await overview.report())
    })
  )

  router.put(
    '/apps/hidden',
    running((_mh, req, res) => {
      const overview = apps()?.overview
      const body = req.body as { name?: unknown; hidden?: unknown } | undefined
      if (!overview) {
        res.status(503).json({ error: 'Multihelm is not running' })
        return
      }
      if (
        typeof body?.name !== 'string' ||
        !isPackageName(body.name) ||
        typeof body.hidden !== 'boolean'
      ) {
        res.status(400).json({ error: 'name must be a package name and hidden a boolean' })
        return
      }
      overview.setHidden(body.name, body.hidden)
      res.json({ hidden: body.hidden })
    })
  )

  router.post(
    '/run',
    running((mh, _req, res) => {
      void mh.runRound()
      res.status(202).json({ started: true })
    })
  )
}
