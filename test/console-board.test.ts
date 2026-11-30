import { describe, expect, it } from 'vitest'

import type { PeerInfo } from '../src/api.js'
import { ORDERS_DATASET } from '../src/app-orders.js'
import { SETTINGS_DATASET } from '../src/master-plugins.js'
import { PLAN_DATASET } from '../src/plan.js'
import { RESOURCES_DATASET } from '../src/resources-dataset.js'
import { PLUGIN_CONFIG_DATASET, SHARED_PLUGINS_DATASET } from '../src/shared-config.js'
import {
  appsUnknown,
  attention,
  consoleRoleNotice,
  installedPlugins,
  keptInStep,
  masterPluginProblems,
  offersMaster,
  pluginChoices,
  serverColumns,
  settingsNote,
  shownAfterSave,
  stateText,
  whoDoesWhat,
  orderLines,
  orderedApps,
  sentApps,
  unlisted,
  serverAppChoices,
  CHARTS_PACKAGE,
  type Saved,
  type ServerColumn,
  type TaskRow
} from '../src/console/view.js'
import type { OrdersState } from '../src/app-orders.js'
import type { InstalledApp } from '../src/installed-apps.js'
import type { Placement } from '../src/placement.js'
import { planSettings, type ServerPlan } from '../src/plan.js'
import type { Status } from '../src/status.js'

function status(over: Partial<Status> = {}): Status {
  return {
    available: true,
    running: true,
    serverId: 'own',
    name: 'salon',
    role: 'member',
    master: null,
    masterConflict: false,
    datasets: [],
    peers: [],
    pairedBy: [],
    discovered: [],
    ownAccess: null,
    masterPlugins: [],
    sharedPlugins: [],
    controlAccess: null,
    ...over
  }
}

function fail(): never {
  throw new Error('no such column')
}

const now = 1_000_000_000
const port: PeerInfo = {
  id: 'p',
  name: 'flybridge-port',
  url: 'http://192.0.2.10',
  state: 'paired',
  online: true,
  master: true,
  lastSeen: now - 15_000,
  signalk: '2.33.0',
  multihelm: '0.9.1'
}
const stbd: PeerInfo = {
  id: 's',
  name: 'flybridge-stbd',
  url: 'http://192.0.2.11',
  state: 'paired',
  online: false,
  lastSeen: now - 600_000
}

