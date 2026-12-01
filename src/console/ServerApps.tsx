import { useState } from 'react'

import type { OrdersState } from '../app-orders.js'
import type { ServerApps as AppsOfServer } from '../installed-apps.js'
import { AskAgain } from './AskAgain.js'
import { BASE, errorText, send } from './http.js'
import { Sheet } from './Sheet.js'
import {
  appsUnknown,
  OWN_PACKAGE,
  orderedApps,
  orderLines,
  sentApps,
  serverAppChoices,
  type SentOrders,
  type ServerAppsById,
  type ServerColumn
} from './view.js'

interface Props {
  column: ServerColumn
  columns: ServerColumn[]
  apps: ServerAppsById | null
  /** Why its apps could not be read, when they could not. */
  unread: Pick<AppsOfServer, 'error' | 'access'> | undefined
  orders: OrdersState | undefined
  /** Orders made here that the status does not list yet; kept outside the sheet, which may close first. */
  sent: SentOrders
  /** An order was accepted with this id. */
  accepted: (id: string, name: string) => void
  /** An order was made, so the status is read again. */
  ordered: () => void
  /** This server was asked again for Multihelm's admin access. */
  asked: () => void
  close: () => void
}

/** The apps on one server: install what the others have, remove, restart, and how each order went. */
export function ServerApps({
  column,
  columns,
  apps,
  unread,
  orders,
  sent,
  accepted,
  ordered: madeOrder,
  asked,
  close
}: Props) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const choices = serverAppChoices(column, columns, apps)
  const unknown = choices === null ? appsUnknown(column, unread) : null
  const lines = orderLines(column, orders)
  const ordered = new Set([...orderedApps(column, orders), ...sentApps(column, sent, orders)])
  const offered = choices?.offered.filter((app) => !ordered.has(app.name)) ?? []

  const order = async (
    key: string,
    body: { action: 'install' | 'remove' | 'restart'; name?: string; version?: string },
    confirm?: string
  ): Promise<void> => {
    if (confirm !== undefined && !window.confirm(confirm)) {
      return
    }
    setBusy(key)
    setError(null)
    try {
      const made = await send(`${BASE}/app-orders`, 'POST', { server: column.id, ...body })
      const id = (made as { id?: unknown } | null)?.id
      const name = body.name
      if (typeof id === 'string' && name !== undefined) {
        accepted(id, name)
      }
      madeOrder()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Sheet title={`Apps on ${column.name}`} busy={busy !== null} close={close}>
      <p className="muted">
        {column.name} installs and removes them itself, from its own App Store, as soon as it
        answers. They take effect once Signal K restarts there.
      </p>
      {error && <p className="banner tone-danger">{error}</p>}
      {lines.length > 0 && (
        <>
          <h4>Ordered</h4>
          <ul className="found">
            {lines.map((line) => (
              <li key={line.id}>
                <span>
                  {line.text}
                  <small className={`help tone-text-${line.tone}`}>{line.state}</small>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {choices === null ? (
        <>
          <p className={unknown?.noOrders ? 'banner tone-warning' : 'muted'}>{unknown?.text}</p>
          {(unknown?.link ?? unknown?.askAgain) && (
            <div className="sheet-actions">
              {unknown.link && (
                <a className="button" href={unknown.link.href} target="_blank" rel="noreferrer">
                  {unknown.link.text}
                </a>
              )}
              {unknown.askAgain && <AskAgain asked={asked} />}
            </div>
          )}
        </>
      ) : (
        <>
          {offered.length > 0 && (
            <>
              <h4>On the other servers</h4>
              <ul className="found">
                {offered.map((app) => (
                  <li key={app.name}>
                    <span>
                      {app.title}
                      <small className="help">
                        {app.name} · {app.here === undefined ? '' : `${app.here} here, `}
                        {app.from}
                      </small>
                    </span>
                    <span className="row-actions">
                      <button
                        type="button"
                        className="button"
                        disabled={busy !== null}
                        onClick={() =>
                          void order(`install ${app.name}`, {
                            action: 'install',
                            name: app.name,
                            version: app.version
                          })
                        }
                      >
                        {busy === `install ${app.name}` ? 'Ordering…' : `Install ${app.version}`}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <h4>Installed</h4>
          <ul className="found">
            {choices.installed.map((app) => (
              <li key={app.name}>
                <span>
                  {app.title}
                  <small className="help">
                    {app.name} {app.version}
                    {app.enabled === false ? ' · off' : ''}
                  </small>
                </span>
                {app.name !== OWN_PACKAGE && !ordered.has(app.name) && (
                  <span className="row-actions">
                    <button
                      type="button"
                      className="button"
                      disabled={busy !== null}
                      onClick={() =>
                        void order(
                          `remove ${app.name}`,
                          { action: 'remove', name: app.name },
                          `Remove ${app.title} from ${column.name}?`
                        )
                      }
                    >
                      {busy === `remove ${app.name}` ? 'Ordering…' : 'Remove'}
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {unknown?.noOrders !== true && (
        <div className="sheet-actions">
          <button
            type="button"
            className="button"
            disabled={busy !== null}
            onClick={() =>
              void order(
                'restart',
                { action: 'restart' },
                `Restart Signal K on ${column.name}? It is gone for a minute or so.`
              )
            }
          >
            {busy === 'restart' ? 'Ordering…' : 'Restart Signal K'}
          </button>
        </div>
      )}
    </Sheet>
  )
}
