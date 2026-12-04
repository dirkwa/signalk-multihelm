import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import express from 'express'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  exclusivePluginConfig,
  MASTER_PLUGINS_KEY,
  MasterOnlyPlugins,
  PluginList,
  parsePluginIds,
  type SwitchHost
} from '../src/master-plugins.js'
import { OwnServerAccess } from '../src/own-access.js'
import { MultihelmStore } from '../src/store.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihelm-master-plugins-'))

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('parsePluginIds', () => {
  it('takes a list of plugin ids, sorted and once each', () => {
    expect(parsePluginIds(['b', 'a', 'b', '@scope.x'])).toEqual(['@scope.x', 'a', 'b'])
    expect(parsePluginIds(['../x'])).toBeNull()
    expect(parsePluginIds('autopilot')).toBeNull()
    expect(parsePluginIds([1])).toBeNull()
  })
})

describe('the list of plugins that run on the master only', () => {
  it('is kept in a file that the dataset lists, and says when it changes', async () => {
    let changes = 0
    const dir = path.join(root, 'list')
    const list = new PluginList(dir, () => {
      changes++
    })
    expect(list.ids()).toEqual([])
    expect(await list.dataset.list()).toEqual([])

    await list.set(['autopilot', 'rules'])
    await list.set(['rules', 'autopilot'])
    expect(changes).toBe(1)
    const [entry] = await list.dataset.list()
    expect(entry?.key).toBe(MASTER_PLUGINS_KEY)
    expect(JSON.parse(fs.readFileSync(entry?.files[0]?.path ?? '', 'utf8'))).toEqual([
      'autopilot',
      'rules'
    ])
    expect(new PluginList(dir, () => undefined).ids()).toEqual(['autopilot', 'rules'])
  })

  it('writes overlapping changes one after the other, the last one winning', async () => {
    const list = new PluginList(path.join(root, 'overlap'), () => undefined)
    await Promise.all([list.set(['a']), list.set(['b']), list.set(['c'])])
    expect(list.ids()).toEqual(['c'])
    const [entry] = await list.dataset.list()
    expect(JSON.parse(fs.readFileSync(entry?.files[0]?.path ?? '', 'utf8'))).toEqual(['c'])
  })

  it("takes a peer's list, and refuses one that is not a list of plugin ids", async () => {
    const list = new PluginList(path.join(root, 'peer'), () => undefined)
    const incoming = path.join(root, 'incoming.json')
    const entry = (name = 'plugins.json') => ({
      key: MASTER_PLUGINS_KEY,
      meta: null,
      files: [{ name, path: incoming, size: 0, sha256: '', unchanged: false }]
    })

    fs.writeFileSync(incoming, JSON.stringify(['autopilot']))
    await list.dataset.apply(entry())
    expect(list.ids()).toEqual(['autopilot'])

    fs.writeFileSync(incoming, JSON.stringify({ autopilot: true }))
    await expect(list.dataset.apply(entry())).rejects.toThrow('not a list of plugin ids')
    await expect(list.dataset.apply(entry('other.json'))).rejects.toThrow('one file')
    expect(list.ids()).toEqual(['autopilot'])

    expect(await list.dataset.remove(MASTER_PLUGINS_KEY)).toBe(true)
    expect(list.ids()).toEqual([])
    expect(await list.dataset.list()).toEqual([])
  })
})

interface PluginState {
  enabled?: boolean
  configuration?: unknown
}

