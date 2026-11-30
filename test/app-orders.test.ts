import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import express from 'express'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { registerRoutes } from '../src/routes.js'
import {
  AppOrders,
  OwnAppStore,
  RESTART_MAX_AGE_MS,
  installedVersion,
  parseOrder,
  type AppOrder
} from '../src/app-orders.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihelm-orders-'))
let dirs = 0

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

function orders(
  serverId: string,
  carryOut: (order: AppOrder) => Promise<void> = () => Promise.resolve(),
  over: {
    now?: () => number
    holds?: (order: AppOrder) => boolean
    dir?: string
    after?: Promise<unknown>
  } = {}
) {
  const done: AppOrder[] = []
  const dir = over.dir ?? path.join(root, String(++dirs))
  const o = new AppOrders({
    serverId,
    dir,
    changed: () => undefined,
    carryOut: async (order) => {
      done.push(order)
      await carryOut(order)
    },
    holds: over.holds ?? (() => false),
    error: () => undefined,
    ...(over.now ? { now: over.now } : {}),
    ...(over.after ? { after: over.after } : {})
  })
  return { o, done, dir }
}

const install = (server: string, at = Date.now()): AppOrder => ({
  server,
  action: 'install',
  name: 'signalk-flags',
  version: '1.2.0',
  at
})