describe('the console board', () => {
  it('shows this server first, then its peers, then servers that only pair with it', () => {
    const columns = serverColumns(
      status({
        peers: [port, stbd],
        master: port,
        pairedBy: [
          { id: 'p', name: 'flybridge-port', lastSeen: now, online: true },
          { id: 'b', name: 'backup', lastSeen: now - 20_000, online: true }
        ]
      })
    )
    expect(columns.map((c) => [c.name, c.here, c.master, c.state, c.oneWay])).toEqual([
      ['salon', true, false, 'online', false],
      ['flybridge-port', false, true, 'online', false],
      ['flybridge-stbd', false, false, 'offline', false],
      ['backup', false, false, 'online', true]
    ])
    expect(columns[1]?.versions).toBe('Signal K 2.33.0 · Multihelm 0.9.1')
  })

  it("knows which servers follow the boat's choice of master, and the one it names", () => {
    const columns = serverColumns(
      status({
        peers: [port, stbd],
        master: port,
        masterChoice: { serverId: 's', term: 3 },
        followsChoice: ['own', 's', 'b'],
        pairedBy: [
          { id: 'b', name: 'backup', lastSeen: now, online: true, followsChoice: true },
          { id: 'o', name: 'older', lastSeen: now, online: true }
        ]
      })
    )
    expect(columns.map((c) => [c.name, c.chosen, c.choosable])).toEqual([
      ['salon', false, true],
      ['flybridge-port', false, false],
      ['flybridge-stbd', true, true],
      ['backup', false, true],
      ['older', false, false]
    ])
    expect(serverColumns(status()).map((c) => c.choosable)).toEqual([false])
  })

  it('takes a choice of no master for no server, not one without an id yet', () => {
    const waiting: PeerInfo = {
      id: '',
      name: 'nav',
      url: 'http://192.0.2.20',
      state: 'waiting-approval'
    }
    const columns = serverColumns(
      status({ peers: [waiting], masterChoice: { serverId: '', term: 2 }, followsChoice: ['own'] })
    )
    expect(columns.map((c) => c.chosen)).toEqual([false, false])
  })

  it('offers Make master on a server that follows the choice, and on the master only while another is chosen', () => {
    const columns = serverColumns(
      status({
        role: 'master',
        peers: [port, stbd],
        masterChoice: { serverId: 's', term: 3 },
        followsChoice: ['own', 'p', 's']
      })
    )
    expect(columns.map((c) => [c.name, offersMaster(c, columns)])).toEqual([
      ['salon', true],
      ['flybridge-port', true],
      ['flybridge-stbd', false]
    ])
    const unchosen = serverColumns(
      status({ role: 'master', peers: [port], followsChoice: ['own', 'p'] })
    )
    expect(unchosen.map((c) => [c.name, offersMaster(c, unchosen)])).toEqual([
      ['salon', false],
      ['flybridge-port', true]
    ])
  })

  it('names a peer that has not answered yet as the network does, and keeps its address', () => {
    const waiting: PeerInfo = {
      id: '',
      name: 'http://192.0.2.20',
      url: 'http://192.0.2.20',
      state: 'waiting-approval'
    }
    const [, column] = serverColumns(
      status({
        peers: [waiting],
        discovered: [
          { name: 'nav', url: 'http://192.0.2.20', addresses: ['http://192.0.2.20'], lastSeen: now }
        ]
      })
    )
    expect([column?.name, column?.url]).toEqual(['nav', 'http://192.0.2.20'])
  })

  it('offers every installed plugin but Multihelm for a list, then those listed but not installed', () => {
    expect(
      pluginChoices(
        [
          { id: 'signalk-multihelm', name: 'Multihelm', enabled: true },
          { id: 'zz', name: 'Autopilot', enabled: true },
          { id: 'aa', name: 'Zigbee', enabled: false }
        ],
        ['gone', 'zz']
      )
    ).toEqual([
      { id: 'zz', name: 'Autopilot', installed: true },
      { id: 'aa', name: 'Zigbee', installed: true },
      { id: 'gone', name: 'gone', installed: false }
    ])
  })

  it('shows a list saved here until a status read made after the save has it', () => {
    const saved = { value: ['autopilot', 'rules'], read: 7 }
    expect(shownAfterSave(['autopilot'], 6, saved)).toEqual(['autopilot', 'rules'])
    // A failed read changes no read number, so the saved list stays.
    expect(shownAfterSave(['autopilot'], 6, saved)).toEqual(['autopilot', 'rules'])
    expect(shownAfterSave(['autopilot', 'rules'], 7, saved)).toEqual(['autopilot', 'rules'])
    expect(shownAfterSave(['rules'], 9, saved)).toEqual(['rules'])
    expect(shownAfterSave(['autopilot'], 9)).toEqual(['autopilot'])
  })

  it('keeps a later save of the same list against a read made before it', () => {
    const first = { value: ['a'], read: 3 }
    const second = { value: ['a', 'b'], read: 5 }
    expect(shownAfterSave(['a'], 4, first)).toEqual(['a'])
    expect(shownAfterSave(['a'], 4, second)).toEqual(['a', 'b'])
  })

  it('shows a placement saved here until a status read made after the save has it', () => {
    const saved: Saved<Placement> = { value: { db: ['b', 'a'] }, read: 4 }
    expect(shownAfterSave({ db: ['a'] }, 3, saved)).toEqual({ db: ['b', 'a'] })
    expect(shownAfterSave({}, 4, saved)).toEqual({})
  })

  it("shows this server's own versions", () => {
    const [here] = serverColumns(status({ signalk: '2.37.0', multihelm: '0.10.1' }))
    expect(here?.versions).toBe('Signal K 2.37.0 · Multihelm 0.10.1')
  })

  it('offers to pair with a server that only pairs with this one, when it is announced', () => {
    const pairedBy = [{ id: 'r', name: 'pi5radar', lastSeen: now, online: true }]
    const [, announced] = serverColumns(
      status({
        pairedBy,
        discovered: [
          {
            name: 'pi5radar',
            url: 'https://192.0.2.20:3443',
            addresses: ['https://192.0.2.20:3443', 'http://192.0.2.20:3000'],
            lastSeen: now
          },
          {
            name: 'other',
            url: 'http://192.0.2.30:3000',
            addresses: ['http://192.0.2.30:3000'],
            lastSeen: now
          }
        ]
      })
    )
    expect(announced?.pairUrl).toBe('https://192.0.2.20:3443')
    expect(settingsNote(announced ?? fail())).toContain('pair this server with pi5radar too')
    expect(settingsNote(announced ?? fail(), true)).toMatch(/^To keep both in step, pair/)

    const [, unknown] = serverColumns(status({ pairedBy }))
    expect(unknown?.pairUrl).toBeUndefined()
    const [, silent] = serverColumns(
      status({
        pairedBy,
        discovered: [
          {
            name: 'pi5radar',
            url: 'http://192.0.2.20',
            addresses: ['http://192.0.2.20'],
            lastSeen: now,
            answers: false
          }
        ]
      })
    )
    expect(silent?.pairUrl).toBeUndefined()
    expect(settingsNote(unknown ?? fail())).toContain('enter its address')
  })

  it('asks to update a peer whose Multihelm does not know the plan, and waits for one that does', () => {
    const [, older] = serverColumns(status({ peers: [port] }))
    expect(settingsNote(older ?? fail())).toBe(
      'To change its settings here, update Multihelm on flybridge-port to 0.10.0 or later.'
    )
    const [, newer] = serverColumns(status({ peers: [{ ...port, multihelm: '0.10.0' }] }))
    expect(settingsNote(newer ?? fail())).toBe(
      'Its settings show here once it has answered this server.'
    )
    const [, later] = serverColumns(status({ peers: [{ ...port, multihelm: '1.2.0-beta.1' }] }))
    expect(settingsNote(later ?? fail())).not.toContain('update')
  })

  it('marks this server as the master while it is', () => {
    const [here] = serverColumns(status({ role: 'master' }))
    expect(here?.master).toBe(true)
  })

  it('does not take a peer set to be master for the master the server follows', () => {
    const columns = serverColumns(status({ peers: [port] }))
    expect(columns[1]?.master).toBe(false)
  })

  it('says how long ago a peer answered', () => {
    const [, online, offline] = serverColumns(status({ peers: [port, stbd] }))
    expect(online && stateText(online, now)).toBe('Online, answered 15 s ago')
    expect(offline && stateText(offline, now)).toBe('Offline, last answered 10 min ago')
  })

  it('names the datasets kept in step, its own first, then each by the plugin that keeps it', () => {
    const own = [
      RESOURCES_DATASET,
      ORDERS_DATASET,
      PLUGIN_CONFIG_DATASET,
      SHARED_PLUGINS_DATASET,
      SETTINGS_DATASET,
      PLAN_DATASET
    ]
    const installed = [{ id: 'signalk-charts', name: 'Charts', enabled: true }]
    const labels = keptInStep(
      [
        'signalk-charts/enc',
        'signalk-charts/charts',
        'other-plugin/notes',
        'bare',
        '__proto__',
        ...own
      ],
      installed
    )
    expect(labels.slice(0, own.length).map((l) => [l.name, l.detail])).toEqual([
      ["Each server's settings", undefined],
      ['The plugins that run on the master only', undefined],
      ['The plugins with the same settings on every server', undefined],
      ['The settings of those plugins', undefined],
      ['Apps to install or remove, and restarts', undefined],
      ['Routes, waypoints, regions and notes', undefined]
    ])
    expect(labels.slice(own.length).map((l) => [l.name, l.detail])).toEqual([
      ['__proto__', undefined],
      ['bare', undefined],
      ['Charts', 'charts'],
      ['Charts', 'enc'],
      ['other-plugin', 'notes']
    ])
  })

  it('reads the installed plugins and whether they run', () => {
    expect(
      installedPlugins([
        { id: 'signalk-questdb', name: 'QuestDB', data: { enabled: true } },
        { id: 'rules', name: '', data: { enabled: false } },
        { name: 'no id' },
        null
      ])
    ).toEqual([
      { id: 'signalk-questdb', name: 'QuestDB', enabled: true },
      { id: 'rules', name: 'rules', enabled: false }
    ])
    expect(installedPlugins({})).toEqual([])
  })

  it('on the master, flags a master-only plugin that is missing or not started', () => {
    const installed = installedPlugins([
      { id: 'autopilot', name: 'Autopilot', data: { enabled: false } },
      { id: 'rules', name: 'Rules', data: { enabled: true } }
    ])
    const s = status({ role: 'master', masterPlugins: ['autopilot', 'rules', 'router'] })
    expect(masterPluginProblems(s, installed).map((a) => a.text)).toEqual([
      'Autopilot runs on the master only and is not started here yet.',
      'router runs on the master only, but is not installed here.'
    ])
    expect(masterPluginProblems({ ...s, role: 'member' }, installed)).toEqual([])
  })

  it('lists what needs someone to act, with where to do it', () => {
    const items = attention(
      status({
        peers: [port, { ...stbd, state: 'waiting-approval' }],
        master: port,
        ownAccess: { state: 'waiting-approval', request: 'r1' },
        controlAccess: { masterId: 'p', request: 'r2' }
      }),
      []
    )
    expect(items.map((a) => [a.tone, a.text, a.link?.href])).toEqual([
      [
        'warning',
        'Multihelm waits for admin access to this server.',
        '/admin/#/security/access/requests'
      ],
      [
        'warning',
        'The master, flybridge-port, has not approved commands from this server yet.',
        'http://192.0.2.10/admin/#/security/access/requests'
      ],
      [
        'warning',
        'Pairing with flybridge-stbd waits for approval there.',
        'http://192.0.2.11/admin/#/security/access/requests'
      ]
    ])
  })

  it('lists nothing when all is well', () => {
    expect(attention(status({ peers: [port], master: port }), [])).toEqual([])
  })

  it('offers to ask again for the admin access here that was denied or could not be asked for', () => {
    const own = (ownAccess: Status['ownAccess']) =>
      attention(status({ peers: [port], master: port, ownAccess }), []).map((a) => [
        a.tone,
        a.text,
        a.askAgain
      ])
    expect(own({ state: 'denied' })).toEqual([
      [
        'danger',
        "Admin access to this server was denied, so Multihelm cannot write here, nor read, install or remove this server's apps. Ask again, then approve it under Security → Access Requests.",
        true
      ]
    ])
    expect(own({ state: 'failing', error: 'connect ECONNREFUSED 127.0.0.1:3000' })).toEqual([
      [
        'danger',
        'Multihelm cannot ask this server for admin access: connect ECONNREFUSED 127.0.0.1:3000',
        true
      ]
    ])
  })

  it('says why the apps of a server are not known, and what to do there', () => {
    const [here, there] = serverColumns(status({ peers: [port], master: port }))
    if (here === undefined || there === undefined) {
      throw new Error('two columns expected')
    }
    expect(appsUnknown(there, undefined)).toEqual({
      text: 'What is installed on flybridge-port is not known here yet; it shows once flybridge-port answers.',
      noOrders: false
    })
    expect(appsUnknown(there, { error: 'it runs an older Multihelm' })).toEqual({
      text: 'What is installed on flybridge-port could not be read: it runs an older Multihelm.',
      noOrders: false
    })
    expect(
      appsUnknown(there, {
        error: 'x',
        access: { state: 'waiting-approval', request: 'signalk-multihelm-self-p' }
      })
    ).toEqual({
      text: 'flybridge-port cannot read, install or remove its apps, nor restart Signal K, until its admin access to itself is approved: under Security → Access Requests there, approve signalk-multihelm-self-p.',
      link: { href: 'http://192.0.2.10/admin/#/security/access/requests', text: 'Approve there' },
      noOrders: true
    })
    expect(appsUnknown(there, { access: { state: 'denied' } })).toEqual({
      text: 'flybridge-port cannot read, install or remove its apps, nor restart Signal K: its admin access to itself was denied there. Ask for it again in Multihelm on flybridge-port, then approve it there under Security → Access Requests.',
      link: {
        href: 'http://192.0.2.10/signalk-multihelm/',
        text: 'Open Multihelm on flybridge-port'
      },
      noOrders: true
    })
    expect(appsUnknown(here, { access: { state: 'denied' } })).toMatchObject({
      text: expect.stringMatching(/was denied\. Ask for it again, then approve it/) as unknown,
      askAgain: true,
      noOrders: true
    })
    expect(appsUnknown(here, { access: { state: 'denied' } })).not.toHaveProperty('link')
    expect(appsUnknown(here, { access: { state: 'waiting-approval', request: 'r' } }).link).toEqual(
      { href: '/admin/#/security/access/requests', text: 'Approve' }
    )
    expect(appsUnknown(there, { access: { state: 'failing', error: 'timeout' } })).toEqual({
      text: 'flybridge-port cannot read, install or remove its apps, nor restart Signal K: it cannot ask itself for admin access (timeout).',
      link: {
        href: 'http://192.0.2.10/signalk-multihelm/',
        text: 'Open Multihelm on flybridge-port'
      },
      noOrders: true
    })
  })

  it('sends a server not paired yet to pairing, and keeps the other notices', () => {
    expect(consoleRoleNotice(status(), now)).toEqual({
      tone: 'warning',
      text: "No master found: this server is not paired yet. Pair it with the boat's master under Pair with another server below."
    })
    expect(
      consoleRoleNotice(status({ peers: [{ ...port, state: 'waiting-approval' }] }), now).text
    ).toMatch(/not paired yet/)
    expect(consoleRoleNotice(status({ peers: [port] }), now).text).toMatch(
      /none of the paired servers/
    )
    expect(consoleRoleNotice(status({ peers: [port], master: port }), now).tone).toBe('success')
  })
})

