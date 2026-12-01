# Multihelm

Keeps several Signal K servers on one boat in step, one per nav station,
without depending on a single one. Every server holds a full copy of what is
replicated and works on its own; when one is off, the others carry on, and it
catches up when it comes back.

![A master server shares vessel data, metadata and services with the other servers, which replicate charts among themselves; each server may have its own NMEA 2000 connection](docs/screenshots/overview.png)

Multihelm owns the membership (finding and pairing the boat's servers) and the
transport. Other plugins register what they want replicated as a _dataset_.
The first one is
[signalk-charts-provider-simple](https://github.com/dirkwa/signalk-charts-provider-simple):
chart files and shared ENC cells.

## Pairing

Install Multihelm on every server, open the Multihelm console from the web
apps on one of them and make it the boat's master with **Make master** on its
card ([The master](#the-master)). Then, on each of the others, open the
console and:

1. **Pair** with the master under **Pair with another server**: pick it from
   the servers found on the network, or enter its address. A server on more
   than one network is listed once, at the address that answers on the
   network of this server's default route where it can; those that are
   announced but do not answer are named, not offered.
2. **Approve on the master**: log in there and approve the request
   “Multihelm on _this server_” under **Security → Access Requests**. The
   console links to it and shows the master's card as soon as it is
   approved.
3. **Allow on this server**: once paired, Multihelm asks for admin access
   to this server, to write the master's vessel data, metadata and source
   priorities here. Click **Allow** in its plugin settings, or approve it
   under **Security → Access Requests**.

A server without security needs no approval. Every plugin that uses
Multihelm shares the pairing.

A server takes over what the servers it is paired with share. Pairing a
server with the master is enough for the master's settings, history and
services; for datasets that go both ways, such as charts, pair the other
server with it too.

The console shows each paired server online or offline, with its Signal K
and Multihelm versions and why it cannot be reached, and **Unpair** or
**Pair again** on its card. Every server also shows the servers paired with
it, so the master shows the others; a server on an older Multihelm version
is not shown there until it is updated, and one gone for good can be
forgotten from its card.

Servers with SSL on are paired the same way, by their HTTPS address or their
HTTP one, which then leads to HTTPS. When no CA that Node knows has signed a
server's certificate, as when Signal K made it or
[signalk-ssl](https://github.com/dirkwa/signalk-ssl) issued it, Multihelm
trusts the certificate the server presents when it is paired: the CA's, with
signalk-ssl, so the server's renewed certificates are trusted as well. Should
the certificate change for good, or a server paired over HTTP turn SSL on,
its card in the console asks to pair it again.

Needs Signal K server 2.31 or later: peers read the replication routes with a
readonly device token.

Multihelm is enabled when it is installed.

## The console

Multihelm is also a web app: open **Multihelm** from the Signal K web apps on
any server, at a station's screen too. It shows every server of the boat side
by side, which one is the master and the plugins that run there for the whole
boat, which servers are online, and what waits for someone to act, such as an
access request to approve, with a button that leads there. Every server shows
the same boat, so the console stays at hand when the master is off. It needs
an admin login.

**Settings** on a server's card changes that server's Multihelm settings from
here: where it is on board, its place to take over as master, what it takes
over from the master and what it shares. They are kept in step as the boat
plan, with no master, so the change reaches that server within a round and
Multihelm restarts there with it, while the server is off too, as soon as it
is back. A server on an older Multihelm has no entry in the plan; change its
settings there. **Make master** on a server's card makes it the boat's master
([The master](#the-master)).

**Who does what** lists, for every server, its part in the autopilot, the
course, alarms, history and charts: the master sends to the autopilot and
sets the course, and each other server operates the master's autopilot, keeps
the master's course, sounds the master's alarms and reads the master's
history, or does its own, as its settings say. Tap an entry to change it
there. For charts it reads the settings of
[signalk-charts-provider-simple](https://github.com/dirkwa/signalk-charts-provider-simple)
on each server, whether it keeps a copy of the other servers' charts and
whether it shows the master's, and an entry opens those settings on that
server.

Pairing, the plugins that run on the master only or with the same settings
on every server, and the apps the other servers have are in the console
too. The plugin settings keep only the master setting and the request for
Multihelm's own admin access.

![A server's settings in the console, opened from its card](docs/screenshots/console-settings.png)

![The console: three servers side by side, the master with the plugin it runs for the boat, a server that only pairs with this one, the plugin lists, pairing and the apps another server has](docs/screenshots/console.png)

## Routes and waypoints

Routes, waypoints, regions and notes are the same on every server of the
boat: one made or changed at one station appears at the others within a
minute or so, and one deleted there is deleted at the others. There is no
master for them; when two stations change the same route before they hear
of each other, the change of the server with the higher server id wins.
Multihelm reads and writes them through each server's Resources API, so
they are kept by whichever resources provider the server uses, and charts
and tracks are left to their own plugins. A deletion counts once the server
announces it, as it does for every deletion through the Resources API while
Multihelm runs; a resource missing from a listing, as when its provider
fails, is not taken for deleted. When a failure leaves it unclear, a
deleted route can come back, but none is lost. Turn **Keep routes and waypoints in step** off on a server to keep
its own.

## The master

Make one server the boat's master with **Make master** on its card in the
console, on any server, or with **This server is the boat's master** in its
own plugin settings. The choice is kept in step like the boat plan, with no
master: each server sets its own master setting from it, so the server that
was the master stops being it, and a server that was off follows the choice
as soon as it is back. Each choice is numbered one past the one before, and
every server tells the others which one its setting follows; a server that
comes back still set to be the master by an older choice does not count as
the master while it catches up, so it does not take the role back. A server
on an older Multihelm does not follow the choice; set it in its own plugin
settings there.

Plugins that work on one server only (a weather router, rules,
alarms to NMEA 2000) run on the master, and the other servers use them
through it; replicated datasets do not need a master. Every server asks its
paired peers every 30 seconds whether they are set to be the master, apart
from the transfers, and a master that has not answered for two and a half
minutes no longer counts.
When several servers are set, the one with the smallest server id is the
master, and the plugin status says to set one only.

### When the master is gone

Other servers can take over while the master is gone: give each one a place
under **Take over as master when the master is gone** (first, second, ...).
When no server set to be the master has answered for three and a half
minutes, counted from a server's own start too, the reachable server with
the lowest place becomes the master,
with everything that follows the master: the plugins that run on the master
only, the autopilot, the course, the alarms, the history and the charts it
shows. When the master set by hand is back, it takes the role back.

A server becomes the master only once every server it reaches has stopped
acting as it; a server acts until its
plugins that run on the master only have stopped, and keeps trying a stop
that failed. A server that has not looked at those plugins since its start,
and has no record of them, counts as acting until it has, so approve its
own access request. A server taking over also needs the votes of most
servers: each server votes for one server at a time and keeps that vote for
a while after it last gave it, so two that share the reachable servers never
both take over. The server set by hand gets the role back the same way, with most votes, so
it waits until the servers between it and a standby have stopped voting for
that one. A server gives no vote while it, or a server it reaches, still
acts as the master for another, so a master whose plugins will not stop holds
up the handover even where the new one cannot reach it, as long as the
servers that still see it can deny the new one most votes. That is as far as
the guarantee goes: when the network splits so that the new master and most
servers no longer reach the old one, and the old one cannot stop its plugins
on its own, both may run them until it can. Its stop is a call to its own
Signal K, retried every round. A server takes over only once every paired server has heard of its place,
so a master cut off before it was set does not keep acting beside it, and it
stops the plugins that run on the master only as soon as it loses those votes,
as does any server that sees another acting.
No server takes over while a
paired server runs a Multihelm too old to say whether it acts. As soon as any server may
take over, a server is the master only while it reaches most of the boat's
paired servers, itself included; on a boat of two, the one set by hand
counts as most. A server cut off from the others, the master included,
stops the plugins that run on the master only, while the others carry on.
A boat with only one of three servers switched on therefore has no master;
leave **Never** on every server to keep the master set by hand alone. Pair
every server with every other one, so they all count the same servers.
A server that is set to be the master, or no longer is, says so when it
next asks its peers, which it does right after the setting changes, so the
role moves within seconds.

## Plugins that run on the master only

Some plugins must run on one server only: an autopilot provider, for
example, so that only one server sends commands to the autopilot. Tick them
under **Run on the master only** in the console. The
list is the same on every server: it is kept in step like the routes, so it
can be changed on any of them, and a server that becomes the master already
knows it.

Each server starts those plugins while it is the master and stops them
while another server is, through its own plugin settings, as the admin UI
does: it shows them as disabled on the other servers, and they stay so
across a restart. Their own settings are left as they are, so set them up
on every server that may become the master. While no master is found,
nothing is switched, unless this server reaches too few of the boat's
servers (see _When the master is gone_): then it stops them. While another server is the master, a plugin on the
list turned on by hand here is turned off again within a minute. Switching uses the same admin access as
taking the vessel settings over (see below), on the master too.

## Plugins on chosen servers

Some plugins should run once on the boat, but not necessarily on the master:
a database such as signalk-questdb on the server with the most room, for
example. Under **Run on chosen servers** in the console, add the plugin and
tap the servers in the order they should run it. It runs on the first of
them that is there and is stopped on all others, switched the same way as
the plugins that run on the master only. When that server has not been
heard from for about three minutes, counted from a server's own start too,
the next one on the list starts it; once the first is back for two minutes,
it takes it over again. The lists are the same on every server, with no
master, and a server not on a plugin's list stops it. A plugin taken off
**Run on chosen servers** is left as it is on every server, as one taken off
the master-only list is.

While the network is split, the servers on either side may both run such a
plugin. That is harmless for a database, each keeping its own; a plugin that
sends to a bus all servers share, such as an autopilot provider, belongs on
the master only. A plugin on that list cannot be placed as well. Put every
server on the list in pairing with the others, so each sees when one is
gone.

## Plugins with the same settings on every server

Some plugins keep everything in their plugin settings, such as
signalk-buddylist-plugin with its buddy list. Tick them under **Same
settings on every server** in the console of the server whose settings you
want to keep: that server offers them, and the others take them over. After that,
a change made on any server goes to all of them within a round, with no
master; two changes made at the same time end on the same one everywhere.
The list itself is the same on every server.

Only the plugin's own settings are shared. Whether it runs, and its logging,
stay each server's own, and a server where the plugin is not installed takes
nothing. Taking settings over restarts the plugin there, as saving them in
the admin UI does, and uses the same admin access as the vessel settings
(see below). Taking a plugin off the list leaves its settings on every
server as they are.

## Apps the other servers have

A server set up later lacks the apps the others were given over time. In its
console, **Apps on the other servers** lists the plugins and
webapps a paired server has and this one does not, those installed here in
another version, and the plugins switched off here but on elsewhere.
**Install** installs the other server's version from the App Store; restart
the server once the App Store is done, as after any install. **Not wanted
here** sets an app aside on this server only, such as a radar plugin that
belongs on the radar's server. Only package names, versions and whether a
plugin is on go between the servers. A server lists its own apps with the
same admin access as the vessel settings (see below), and a server with an
older Multihelm is shown as such.

### Apps on any server

**Apps** on a server's card lists what that server has, offers what the
other servers have that it lacks or has in an older version, and restarts
Signal K there. **Install**, **Remove** and **Restart Signal K** are orders
for that server: they go to every server like the boat plan, and only the
server they are for carries them out, through its own App Store with
Multihelm's own admin access there, while it is off too, as soon as it is
back. A restart ordered while a server is off is dropped after ten minutes,
an install or removal after a week. The sheet shows how each order went, and
reminds you to restart a server once an install or removal there is done.
Only packages the App Store offers can be installed, and Multihelm itself is
not offered for removal. An admin on any paired server can order apps on all
of them, as with the boat plan.

A server whose Multihelm has no admin access to itself can neither list nor
change its apps, and the sheet says why: the request still waits for approval
there (with a button to that server's **Access Requests**), it was denied, or
the server could not be asked. A denied request is asked for again with **Ask
again** in that server's console, which the sheet links to, without a restart.

## Data only one server sees

A server can have a source of its own that the others do not see, such as
engine data from a J1939 bus or a whole NMEA 2000 bus in the engine room. In
its **Settings** in the console, list the paths to share (one per line, `*` for any part, such as `propulsion.*`) or tick the
data connections whose every value is to be shared. Every other paired
server then shows those values, at most once a second per path and source,
under the source `multihelm.<that server>.<source>`, such as
`multihelm.engine-room-<server id>.n2k-er.23` (the server's name and its
server id, since servers left with the default host name share it), with
their units and display names.

No master is involved: each server reads the others' shared data directly
with its pairing token, so a change of master changes nothing here, and a
server that goes away only stops sending. Values under a `multihelm.` source
are never shared again, so every server may share the same paths without
anything going round in circles. A server takes no shared value for a
path it has a source of its own for, such as a bus two stations are on or a
second GPS, so every path keeps one value there; once its own source has
been quiet for 30 seconds, the shared one stands in. Sharing a whole
connection therefore adds each value only where it is missing. Only values are shared: devices on such a
bus are still operated from their own server. **Take the data the other
servers share** turns it off on a server.

The built-in **Signal K** data connection does the same between two servers
without Multihelm: on the receiving server, point it at the other one, use
**Request Access** there if it has security on, and keep the self mapping on
its default, or the data shows up as another vessel. Connect in one
direction only, or the two servers echo each other's data.

## Vessel data, metadata and source priorities from the master

The vessel is described once, on the master. The other servers take over its
vessel data from **Server -> Settings** (name, MMSI, call sign, length, beam,
draft, air height, ship type) and the metadata set for paths (display names,
units, zones, alarm limits) and the source priorities from **Data -> Source
Priorities**, and follow every change once a minute. A change made on another
server is replaced by the master's. GPS antenna positions stay with each
server, and so does the metadata of a path the master has none for, such as
a device that only one server reads; metadata the master removes goes on the
other servers too. Each of the three can be turned off per server in its
**Settings** in the console.

Source priorities name a source by its connection, such as `can0.115`, so
they match on another server only where the source comes in under the same
connection name: give the NMEA 2000 bus the same connection name on every
server. Once the master has priorities set, a server's own are replaced by
them as a whole, so groups and overrides set only there are gone, and a
source only that server has is in none of the master's groups. While none
are set on the master, each server keeps its own.

To write them so they survive a restart, Multihelm asks its own server once
for admin access: click **Allow** in its plugin settings on each server that is not
the master, or approve it under **Security -> Access Requests** there. A
server without security needs nothing. A new MMSI takes effect on that server
at its next restart, as when it is changed by hand.

## Using the master's services

A plugin can let the other servers serve what the master provides, without a
copy of their own: charts, for example. Each server then answers at
`/plugins/signalk-multihelm/master/<path>` with the master's answer, so a
browser at a station only ever talks to its own server, with its own login.

Only GET requests are forwarded, only to the paired master, and only under
the paths a plugin registered; admin and login routes never are. The master
is asked with the readonly pairing token, never with the caller's
credentials, and the route follows this server's own security: whoever may
not read here cannot read through it either. While no other server is the
master, it answers 503.

## The autopilot from every station

Only one server may send commands to the autopilot, but it should be
operated from the chartplotter at any station. On the servers that are not
the master, Multihelm serves the master's autopilot in their own Autopilot
API: it registers as their autopilot provider for the master's autopilot
devices and sends every command (engage, standby, mode, course changes,
tack, gybe, dodge) on to the master's Autopilot API. It reads the master's
autopilot state every second and publishes it on its own server, so a
chartplotter there shows it as on the master. Autopilot alarms are not
passed on yet.

Run the autopilot provider plugin on the master only (see _Plugins that run
on the master only_), so the other servers do not drive the autopilot
themselves. Commands need write access on the master: when a server first
finds an autopilot there, Multihelm asks the master for it, and the request
waits under **Security -> Access Requests** on the master until it is
approved. Its settings on the other servers show which request to approve.
On the master itself Multihelm steps aside, so its own provider serves.
Turn it off per server with **Operate the master's autopilot from this
server**.

## The course from every station

The active destination or route is the same on every server: set it at any
station, and all the others take it over. A server that is not the master
reads its own course and the master's each second. When only its own
changed, it sends it to the master, and the other servers take it over from
there; otherwise it takes the master's over. Two stations changing the course
within the same second is the one case where the master's course holds.

What is kept in step is the course as set: the destination, or the route,
its direction and the point it is on, the arrival circle and the target
arrival time. So when the master and another station both move on to the
next point at an arrival, they end on the same point, not one further. Each
server works out bearings and cross-track error from its own position, and
a leg that starts at the vessel's position starts where that server was when
it took the course over.

Sending the course to the master uses the same write access on the master as
the autopilot (see above), and taking it over the same admin access on this
server as the vessel settings. Turn it off per server with **Keep the course
the same as on the master**.

## Alarms from every station

Every active alarm on the master sounds on every station, and silencing or
acknowledging it at any station does it at all of them. A server that is not
the master reads the master's alarms each second and raises each one through
its own Notifications API, marked as the master's, so its chartplotters show
and sound it like any other. Silencing or acknowledging one here is sent to
the master, and whatever the master has silenced or acknowledged is done
here too. When the master clears an alarm, or another server becomes the
master, the alarm goes from this server as well.

Stations on the same NMEA 2000 bus see the same alarm themselves. A server
that already has an alarm of its own on a path does not show the master's
on top of it: it keeps its own and only keeps it in step, so silencing it
here silences it on the master and the other way round. Alarms are matched
by path, as each server gives its alarms ids of its own. An alarm the master
does not have stays this server's own.

This uses the same write access on the master as the autopilot (see above).
It needs the server's Notifications API with notification management on,
and does nothing otherwise. Turn it off per server with **Show the master's alarms here**.

## History from the master

While the master has a History API provider (signalk-questdb, for example),
every other server answers its own History API from the master's, so history
graphs on any station show the master's history and it is kept once on the
boat. A server with a history provider of its own keeps it; the server's
settings say which provider is the default. This stops when the master is
gone or has no history, and can be turned off per server in the plugin
settings. The master records what it receives itself. It needs Signal K
2.32.0 or later on the server that is not the master.

## Tracks from the server that records them

Run a track recorder such as the tracks plugin on one server only, on the
master's list or on a chosen server, and every other server answers its own
Track API from that server's, so a chartplotter such as Freeboard-SK shows
the same track on every station. The master is asked first; where it
records none, the first other paired server that does. On a chosen server
the track stays in one place when the master changes, where on the master's
list a new master starts a recording of its own. A server that records tracks
itself keeps its own. Import and delete tracks on the server that records
them: the others answer those as not supported. Clients that read the
tracks plugin's v1 routes find the tracks on that server only. It needs
Signal K 2.33.0 or later on both servers.

## How replication works

- Each entry of a dataset carries a counter and the server that last changed
  it. A change takes the counter one past the current one; two servers
  changing the same entry unseen tie, and the higher server id wins. Every
  server reaches the same result without a master and without clocks.
- Deletions are kept as tombstones for 30 days, so a server that was off
  follows them when it comes back.
- Files are checked by size and SHA-256, fetched with resume, and offered
  only once they have not changed for 30 seconds.
- Every server asks each paired peer for changes once a minute, and sooner
  when a plugin reports a change.

## For plugin authors

Multihelm publishes its API as the PropertyValue `multihelm`:
`{ apiVersion: 1, registerDataset, peers, serverId, role, master, onRoleChanged, registerMasterRoute, masterPath, fetchMaster }`
from its start, and
`{ apiVersion: 1 }` after its stop. Follow the last value, register your
datasets whenever the methods appear, and unregister in your own `stop()`.
The types are in [`src/api.ts`](src/api.ts). A plugin that runs on the master
only starts its work when `role()` is `'master'` and follows `onRoleChanged`.
A plugin that serves the master's data on the other servers registers the
path prefix it needs with `registerMasterRoute('/signalk/v1/api/resources/charts/')`,
hands browsers `masterPath(path)` and reads the master itself with
`fetchMaster(path)`.

```ts
app.onPropertyValues('multihelm', (values) => {
  const mh = values.at(-1)?.value
  handle?.unregister()
  handle = mh?.registerDataset?.({
    id: 'my-plugin/things',
    list: async () => [...],     // what this server holds now
    apply: async (entry) => {},  // take over a peer's entry (verified files); false keeps this server's
    remove: async (key) => true  // a peer deleted it; false keeps it here
  })
})
```

## License

Apache-2.0