describe('orders for the apps on any server', () => {
  it('takes only orders a server would carry out', () => {
    expect(parseOrder(install('salon'))).not.toBeNull()
    expect(
      parseOrder({ server: 'salon', action: 'remove', name: '@signalk/tracks', at: 1 })
    ).not.toBeNull()
    expect(parseOrder({ server: 'salon', action: 'restart', at: 1 })).not.toBeNull()
    expect(parseOrder({ ...install('salon'), version: '^1.0.0' })).toBeNull()
    expect(parseOrder({ ...install('salon'), name: '../../etc' })).toBeNull()
    expect(
      parseOrder({ server: 'salon', action: 'remove', name: 'x', version: '1.0.0', at: 1 })
    ).toBeNull()
    expect(parseOrder({ server: 'salon', action: 'restart', name: 'x', at: 1 })).toBeNull()
    expect(parseOrder({ server: '../x', action: 'restart', at: 1 })).toBeNull()
  })

  it('carries out its own orders once, oldest first, and leaves the others’', async () => {
    const { o, done } = orders('salon')
    await o.start()
    const first = await o.add(install('salon', Date.now() - 1000))
    const theirs = await o.add(install('port'))
    await o.dataset.apply({
      key: 'order-AAAAAAAAAAAAAAAAAAAAAA',
      meta: { server: 'salon', action: 'restart', at: Date.now() },
      files: []
    })
    await o.idle()
    await o.idle()
    expect(done.map((d) => d.action)).toEqual(['install', 'restart'])
    expect(o.get().results[first]?.state).toBe('done')
    expect(o.get().results.AAAAAAAAAAAAAAAAAAAAAA?.state).toBe('done')
    expect(o.get().results[theirs]).toBeUndefined()
  })

  it('records why an order failed, and refuses one ordered too long ago', async () => {
    const { o, done } = orders('salon', () => Promise.reject(new Error('npm says no')))
    await o.start()
    const failed = await o.add(install('salon'))
    await o.idle()
    const late = await o.add({
      server: 'salon',
      action: 'restart',
      at: Date.now() - RESTART_MAX_AGE_MS - 1000
    })
    await o.idle()
    expect(o.get().results[failed]).toMatchObject({ state: 'failed', error: 'npm says no' })
    expect(o.get().results[late]).toMatchObject({ state: 'failed' })
    expect(done).toHaveLength(1)
  })

  it('settles an order a restart cut short, by what holds now', async () => {
    const dir = path.join(root, 'restarted')
    const before = orders('salon', () => new Promise(() => undefined), { dir })
    await before.o.start()
    const held = await before.o.add(install('salon'))
    const lost = await before.o.add({ ...install('salon'), name: 'buddy-boat-list' })
    await new Promise((r) => setTimeout(r, 20))
    void before.o.stop()
    expect(before.o.get().results[held]?.state).toBe('running')
    fs.writeFileSync(
      path.join(dir, 'app-orders.json'),
      JSON.stringify({
        ...before.o.get(),
        results: {
          ...before.o.get().results,
          [lost]: { server: 'salon', state: 'running', at: Date.now() }
        }
      })
    )
    const after = orders('salon', () => Promise.resolve(), {
      dir,
      holds: (order) => order.name === 'signalk-flags'
    })
    await after.o.start()
    await after.o.idle()
    expect(after.o.get().results[held]?.state).toBe('done')
    expect(after.o.get().results[lost]).toMatchObject({ state: 'failed' })
    expect(after.done).toHaveLength(0)
  })

  it('leaves the file to the instance that replaced it', async () => {
    let finish = (): void => undefined
    const dir = path.join(root, 'replaced')
    const before = orders('salon', () => new Promise<void>((r) => (finish = r)), { dir })
    await before.o.start()
    await before.o.add(install('salon'))
    await new Promise((r) => setTimeout(r, 20))
    void before.o.stop()
    const after = orders('salon', () => Promise.resolve(), { dir })
    await after.o.start()
    const theirs = await after.o.add(install('port'))
    finish()
    await before.o.idle()
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'app-orders.json'), 'utf8')) as {
      orders: Record<string, unknown>
    }
    expect(onDisk.orders[theirs]).toBeDefined()
  })

  it('starts writing only once the instance it replaces has stopped writing', async () => {
    const dir = path.join(root, 'cut')
    let current = orders('salon', () => Promise.resolve(), { dir }).o
    await current.start()
    const kept = await current.add(install('port'))
    for (let step = 0; step < 8; step++) {
      const late = current.add(install('port')).catch(() => undefined)
      for (let i = 0; i < step; i++) {
        await new Promise((r) => setImmediate(r))
      }
      const written = current.stop()
      current = orders('salon', () => Promise.resolve(), { dir, after: written }).o
      const theirs = await current.add(install('port'))
      await late
      const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'app-orders.json'), 'utf8')) as {
        orders: Record<string, unknown>
      }
      expect(onDisk.orders[theirs]).toBeDefined()
      expect(onDisk.orders[kept]).toBeDefined()
    }
  })

  it('holds the replacement until a rename under way has landed', async () => {
    const dir = path.join(root, 'held')
    const before = orders('salon', () => Promise.resolve(), { dir })
    await before.o.start()
    const rename = fs.promises.rename.bind(fs.promises)
    let release = (): void => undefined
    let renaming = (): void => undefined
    const started = new Promise<void>((r) => (renaming = r))
    const spy = vi.spyOn(fs.promises, 'rename').mockImplementationOnce(async (from, to) => {
      renaming()
      await new Promise<void>((r) => (release = r))
      await rename(from, to)
    })
    try {
      const old = before.o.add(install('port'))
      await started
      const written = before.o.stop()
      const after = orders('salon', () => Promise.resolve(), { dir, after: written })
      let added = false
      const theirs = after.o.add(install('port')).then((id) => {
        added = true
        return id
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(added).toBe(false)
      release()
      const [first, second] = await Promise.all([old, theirs])
      const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'app-orders.json'), 'utf8')) as {
        orders: Record<string, unknown>
      }
      expect(Object.keys(onDisk.orders).sort()).toEqual([first, second].sort())
    } finally {
      spy.mockRestore()
    }
  })

  it('refuses an order it could not save before it stopped', async () => {
    const { o } = orders('salon', () => Promise.resolve(), { dir: path.join(root, 'refused') })
    await o.start()
    const late = o.add(install('port'))
    void o.stop()
    await expect(late).rejects.toThrow(/stopped before this was saved/)
  })

  it('keeps a peer’s result that came before its order', async () => {
    const { o } = orders('salon')
    await o.start()
    await o.dataset.apply({
      key: 'result-BBBBBBBBBBBBBBBBBBBBBB',
      meta: { server: 'port', state: 'done', at: Date.now() },
      files: []
    })
    await o.add(install('port'))
    expect(o.get().results.BBBBBBBBBBBBBBBBBBBBBB?.state).toBe('done')
  })

  it('forgets orders older than two weeks whenever it writes', async () => {
    let now = Date.now()
    const { o } = orders('salon', () => Promise.resolve(), { now: () => now })
    await o.start()
    const old = await o.add(install('port', now))
    now += 15 * 24 * 3600_000
    const fresh = await o.add(install('port', now))
    expect(o.get().orders[old]).toBeUndefined()
    expect(o.get().orders[fresh]).toBeDefined()
  })

  it('keeps its own results over a peer’s, and offers them back', async () => {
    const { o } = orders('salon')
    await o.start()
    const id = await o.add(install('salon'))
    await o.idle()
    const key = `result-${id}`
    expect(
      await o.dataset.apply({
        key,
        meta: { server: 'salon', state: 'failed', error: 'no', at: 1 },
        files: []
      })
    ).toBe(false)
    expect(await o.dataset.remove(key)).toBe(false)
    expect(o.get().results[id]?.state).toBe('done')
    expect(await o.dataset.remove(`order-${id}`)).toBe(true)
    expect(o.get().orders[id]).toBeUndefined()
  })
})

