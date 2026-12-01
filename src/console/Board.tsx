import { useCallback, useEffect, useRef, useState } from 'react'

import type { ServerPlan } from '../plan.js'
import type { Status } from '../status.js'
import {
  attention,
  consoleRoleNotice,
  installedPlugins,
  keptInStep,
  offersMaster,
  placedOn,
  pluginName,
  type SavedEdits,
  shownAfterSave,
  serverColumns,
  SETTINGS_URL,
  settingsNote,
  stateText,
  type Attention,
  type DatasetLabel,
  type InstalledPlugin,
  type SentOrders,
  type ServerColumn,
  unlisted
} from './view.js'
import { Apps } from './Apps.js'
import { AskAgain } from './AskAgain.js'
import { BASE, errorText, send } from './http.js'
import { AddServer, forget, pair, unpair } from './Pairing.js'
import { PlacementCard, PlacementEditor } from './Placement.js'
import { PluginListCard, PluginListEditor, type ListName } from './PluginLists.js'
import { ServerSettings } from './ServerSettings.js'
import { ServerApps } from './ServerApps.js'
import { useServerApps, WhoDoesWhat } from './WhoDoesWhat.js'

const STATUS_URL = '/plugins/signalk-multihelm/status'
const PLUGINS_URL = '/skServer/plugins'
const STATUS_POLL_MS = 3_000
const PLUGINS_POLL_MS = 30_000

type Load =
  { state: 'loading' } | { state: 'ok' } | { state: 'login' } | { state: 'error'; text: string }

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { credentials: 'same-origin' })
  if (res.status === 401 || res.status === 403) {
    throw new LoginNeeded()
  }
  if (!res.ok) {
    throw new Error(`HTTP ${String(res.status)}`)
  }
  return res.json()
}

class LoginNeeded extends Error {}

function usePolled<T>(url: string, everyMs: number, parse: (raw: unknown) => T) {
  const [value, setValue] = useState<T | null>(null)
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  /** The number of the read the value came from; reads are numbered as they are made. */
  const [readNo, setReadNo] = useState(0)
  const reader = useRef<() => number>(() => 0)
  useEffect(() => {
    let stopped = false
    // A slow answer must not overwrite a later one that came first.
    let issued = 0
    let applied = 0
    const current = (request: number): boolean => {
      if (stopped || request <= applied) {
        return false
      }
      applied = request
      return true
    }
    const read = (): number => {
      const request = ++issued
      void getJson(url).then(
        (raw) => {
          if (current(request)) {
            setValue(parse(raw))
            setReadNo(request)
            setLoad({ state: 'ok' })
          }
        },
        (e: unknown) => {
          if (current(request)) {
            setLoad(
              e instanceof LoginNeeded
                ? { state: 'login' }
                : { state: 'error', text: e instanceof Error ? e.message : String(e) }
            )
          }
        }
      )
      return request
    }
    reader.current = read
    read()
    const timer = setInterval(read, everyMs)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [url, everyMs, parse])
  /** Reads at once, and returns the number of that read. */
  const reload = useCallback(() => reader.current(), [])
  return { value, load, readNo, reload }
}

const asStatus = (raw: unknown): Status => raw as Status

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now())
    }, 1_000)
    return () => {
      clearInterval(timer)
    }
  }, [])
  return now
}

