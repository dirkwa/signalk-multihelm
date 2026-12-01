import { useCallback, useEffect, useRef, useState } from 'react'

import type { AppsReport } from '../installed-apps.js'
import type { ServerPlan } from '../plan.js'
import { BASE, call, errorText } from './http.js'
import {
  CHARTS_SETTINGS_URL,
  whoDoesWhat,
  type AppsUnreadById,
  type ServerAppsById,
  type ServerColumn,
  type TaskCell
} from './view.js'

const APPS_POLL_MS = 60_000

/** Each server's apps by id, from the apps report; older reports carry none. */
export function useServerApps(): {
  apps: ServerAppsById | null
  unread: AppsUnreadById
  error: string | null
  reload: () => void
} {
  const [apps, setApps] = useState<ServerAppsById | null>(null)
  const [unread, setUnread] = useState<AppsUnreadById>(new Map())
  const [error, setError] = useState<string | null>(null)
  const loads = useRef(0)
  const load = useCallback(async () => {
    const generation = ++loads.current
    try {
      const report = (await call(`${BASE}/apps`)) as AppsReport
      if (generation === loads.current) {
        const servers = report.servers ?? []
        setApps(new Map(servers.map((s) => [s.id, s.apps])))
        setUnread(
          new Map(
            servers
              .filter((s) => s.apps === null)
              .map(({ id, error, access }) => [id, { error, access }])
          )
        )
        setError(null)
      }
    } catch (e) {
      if (generation === loads.current) {
        setError(errorText(e))
      }
    }
  }, [])
  useEffect(() => {
    void load()
    const timer = setInterval(() => void load(), APPS_POLL_MS)
    return () => {
      clearInterval(timer)
    }
  }, [load])
  const reload = useCallback(() => void load(), [load])
  return { apps, unread, error, reload }
}

interface Props {
  columns: ServerColumn[]
  plan: Record<string, ServerPlan> | undefined
  apps: ServerAppsById | null
  /** Why the apps could not be read, when they could not. */
  error: string | null
  /** Opens a server's settings. */
  edit: (column: ServerColumn) => void
}

/** For the autopilot, the course, alarms, history and charts: what each server does. */
export function WhoDoesWhat({ columns, plan, apps, error, edit }: Props) {
  const rows = whoDoesWhat(columns, plan, apps)
  const cell = (column: ServerColumn, c: TaskCell) => {
    switch (c.change) {
      case 'settings':
        return (
          <button
            type="button"
            className="task-cell"
            onClick={() => {
              edit(column)
            }}
          >
            {c.text}
          </button>
        )
      case 'charts': {
        const server = column.here ? '' : column.url
        if (server === undefined) {
          return <span className="task-cell">{c.text}</span>
        }
        return (
          <a
            className="task-cell"
            href={`${server}${CHARTS_SETTINGS_URL}`}
            target="_blank"
            rel="noreferrer"
          >
            {c.text}
          </a>
        )
      }
      default:
        return <span className="task-cell muted">{c.text}</span>
    }
  }
  return (
    <article className="boat-card wide">
      <h3>Who does what</h3>
      <div className="tasks">
        <table>
          <thead>
            <tr>
              <th scope="col" />
              {columns.map((column) => (
                <th scope="col" key={column.id || column.name}>
                  {column.name}
                  {column.master && <span className="badge">Master</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.task}>
                <th scope="row">{row.title}</th>
                {row.cells.map((c, i) => {
                  const column = columns[i] as ServerColumn
                  return <td key={column.id || column.name}>{cell(column, c)}</td>
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="help">
        Tap a task to change it on that server. The charts open the charts provider&apos;s settings
        on that server, where it says whether it keeps a copy of the other servers&apos; charts and
        whether it shows the master&apos;s.
      </p>
      {error !== null && (
        <p className="banner tone-warning">
          Cannot read the servers&apos; charts settings: {error}
        </p>
      )}
    </article>
  )
}