describe("this server's App Store", () => {
  let server: http.Server
  let url = ''
  const calls: string[] = []
  let installed: string | null = null
  let log: Record<string, unknown> | null = null
  let failNext = false
  let atOnce = false

  beforeAll(async () => {
    const sk = express()
    sk.use(express.json())
    sk.use((req, _res, next) => {
      calls.push(`${req.method} ${decodeURIComponent(req.path)}`)
      next()
    })
    sk.post('/skServer/appstore/install/:name/:version', (req, res) => {
      log = failNext
        ? {
            version: req.params.version,
            isRemove: false,
            fail: true,
            log: 'npm ERR! 404 Not Found\n'
          }
        : { version: req.params.version, isRemove: false, log: '' }
      if (atOnce) {
        log.code = log.fail === true ? 1 : 0
      }
      failNext = false
      atOnce = false
      res.json('Installing')
    })
    sk.post('/skServer/appstore/remove/:org/:name', (_req, res) => {
      log = { version: null, isRemove: true, log: '' }
      res.json('Removing')
    })
    sk.get('/skServer/appstore/installLog/*rest', (_req, res) => {
      if (log === null) {
        res.status(404).json({ error: 'none' })
        return
      }
      res.json(log)
    })
    sk.put('/skServer/restart', (_req, res) => {
      res.json('Restarting')
    })
    server = http.createServer(sk)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  })

  afterAll(() => {
    server.close()
  })

  let clock = 0
  const store = (token: string | null = 'admin', onDisk = () => installed) =>
    new OwnAppStore({
      token: () => Promise.resolve(token),
      withoutToken: () => 'Multihelm has no admin access on this server yet.',
      ownUrl: () => url,
      installedVersion: onDisk,
      sleep: (ms) => {
        clock += ms
        // The App Store finishes while Multihelm waits.
        if (log !== null && log.code === undefined && log.seen === true) {
          log.code = log.fail === true ? 1 : 0
          installed = log.isRemove === true ? null : (log.version as string)
        } else if (log !== null) {
          log.seen = true
        }
        return Promise.resolve()
      },
      now: () => clock
    })

  it('installs through its own App Store and waits until it is done', async () => {
    log = null
    installed = null
    await store().carryOut(install('salon'))
    expect(installed).toBe('1.2.0')
    expect(calls).toContain('POST /skServer/appstore/install/signalk-flags/1.2.0')
  })

  it('says why an install failed', async () => {
    log = null
    installed = null
    failNext = true
    const pending = store().carryOut(install('salon'))
    await expect(pending).rejects.toThrow(/exit code 1\): npm ERR! 404 Not Found/)
  })

  it('says at once why an install failed before it was first looked at', async () => {
    log = null
    installed = null
    failNext = true
    atOnce = true
    const started = clock
    await expect(store().carryOut(install('salon'))).rejects.toThrow(/exit code 1\)/)
    expect(clock - started).toBeLessThan(60_000)
  })

  it('takes the install log for done when the package is not found on disk', async () => {
    const started = clock
    await store('admin', () => null).carryOut(install('salon'))
    expect(clock - started).toBeLessThan(60_000)
  })

  it('removes a scoped package and restarts the server', async () => {
    installed = '2.0.0'
    await store().carryOut({ server: 's', action: 'remove', name: '@signalk/tracks', at: 0 })
    expect(installed).toBeNull()
    expect(calls).toContain('POST /skServer/appstore/remove/@signalk/tracks')
    await store().carryOut({ server: 's', action: 'restart', at: 0 })
    expect(calls).toContain('PUT /skServer/restart')
  })

  it('says why it has no admin access', async () => {
    await expect(store(null).carryOut(install('salon'))).rejects.toThrow(
      'Multihelm has no admin access on this server yet.'
    )
  })

  it('reads the installed version from the server folder', () => {
    const dir = path.join(root, 'config')
    fs.mkdirSync(path.join(dir, 'node_modules', '@signalk', 'tracks'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'node_modules', '@signalk', 'tracks', 'package.json'),
      JSON.stringify({ version: '2.0.0' })
    )
    expect(installedVersion(dir, '@signalk/tracks')).toBe('2.0.0')
    expect(installedVersion(dir, 'missing')).toBeNull()
    expect(installedVersion(dir, '../x')).toBeNull()
    expect(installedVersion(undefined, '@signalk/tracks')).toBeNull()
  })
})

describe('the app orders route', () => {
  it('takes an order for a server, and refuses one it would not carry out', async () => {
    const { o } = orders('salon', () => new Promise(() => undefined))
    const e = express()
    e.use(express.json())
    const router = express.Router()
    registerRoutes(
      router,
      () => null,
      () => [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => o
    )
    e.use(router)
    const server = e.listen(0)
    try {
      const { port } = server.address() as AddressInfo
      const post = async (body: unknown) => {
        const res = await fetch(`http://127.0.0.1:${String(port)}/app-orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        })
        return { status: res.status, body: (await res.json()) as { id?: string } }
      }
      const made = await post({ server: 'port', action: 'remove', name: 'signalk-flags' })
      expect(made.status).toBe(200)
      expect(o.get().orders[made.body.id ?? '']).toMatchObject({
        server: 'port',
        action: 'remove',
        name: 'signalk-flags'
      })
      expect((await post({ server: 'port', action: 'install', name: 'x' })).status).toBe(400)
      expect((await post({ server: 'port', action: 'restart', at: 0, extra: 1 })).status).toBe(200)
    } finally {
      server.close()
    }
  })
})
