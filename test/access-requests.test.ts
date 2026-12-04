import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import express from 'express'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { MasterControlAccess } from '../src/master-control.js'
import { OwnServerAccess, withoutAccess } from '../src/own-access.js'
import { PeerHttpError, pollAccess } from '../src/peer-client.js'
import { MultihelmStore } from '../src/store.js'

/** A server with security that, like Signal K after a restart, knows only the requests made since. */
describe('an access request the server has forgotten', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multihelm-access-'))
  let server: http.Server
  let url = ''
  let next = 1
  const known = new Set<string>()
  /** The server takes no new device access requests, as with them switched off. */
  let refuseNew = false

  beforeAll(async () => {
    const fakeServer = express()
    fakeServer.post('/signalk/v1/access/requests', (_req, res) => {
      if (refuseNew) {
        res.sendStatus(403)
        return
      }
      const href = `/signalk/v1/requests/${String(next++)}`
      known.add(href)
      res.status(202).json({ state: 'PENDING', href })
    })
    fakeServer.get('/signalk/v1/requests/:id', (req, res) => {
      if (req.params.id === 'refused') {
        res.json({ state: 'COMPLETED', accessRequest: { permission: 'DENIED' } })
      } else if (known.has(req.path)) {
        res.json({ state: 'PENDING', href: req.path })
      } else if (req.params.id === 'missing') {
        res.sendStatus(404)
      } else if (req.params.id === 'broken') {
        res.status(500).type('text/plain').send('Proxy error: upstream not found')
      } else {
        res.status(500).type('text/plain').send('Unable to check request: not found')
      }
    })
    server = http.createServer(fakeServer)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  })

  afterAll(() => {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('is asked for again on this server, so there is always one to approve', async () => {
    const store = new MultihelmStore(path.join(dir, 'own'))
    store.saveOwnAccess({
      token: '',
      requestHref: '/signalk/v1/requests/lost',
      state: 'waiting-approval'
    })
    const access = new OwnServerAccess({
      store,
      serverId: 'backup',
      ownUrl: () => url,
      debug: () => undefined
    })
    expect(await access.token()).toBeNull()
    expect(access.waitingForApproval()).toBe(true)
    expect(access.denied()).toBe(false)
    const href = store.loadOwnAccess().requestHref ?? ''
    expect(known.has(href)).toBe(true)
  })

  it('is looked at again when the settings show it', async () => {
    const store = new MultihelmStore(path.join(dir, 'recheck'))
    store.saveOwnAccess({
      token: '',
      requestHref: '/signalk/v1/requests/lost',
      state: 'waiting-approval'
    })
    const access = new OwnServerAccess({
      store,
      serverId: 'backup',
      ownUrl: () => url,
      debug: () => undefined
    })
    access.recheck()
    await expect.poll(() => known.has(store.loadOwnAccess().requestHref ?? '')).toBe(true)
  })

  it('is asked for again on the master', async () => {
    const store = new MultihelmStore(path.join(dir, 'control'))
    store.saveControlAccess({
      masterId: 'main',
      token: '',
      requestHref: '/signalk/v1/requests/lost',
      state: 'waiting-approval'
    })
    const control = new MasterControlAccess({
      store,
      serverId: 'backup',
      currentMaster: () => 'main',
      debug: () => undefined
    })
    expect(await control.token({ id: 'main', access: { url, token: 'pairing' } })).toBeNull()
    expect(control.waitingForApproval(false)).toMatchObject({ masterId: 'main' })
    expect(control.denied()).toBe(false)
    expect(known.has(store.loadControlAccess()?.requestHref ?? '')).toBe(true)
  })

  it('counts a 404 as forgotten too', async () => {
    expect(await pollAccess({ url }, '/signalk/v1/requests/missing')).toEqual({ kind: 'gone' })
  })

  it('is kept through any other server error', async () => {
    await expect(pollAccess({ url }, '/signalk/v1/requests/broken')).rejects.toBeInstanceOf(
      PeerHttpError
    )
    const store = new MultihelmStore(path.join(dir, 'broken'))
    store.saveOwnAccess({
      token: '',
      requestHref: '/signalk/v1/requests/broken',
      state: 'waiting-approval'
    })
    const access = new OwnServerAccess({
      store,
      serverId: 'backup',
      ownUrl: () => url,
      debug: () => undefined
    })
    expect(await access.token()).toBeNull()
    expect(access.waitingForApproval()).toBe(true)
    expect(store.loadOwnAccess().requestHref).toBe('/signalk/v1/requests/broken')
  })

  it('says why when the server forgot it and takes no new one', async () => {
    const store = new MultihelmStore(path.join(dir, 'unmade'))
    store.saveOwnAccess({
      token: '',
      requestHref: '/signalk/v1/requests/lost',
      state: 'waiting-approval'
    })
    const access = new OwnServerAccess({
      store,
      serverId: 'backup',
      ownUrl: () => url,
      debug: () => undefined
    })
    refuseNew = true
    try {
      expect(await access.token()).toBeNull()
    } finally {
      refuseNew = false
    }
    expect(access.state()).toEqual({
      state: 'failing',
      error: 'the peer does not accept device access requests'
    })
    expect(store.loadOwnAccess()).toEqual({ token: '', state: 'none' })
    expect(await access.askAgain()).toBeNull()
    expect(access.state()).toMatchObject({ state: 'waiting-approval' })
  })

  it('is asked for again when the user says so after denying it', async () => {
    const store = new MultihelmStore(path.join(dir, 'refused'))
    store.saveOwnAccess({
      token: '',
      requestHref: '/signalk/v1/requests/refused',
      state: 'waiting-approval'
    })
    const access = new OwnServerAccess({
      store,
      serverId: 'backup',
      ownUrl: () => url,
      debug: () => undefined
    })
    expect(await access.token()).toBeNull()
    expect(access.state()).toEqual({ state: 'denied' })
    expect(await access.token()).toBeNull()
    expect(access.state()).toEqual({ state: 'denied' })
    expect(await access.askAgain()).toBeNull()
    expect(access.state()).toEqual({
      state: 'waiting-approval',
      request: 'signalk-multihelm-self-backup'
    })
    expect(known.has(store.loadOwnAccess().requestHref ?? '')).toBe(true)
  })
})

describe('a server that cannot be asked for access', () => {
  it('says why until it answers', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multihelm-unasked-'))
    const closed = http.createServer()
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve))
    const port = (closed.address() as AddressInfo).port
    await new Promise<void>((resolve) =>
      closed.close(() => {
        resolve()
      })
    )
    let ownUrl = `http://127.0.0.1:${String(port)}`
    const access = new OwnServerAccess({
      store: new MultihelmStore(dir),
      serverId: 'backup',
      ownUrl: () => ownUrl,
      debug: () => undefined
    })
    expect(access.state()).toBeNull()
    expect(await access.token()).toBeNull()
    expect(access.state()).toEqual({
      state: 'failing',
      error: expect.stringContaining('ECONNREFUSED') as unknown
    })
    const fakeServer = express()
    fakeServer.post('/signalk/v1/access/requests', (_req, res) => {
      res.status(202).json({ state: 'PENDING', href: '/signalk/v1/requests/1' })
    })
    const server = http.createServer(fakeServer)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    ownUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
    try {
      expect(await access.askAgain()).toBeNull()
      expect(access.state()).toEqual({
        state: 'waiting-approval',
        request: 'signalk-multihelm-self-backup'
      })
    } finally {
      server.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('without its admin access', () => {
  it('says what keeps it and what to do', () => {
    expect(withoutAccess({ state: 'waiting-approval', request: 'signalk-multihelm-self-a' })).toBe(
      "Multihelm's admin access on this server waits for approval under Security -> Access Requests (signalk-multihelm-self-a)."
    )
    expect(withoutAccess({ state: 'denied' })).toMatch(/was denied; ask for it again/)
    expect(withoutAccess({ state: 'failing', error: 'timeout' })).toBe(
      'Multihelm cannot ask this server for admin access: timeout'
    )
    expect(withoutAccess(null)).toBe('Multihelm has no admin access on this server yet.')
  })
})