export function Board() {
  const status = usePolled(STATUS_URL, STATUS_POLL_MS, asStatus)
  const plugins = usePolled(PLUGINS_URL, PLUGINS_POLL_MS, installedPlugins)
  const serverApps = useServerApps()
  const now = useNow()
  const [editing, setEditing] = useState<ServerColumn | null>(null)
  const [appsOf, setAppsOf] = useState<ServerColumn | null>(null)
  const [sentOrders, setSentOrders] = useState<SentOrders>({})
  const listedOrders = status.value?.appOrders
  useEffect(() => {
    setSentOrders((was) => unlisted(was, listedOrders))
  }, [listedOrders])
  const [editingList, setEditingList] = useState<ListName | 'placement' | null>(null)
  // What was just saved stands until a status read made after the save has it.
  const [saved, setSaved] = useState<SavedEdits>({})

  if (!status.value) {
    return (
      <main className="board">
        <Header />
        {status.load.state === 'login' ? (
          <p className="message">
            The console shows the boat to admins. <a href="/admin/#/login">Log in</a> and open it
            again.
          </p>
        ) : status.load.state === 'error' ? (
          <p className="message">Cannot read Multihelm's status: {status.load.text}</p>
        ) : (
          <p className="message">Loading…</p>
        )}
      </main>
    )
  }

  const s = status.value
  if (!s.running) {
    return (
      <main className="board">
        <Header />
        <p className="message">
          Multihelm is not running on this server. <a href={SETTINGS_URL}>Enable it</a>.
        </p>
      </main>
    )
  }

  const installed = plugins.value ?? []
  const role = consoleRoleNotice(s, now)
  const items = attention(s, installed)
  if (plugins.load.state === 'error' || plugins.load.state === 'login') {
    items.push({
      tone: 'warning',
      text:
        plugins.value === null
          ? "Cannot read this server's plugins, so the plugins that run on the master only are not checked."
          : "Cannot read this server's plugins just now; what is said about them may be out of date."
    })
  }
  const masterPlugins = shownAfterSave(s.masterPlugins, status.readNo, saved['master-plugins'])
  const sharedPlugins = shownAfterSave(s.sharedPlugins, status.readNo, saved['shared-plugins'])
  const columns = serverColumns(s)
  const placement = shownAfterSave(s.placement ?? {}, status.readNo, saved.placement)
  const placed = placedOn(placement, columns)
  const masterKnown = columns.some((c) => c.master)

  return (
    <main className="board">
      <Header version={s.multihelm} />
      {status.load.state !== 'ok' && (
        <p className="banner tone-danger">
          Lost the connection to this server; what follows may be out of date.
        </p>
      )}
      <AttentionList
        items={[role, ...items]}
        asked={() => {
          status.reload()
          serverApps.reload()
        }}
      />
      <section className="servers" aria-label="Servers">
        {columns.map((column) => (
          <ServerCard
            key={column.id || column.name}
            column={column}
            now={now}
            masterPlugins={[
              ...(column.master ? s.masterPlugins : []),
              ...(placed.get(column.id) ?? [])
            ]}
            installed={installed}
            plan={s.plan?.[column.id]}
            edit={() => {
              setEditing(column)
            }}
            {...(s.appOrders !== undefined && s.takesAppOrders?.includes(column.id) === true
              ? {
                  openApps: () => {
                    setAppsOf(column)
                  }
                }
              : {})}
            {...(offersMaster(column, columns)
              ? {
                  choose: async () => {
                    await send(`${BASE}/master`, 'PUT', { serverId: column.id })
                    status.reload()
                  }
                }
              : {})}
          />
        ))}
      </section>
      {!masterKnown && s.masterPlugins.length > 0 && (
        <p className="message">
          No master, so the plugins that run on the master only run nowhere:{' '}
          {s.masterPlugins.map((id) => pluginName(id, installed)).join(', ')}.
        </p>
      )}
      <section className="boat" aria-label="The whole boat">
        <WhoDoesWhat
          columns={columns}
          plan={s.plan}
          apps={serverApps.apps}
          error={serverApps.error}
          edit={(column) => {
            setEditing(column)
          }}
        />
        <PluginListCard
          name="master-plugins"
          current={masterPlugins}
          installed={installed}
          edit={() => {
            setEditingList('master-plugins')
          }}
        />
        <PluginListCard
          name="shared-plugins"
          current={sharedPlugins}
          installed={installed}
          edit={() => {
            setEditingList('shared-plugins')
          }}
        />
        {s.placement !== undefined && (
          <PlacementCard
            placement={placement}
            columns={columns}
            installed={installed}
            edit={() => {
              setEditingList('placement')
            }}
          />
        )}
        <AddServer status={s} />
        <KeptInStep datasets={keptInStep(s.datasets, installed)} />
        <Apps />
      </section>
      {editingList === 'placement' && (
        <PlacementEditor
          placement={placement}
          masterPlugins={masterPlugins}
          columns={columns}
          installed={installed}
          saved={(value) => {
            const read = status.reload()
            setSaved((edits) => ({ ...edits, placement: { value, read } }))
          }}
          close={() => {
            setEditingList(null)
          }}
        />
      )}
      {editingList !== null && editingList !== 'placement' && (
        <PluginListEditor
          key={editingList}
          name={editingList}
          current={editingList === 'master-plugins' ? masterPlugins : sharedPlugins}
          installed={installed}
          saved={(name, ids) => {
            const read = status.reload()
            setSaved((edits) => ({ ...edits, [name]: { value: ids, read } }))
          }}
          close={() => {
            setEditingList(null)
          }}
        />
      )}
      {appsOf && (
        <ServerApps
          key={appsOf.id}
          column={columns.find((c) => c.id === appsOf.id) ?? appsOf}
          columns={columns}
          apps={serverApps.apps}
          unread={serverApps.unread.get(appsOf.id)}
          orders={s.appOrders}
          sent={sentOrders}
          accepted={(id, name) => {
            setSentOrders((was) => ({ ...was, [id]: { server: appsOf.id, name } }))
          }}
          ordered={() => {
            status.reload()
          }}
          asked={() => {
            status.reload()
            serverApps.reload()
          }}
          close={() => {
            setAppsOf(null)
          }}
        />
      )}
      {editing && s.plan?.[editing.id] && (
        <ServerSettings
          key={editing.id}
          serverId={editing.id}
          name={editing.name}
          here={editing.here}
          plan={s.plan[editing.id] as ServerPlan}
          close={() => {
            const session = editing
            setEditing((current) => (current === session ? null : current))
          }}
        />
      )}
      <p className="footer">
        <a className="button" href={SETTINGS_URL}>
          Plugin settings of this server
        </a>
      </p>
    </main>
  )
}

function Header({ version }: { version?: string | undefined }) {
  return (
    <header>
      <h1>Multihelm{version && <span className="version"> {version}</span>}</h1>
    </header>
  )
}