describe('switching the plugins that run on the master only', () => {
  const plugins = new Map<string, PluginState>()
  const posts: { id: string; body: unknown }[] = []
  let security = false
  /** The next status request waits for this before it answers. */
  let holdNextStatus: Promise<void> | null = null
  const failing = new Set<string>()
  let own: { server: http.Server; url: string }

  beforeAll(async () => {
    const fakeServer = express()
    fakeServer.use(express.json())
    fakeServer.post('/signalk/v1/access/requests', (_req, res) => {
      if (security) {
        res.status(202).json({ state: 'PENDING', href: '/signalk/v1/requests/1' })
      } else {
        res.sendStatus(404)
      }
    })
    fakeServer.get('/plugins/:id', async (req, res) => {
      const hold = holdNextStatus
      holdNextStatus = null
      await hold
      const plugin = plugins.get(req.params.id)
      if (!plugin) {
        res.sendStatus(404)
        return
      }
      res.json({ id: req.params.id, enabled: plugin.enabled === true })
    })
    fakeServer.get('/plugins/:id/config', (req, res) => {
      res.json(plugins.get(req.params.id) ?? {})
    })
    fakeServer.post('/plugins/:id/config', (req, res) => {
      if (failing.has(req.params.id)) {
        res.sendStatus(500)
        return
      }
      posts.push({ id: req.params.id, body: req.body as unknown })
      plugins.set(req.params.id, req.body as PluginState)
      res.json('saved')
    })
    const server = http.createServer(fakeServer)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    own = { server, url: `http://127.0.0.1:${String(port)}` }
  })

  afterAll(() => {
    own.server.close()
  })

  beforeEach(() => {
    plugins.clear()
    posts.length = 0
    security = false
    failing.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function switcher(
    name: string,
    wanted: boolean | null | ((id: string) => boolean | null),
    ids: string[] | (() => string[]),
    runningChanged?: () => void,
    runningFile?: string
  ): MasterOnlyPlugins {
    const store = new MultihelmStore(path.join(root, name))
    const host: SwitchHost = {
      ids: typeof ids === 'function' ? ids : () => ids,
      wanted: typeof wanted === 'function' ? wanted : () => wanted,
      access: new OwnServerAccess({
        store,
        serverId: 'own',
        ownUrl: () => own.url,
        debug: () => undefined
      }),
      ownUrl: () => own.url,
      selfId: 'signalk-multihelm',
      ...(runningChanged ? { runningChanged } : {}),
      ...(runningFile !== undefined ? { runningFile } : {}),
      debug: () => undefined,
      error: () => undefined
    }
    return new MasterOnlyPlugins(host)
  }

  it('stops them on a server that is not the master, keeping their settings', async () => {
    plugins.set('autopilot', { enabled: true, configuration: { device: 'raymarine' } })
    plugins.set('rules', { enabled: false })
    await switcher('stop', false, ['autopilot', 'rules']).applyOnce()
    expect(posts).toEqual([
      { id: 'autopilot', body: { enabled: false, configuration: { device: 'raymarine' } } }
    ])
  })

  it('starts them on the master', async () => {
    plugins.set('autopilot', { enabled: false, configuration: { device: 'raymarine' } })
    await switcher('start', true, ['autopilot']).applyOnce()
    expect(plugins.get('autopilot')).toEqual({
      enabled: true,
      configuration: { device: 'raymarine' }
    })
  })

  it('leaves them alone while the role does not say, and never switches Multihelm itself', async () => {
    plugins.set('autopilot', { enabled: true })
    plugins.set('signalk-multihelm', { enabled: true })
    await switcher('unknown', null, ['autopilot']).applyOnce()
    await switcher('self', false, ['signalk-multihelm']).applyOnce()
    expect(posts).toEqual([])
  })

  it("waits for another writer of the plugin's settings, and keeps what it changed", async () => {
    plugins.set('autopilot', { enabled: true, configuration: { device: 'a' } })
    let release = (): void => undefined
    const other = exclusivePluginConfig('autopilot', async () => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      plugins.set('autopilot', { enabled: true, configuration: { device: 'b' } })
    })
    const switching = switcher('wait', false, ['autopilot']).applyOnce()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(posts).toEqual([])
    release()
    await other
    await switching
    expect(plugins.get('autopilot')).toEqual({ enabled: false, configuration: { device: 'b' } })
  })

  it('switches each plugin as it wants, for plugins placed on chosen servers', async () => {
    plugins.set('questdb', { enabled: false })
    plugins.set('grafana', { enabled: true })
    plugins.set('rules', { enabled: true })
    const wanted = (id: string): boolean | null =>
      id === 'questdb' ? true : id === 'grafana' ? false : null
    await switcher('placed', wanted, ['grafana', 'questdb', 'rules']).applyOnce()
    expect(posts.map((p) => [p.id, (p.body as { enabled: boolean }).enabled])).toEqual([
      ['grafana', false],
      ['questdb', true]
    ])
  })

  it('skips a plugin not installed here', async () => {
    plugins.set('rules', { enabled: true })
    await switcher('missing', false, ['autopilot', 'rules']).applyOnce()
    expect(posts.map((p) => p.id)).toEqual(['rules'])
  })

  it('switches nothing until its own access request is approved', async () => {
    security = true
    plugins.set('autopilot', { enabled: true })
    await switcher('secure', false, ['autopilot']).applyOnce()
    expect(posts).toEqual([])
  })

  it('writes nothing when the role moved while it asked the server', async () => {
    plugins.set('autopilot', { enabled: true })
    let asked = 0
    // Known when the pass starts, gone by the time it would write.
    await switcher('moved', () => (asked++ === 0 ? false : null), ['autopilot']).applyOnce()
    expect(posts).toEqual([])
  })

  it('says they still run here until a stop went through', async () => {
    plugins.set('autopilot', { enabled: true })
    failing.add('autopilot')
    let changes = 0
    const plugins_ = switcher('failing', false, ['autopilot'], () => {
      changes++
    })
    await plugins_.applyOnce()
    expect(plugins_.runsHere()).toBe(true)

    failing.clear()
    await plugins_.applyOnce()
    expect(plugins_.runsHere()).toBe(false)
    expect(changes).toBe(2)
  })

  it('counts plugins it saw running before a restart as running until it looks again', async () => {
    const file = path.join(root, 'restart', 'running.json')
    plugins.set('autopilot', { enabled: true })
    const before = switcher('restart', true, ['autopilot'], undefined, file)
    await before.applyOnce()
    expect(before.runsHere()).toBe(true)

    const after = switcher('restart', null, ['autopilot'], undefined, file)
    expect(after.runsHere()).toBe(true)
    plugins.set('autopilot', { enabled: false })
    await after.applyOnce()
    expect(after.runsHere()).toBe(false)
    expect(posts).toEqual([])
  })

  it('writes no record once stopped, so a pass still running cannot undo the next start', async () => {
    const file = path.join(root, 'stopped', 'running.json')
    plugins.set('autopilot', { enabled: true })
    let answer = (): void => undefined
    holdNextStatus = new Promise((resolve) => {
      answer = resolve
    })
    const old = switcher('stopped', null, ['autopilot'], undefined, file)
    const inFlight = old.applyOnce()
    await vi.waitFor(() => {
      expect(holdNextStatus).toBeNull()
    })
    old.stop()
    const current = switcher('stopped', true, ['autopilot'], undefined, file)
    await current.applyOnce()

    plugins.set('autopilot', { enabled: false })
    answer()
    await inFlight
    expect(switcher('stopped', null, ['autopilot'], undefined, file).runsHere()).toBe(true)
  })

  it('counts a listed plugin as running until it looks, when the record is missing or unreadable', async () => {
    plugins.set('autopilot', { enabled: false })
    const missing = path.join(root, 'no-record', 'running.json')
    const fresh = switcher('no-record', null, ['autopilot'], undefined, missing)
    expect(fresh.runsHere()).toBe(true)
    await fresh.applyOnce()
    expect(fresh.runsHere()).toBe(false)

    const broken = path.join(root, 'broken-record', 'running.json')
    fs.mkdirSync(path.dirname(broken), { recursive: true })
    fs.writeFileSync(broken, '{not json')
    expect(switcher('broken-record', null, ['autopilot'], undefined, broken).runsHere()).toBe(true)
  })

  it('keeps a record of more plugins than the list may hold', () => {
    const file = path.join(root, 'long-record', 'running.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const ids = Array.from({ length: 101 }, (_, i) => `plugin-${String(i)}`)
    fs.writeFileSync(file, JSON.stringify(ids))
    expect(switcher('long-record', null, ['plugin-100'], undefined, file).runsHere()).toBe(true)
  })

  const failWrites = (record: string): void => {
    const write = fs.writeFileSync.bind(fs)
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...rest) => {
      if (String(file) === `${record}.tmp`) {
        throw new Error('disk full')
      }
      write(file, ...rest)
    })
  }

  it('removes a record it could not write, so a restart does not trust it', async () => {
    const file = path.join(root, 'unwritable', 'running.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '[]')
    plugins.set('autopilot', { enabled: true })
    failWrites(file)
    await switcher('unwritable', null, ['autopilot'], undefined, file).applyOnce()
    expect(fs.existsSync(file)).toBe(false)
    expect(switcher('unwritable', null, ['autopilot'], undefined, file).runsHere()).toBe(true)
  })

  it('starts no plugin whose running it cannot keep', async () => {
    const file = path.join(root, 'blocked', 'running.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '[]')
    plugins.set('autopilot', { enabled: false })
    failWrites(file)
    const rm = fs.rmSync.bind(fs)
    vi.spyOn(fs, 'rmSync').mockImplementation((target, options) => {
      if (String(target) === file) {
        throw new Error('read-only')
      }
      rm(target, options)
    })
    await switcher('blocked-start', true, ['autopilot'], undefined, file).applyOnce()
    expect(posts).toEqual([])
  })

  it('starts a plugin once the record it could not write is removed', async () => {
    const file = path.join(root, 'removed', 'running.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '[]')
    plugins.set('autopilot', { enabled: false })
    failWrites(file)
    await switcher('removed-start', true, ['autopilot'], undefined, file).applyOnce()
    expect(posts).toHaveLength(1)
  })

  it('looks at the plugins while the role does not say, without switching them', async () => {
    plugins.set('autopilot', { enabled: true })
    const unknown = switcher('looks', null, ['autopilot'])
    await unknown.applyOnce()
    expect(unknown.runsHere()).toBe(true)
    expect(posts).toEqual([])
  })

  it('leaves alone a plugin taken off the list while it asked the server', async () => {
    plugins.set('autopilot', { enabled: true })
    let listed = 0
    await switcher('dropped', false, () => (listed++ === 0 ? ['autopilot'] : [])).applyOnce()
    expect(posts).toEqual([])
  })
})

describe("this server's own access request", () => {
  it('is sent once for callers that wait at the same time', async () => {
    let requests = 0
    const fakeServer = express()
    fakeServer.post('/signalk/v1/access/requests', (_req, res) => {
      requests++
      setTimeout(() => res.status(202).json({ state: 'PENDING', href: '/r/1' }), 20)
    })
    const server = http.createServer(fakeServer)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const access = new OwnServerAccess({
      store: new MultihelmStore(path.join(root, 'shared-request')),
      serverId: 'own',
      ownUrl: () => `http://127.0.0.1:${String(port)}`,
      debug: () => undefined
    })
    expect(await Promise.all([access.token(), access.token()])).toEqual([null, null])
    expect(requests).toBe(1)
    server.close()
  })
})