describe('who does what on the boat', () => {
  const column = (id: string, master = false): ServerColumn => ({
    id,
    name: id,
    here: id === 'salon',
    master,
    chosen: master,
    choosable: true,
    state: 'online',
    versions: '',
    oneWay: false
  })
  const entry = (settings: object = {}): ServerPlan => ({
    location: '',
    settings: planSettings(settings)
  })
  const charts = (version: string, over: Partial<InstalledApp> = {}): InstalledApp => ({
    name: CHARTS_PACKAGE,
    version,
    title: 'Charts',
    plugin: true,
    webapp: false,
    enabled: true,
    multihelm: {},
    ...over
  })
  const texts = (rows: TaskRow[]): Record<string, string[]> =>
    Object.fromEntries(rows.map((row) => [row.task, row.cells.map((cell) => cell.text)]))

  it('says what the master does and what each other server takes from it', () => {
    const columns = [column('salon'), column('port', true), column('stbd'), column('new')]
    const rows = whoDoesWhat(
      columns,
      {
        salon: entry(),
        port: entry(),
        stbd: entry({ autopilotFromMaster: false, alarmsFromMaster: false })
      },
      new Map([
        ['salon', [charts('2.27.1', { multihelm: { multihelmLocalCopy: true } })]],
        ['port', [charts('2.27.1')]],
        ['stbd', [charts('2.27.1', { multihelm: { multihelmFromMaster: false } })]],
        ['new', null]
      ])
    )
    expect(texts(rows)).toEqual({
      autopilot: ["Operates the master's", 'Sends to it', 'Only its own', 'Not known'],
      course: ['Same as the master', 'Sets it for the boat', 'Same as the master', 'Not known'],
      alarms: ["Its own and the master's", 'Its own', 'Its own only', 'Not known'],
      history: ["The master's", 'Its own', "The master's", 'Not known'],
      charts: [
        "Its own, a copy of the others', and the master's",
        'Its own',
        'Its own only',
        'Not known'
      ]
    })
    expect(rows[0]?.cells.map((cell) => cell.change)).toEqual([
      'settings',
      'settings',
      'settings',
      undefined
    ])
    expect(rows[4]?.cells[0]?.change).toBe('charts')
  })

  it('says so while there is no master, and when the charts provider cannot take part', () => {
    const rows = whoDoesWhat(
      [column('salon'), column('port'), column('stbd'), column('old'), column('older-multihelm')],
      { salon: entry(), port: entry({ courseFromMaster: false }) },
      new Map([
        ['salon', [charts('2.27.1')]],
        ['port', [charts('2.27.1', { enabled: false })]],
        ['stbd', []],
        ['old', [charts('2.17.0')]],
        ['older-multihelm', [charts('2.27.1', { multihelm: undefined })]]
      ])
    )
    expect(texts(rows).course?.slice(0, 2)).toEqual([
      'A course of its own, as there is no master',
      'A course of its own'
    ])
    expect(texts(rows).charts).toEqual([
      'Its own only',
      'Charts provider off',
      'No charts provider',
      'Only its own; update the charts provider to 2.18.0 or later',
      'Not known'
    ])
    expect(texts(whoDoesWhat([column('salon')], undefined, null)).charts).toEqual(['Not known'])
  })
})