interface ActionProps {
  label: string
  busyLabel: string
  action: () => Promise<unknown>
  /** Asked before acting, for what cannot be taken back with one tap. */
  confirm?: string
}

function ActionButton({ label, busyLabel, action, confirm }: ActionProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const start = async (): Promise<void> => {
    if (confirm !== undefined && !window.confirm(confirm)) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        type="button"
        className="button"
        disabled={busy}
        onClick={() => {
          void start()
        }}
      >
        {busy ? busyLabel : label}
      </button>
      {error && <p className="banner tone-danger">{error}</p>}
    </>
  )
}

function AttentionList({ items, asked }: { items: Attention[]; asked: () => void }) {
  return (
    <section className="attention" aria-label="Needs attention">
      {items.map((item) => (
        <div className={`attention-item tone-${item.tone}`} key={item.text}>
          <span>{item.text}</span>
          {item.link && (
            <a className="button" href={item.link.href} target="_blank" rel="noreferrer">
              {item.link.text}
            </a>
          )}
          {item.askAgain && <AskAgain asked={asked} />}
        </div>
      ))}
    </section>
  )
}

interface ServerCardProps {
  column: ServerColumn
  now: number
  masterPlugins: string[]
  installed: InstalledPlugin[]
  plan: ServerPlan | undefined
  edit: () => void
  /** Makes this server the boat's master; offered only when set. */
  choose?: () => Promise<void>
  /** Opens what is installed there; offered only when the console can order apps. */
  openApps?: () => void
}

function ServerCard({
  column,
  now,
  masterPlugins,
  installed,
  plan,
  edit,
  choose,
  openApps
}: ServerCardProps) {
  return (
    <article className={`server state-${column.state}${column.here ? ' here' : ''}`}>
      <div className="server-head">
        <span className="dot" aria-hidden="true" />
        <h2>{column.name}</h2>
        {column.master && <span className="badge">Master</span>}
      </div>
      {plan && plan.location !== '' && <p className="server-location">{plan.location}</p>}
      <p className="server-state">{stateText(column, now)}</p>
      {column.versions !== '' && <p className="server-versions">{column.versions}</p>}
      {column.oneWay && (
        <p className="server-note">Pairs with this server; this server does not pair with it.</p>
      )}
      {column.chosen && !column.master && (
        <p className="server-note">
          {column.state === 'online'
            ? "Chosen to be the master; the role moves to it once the boat's servers agree."
            : "Chosen to be the master; the role moves to it once it answers again and the boat's servers agree."}
        </p>
      )}
      {masterPlugins.length > 0 && (
        <div className="roles">
          <h3>Runs here for the boat</h3>
          <ul>
            {masterPlugins.map((id) => (
              <li key={id}>{pluginName(id, installed)}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="server-actions">
        {plan && (
          <button type="button" className="button" onClick={edit}>
            Settings
          </button>
        )}
        {openApps && !column.oneWay && (
          <button type="button" className="button" onClick={openApps}>
            Apps
          </button>
        )}
        {choose && (
          <ActionButton
            label="Make master"
            busyLabel="Making master…"
            confirm={`Make ${column.name} the boat's master? The plugins that run on the master only move there.`}
            action={choose}
          />
        )}
        {!column.master && !column.choosable && column.state === 'online' && (
          <p className="muted">
            Its Multihelm is too old to be made the master from here; update it, or set it in its
            own plugin settings.
          </p>
        )}
        {!column.here && (!plan || column.oneWay) && (
          <p className="muted">{settingsNote(column, plan !== undefined)}</p>
        )}
        {column.oneWay && column.pairUrl !== undefined && (
          <ActionButton
            label={`Pair with ${column.name}`}
            busyLabel="Pairing…"
            action={() => pair(column.pairUrl ?? '')}
          />
        )}
        {column.state === 'needs-pairing' && column.url !== undefined && (
          <ActionButton
            label="Pair again"
            busyLabel="Pairing…"
            action={() => pair(column.url ?? '')}
          />
        )}
        {column.oneWay && column.state === 'offline' && (
          <ActionButton
            label="Forget"
            busyLabel="Forgetting…"
            confirm={`Take ${column.name} off the board? It comes back once it asks this server again.`}
            action={() => forget(column.id)}
          />
        )}
        {!column.here && !column.oneWay && column.url !== undefined && (
          <ActionButton
            label="Unpair"
            busyLabel="Unpairing…"
            confirm={`Stop taking over what ${column.name} shares?`}
            action={() => unpair(column.url ?? '')}
          />
        )}
      </div>
    </article>
  )
}

function KeptInStep({ datasets }: { datasets: DatasetLabel[] }) {
  return (
    <article className="boat-card">
      <h3>Kept in step</h3>
      {datasets.length === 0 ? (
        <p className="muted">Nothing registered.</p>
      ) : (
        <ul>
          {datasets.map((dataset) => (
            <li key={dataset.id}>
              {dataset.name}
              {dataset.detail && <small className="help">{dataset.detail}</small>}
            </li>
          ))}
        </ul>
      )}
    </article>
  )
}