describe('the apps on one server', () => {
  const column = (id: string, state: ServerColumn['state'] = 'online'): ServerColumn => ({
    id,
    name: id,
    here: false,
    master: false,
    chosen: false,
    choosable: true,
    state,
    versions: '',
    oneWay: false
  })
  const app = (name: string, version: string): InstalledApp => ({
    name,
    version,
    title: name,
    plugin: true,
    webapp: false,
    enabled: true
  })

  it('offers what the others have that it lacks or has older, newest version first', () => {
    const columns = [column('salon'), column('port'), column('stbd')]
    const apps = new Map([
      ['salon', [app('flags', '1.2.0'), app('tracks', '2.0.0')]],
      ['port', [app('tracks', '2.1.0'), app('buddy', '0.3.0'), app('flags', '1.0.0')]],
      ['stbd', [app('buddy', '0.4.0')]]
    ])
    expect(serverAppChoices(columns[0] as ServerColumn, columns, apps)).toEqual({
      installed: [app('flags', '1.2.0'), app('tracks', '2.0.0')],
      offered: [
        { name: 'buddy', title: 'buddy', version: '0.4.0', from: 'port 0.3.0, stbd 0.4.0' },
        { name: 'tracks', title: 'tracks', version: '2.1.0', here: '2.0.0', from: 'port 2.1.0' }
      ]
    })
    expect(serverAppChoices(column('new'), columns, apps)).toBeNull()
    expect(serverAppChoices(columns[0] as ServerColumn, columns, null)).toBeNull()
  })

  it('says how each order for the server went, newest first', () => {
    const state: OrdersState = {
      orders: {
        a: { server: 'port', action: 'install', name: 'flags', version: '1.2.0', at: 1 },
        b: { server: 'port', action: 'remove', name: 'buddy', at: 2 },
        c: { server: 'port', action: 'restart', at: 3 },
        d: { server: 'port', action: 'install', name: 'tracks', version: '2.0.0', at: 4 },
        e: { server: 'salon', action: 'restart', at: 5 },
        f: { server: 'port', action: 'remove', name: 'old', at: 6 }
      },
      results: {
        a: { server: 'port', state: 'done', at: 10 },
        b: { server: 'port', state: 'failed', error: 'npm says no', at: 11 },
        c: { server: 'port', state: 'done', at: 12 },
        d: { server: 'port', state: 'done', at: 13 },
        f: { server: 'port', state: 'running', at: 14 }
      }
    }
    expect(orderLines(column('port'), state).map((l) => [l.id, l.text, l.state, l.tone])).toEqual([
      ['f', 'Remove old', 'Under way', 'info'],
      ['d', 'Install tracks 2.0.0', 'Done; restart Signal K there to load it', 'success'],
      ['c', 'Restart Signal K', 'Done', 'success'],
      ['b', 'Remove buddy', 'Failed: npm says no', 'danger'],
      ['a', 'Install flags 1.2.0', 'Done', 'success']
    ])
    expect([...orderedApps(column('port'), state)]).toEqual(['tracks', 'old'])
    expect(
      sentApps(
        column('port'),
        {
          d: { server: 'port', name: 'tracks' },
          y: { server: 'salon', name: 'buddy' },
          z: { server: 'port', name: 'flags' }
        },
        state
      )
    ).toEqual(['flags'])
    const sent = { d: { server: 'port', name: 'tracks' } }
    expect(unlisted(sent, state)).toEqual({})
    expect(unlisted(sent, { orders: {}, results: {} })).toBe(sent)
    expect(orderLines(column('salon', 'offline'), state)[0]?.state).toBe(
      'Waits until salon answers again'
    )
  })
})
