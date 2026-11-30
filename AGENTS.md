# Signal K Multihelm

Signal K server plugin that keeps the servers of one boat in step: it finds
and pairs them, replicates the datasets other plugins register (with no
master), and tells plugins which server is the boat's master, which the user
sets by hand on one server (see `README.md`).

## Module map (`src/`)

- `index.ts` — plugin lifecycle; publishes the `multihelm` PropertyValue.
- `config.ts` — the settings schema; the panel uses its type.
- `status.ts` — the `status` route's JSON, which the panel reads.
- `api.ts` — the API other plugins use. Additive changes only; `apiVersion`
  changes only with a change consumers must know about.
- `multihelm.ts` — `Multihelm`: datasets, rounds with each peer, serving,
  pairing. All work goes through one queue.
- `library.ts` — pure version rules: listing → versions and tombstones,
  manifests, recording a peer's entry.
- `store.ts` — state in the data dir: server id, peers (mode 0600, they hold
  tokens), one library per dataset, the paths whose metadata follows the
  master, the servers paired with this one, the apps not wanted here.
- `peer-client.ts` — HTTP to peers: hello, manifest, file with `Range`
  resume, device access requests. `locatePeer()` works out, when pairing,
  the HTTPS address an HTTP one leads to and the certificate to trust a
  server by that no known CA vouches for; peers keep it as `ca`.
- `routes.ts` — readonly `hello`/`manifest`/`file`/`shared-data`/`installed`
  and `master/*` via `router.access`; admin `status`, `peers`, `paired-by`,
  `run`, `master-plugins`, `shared-plugins`, `apps`, `apps/hidden`,
  `plan/<id>`, `master`, `app-orders`. `hello` notes the server asking,
  from its query.
- `master-proxy.ts` — `MasterProxy`: on a member, serves the master's GET
  answers under the prefixes plugins registered, with the pairing token.
- `history-from-master.ts` — `MasterHistory`: on a member, a History API
  provider that reads the master's, registered only while the master has
  one.
- `tracks-from-recorder.ts` — `RecorderTracks`: on a server where no other
  plugin is a track provider, a Track API provider that reads the paired
  server that records tracks (the master first, then by server id), with
  the pairing token; read only. Only that server's recording provider is
  asked (`provider=`), never a Multihelm there, so no request goes back and
  forth between two servers.
- `discovery.ts` — mDNS browse for `_signalk-http(s)._tcp`: one entry per
  instance name, its addresses ranked by whether they answer `/signalk`
  (`answersAt`, asked each minute), then by this server's networks, the
  default route's first (`/proc/net/route`: its gateway's network, or its
  interface's for a route without one), then HTTPS. A service or an address
  not announced for `FORGET_AFTER_MS`, or taken back by its goodbye, is
  dropped.
- `vessel-settings.ts` — the vessel data and path metadata the user set,
  read from the server's base deltas (`app.config.baseDeltaEditor`).
- `source-priorities.ts` — the source priorities the user set, in the shape
  of `/skServer/priorities`, read from `app.config.settings`; peers get them
  in `vessel-settings`.
- `resources-dataset.ts` — the `signalk-multihelm/resources` dataset:
  routes, waypoints, regions and notes through `app.resourcesApi`, one
  mirror file each under the data dir; waits for a write to be stored. A
  listing only adds and updates: the Resources API drops failing providers
  from it, so deletions come from the server's null deltas on
  `resources.<type>.<id>`.
- `follow-master.ts` — `MasterFollower`: on a member, takes those over from
  the master and writes what differs through this server's own REST API
  (`/skServer/vessel`, meta PUT/DELETE, `/skServer/priorities`) with an
  admin device token on itself.
- `own-access.ts` — `OwnServerAccess`: the admin device token on this
  server itself, asked for once, for what Multihelm writes through its REST
  API. `state()` says what keeps it (waiting for approval, denied, or the
  server could not be asked, with why); `askAgain()` asks once more after a
  denial, as `POST /own-access` from the console does.
- `master-plugins.ts` — the plugins that run on the master only: the list
  (`PluginList`), kept in step as the `signalk-multihelm/settings` dataset, and
  `MasterOnlyPlugins`, which switches them through `/plugins/<id>/config`
  once the role is known, and not at all while no master is found.
- `placement.ts` — the `signalk-multihelm/placement` dataset, one meta-only
  entry (`plugins`: plugin id → server ids in order), and `placedHere`,
  which says whether a placed plugin runs on this server from when the
  servers before it were last seen (`Multihelm.lastSeen`) and since when
  they are back (`UpSince`). `MasterOnlyPlugins` switches them with a
  per-plugin `wanted`; a plugin on the master's list is never placed.
- `shared-config.ts` — `SharedPluginConfig`: the
  `signalk-multihelm/plugin-config` dataset, one entry per plugin on the
  `signalk-multihelm/shared-plugins` list (a `PluginList`), its file the
  plugin's `configuration`, read and written through `/plugins/<id>/config`
  with the own admin token. Only the server where a plugin was added offers
  it at first (`seed`); the others wait for a peer's copy.
- `shared-data.ts` — data only one server sees, shared without a master:
  `DataSharer` streams the values of the paths and connections set to be
  shared as server-sent events at `shared-data` (latest per path and
  source, once a second); `SharedDataReceiver` reads that stream from every
  peer whose `hello` says `shares`, with the pairing token, and puts the
  values in under `multihelm.<peer>.<source>`, except where this server has
  a fresh source of its own for the path (`withoutOwn`). Values under a
  `multihelm.` source, or Multihelm's own, are never shared again.
- `master-control.ts` — `MasterControlAccess`: this server's readwrite
  device token on the master, for the commands a station sends there; one
  request at a time, kept per master.
- `autopilot-from-master.ts` — `MasterAutopilot`: on a member, registers
  as the autopilot provider for the master's devices and sends every command
  to the master's Autopilot API with the control token there (asked
  for when an autopilot is first found); publishes the master's state each
  second. Steps aside (`autopilotApi.unRegister`) the moment this server
  becomes the master, before its own provider starts.
- `course-from-master.ts` — `MasterCourse`: on a member, keeps the course
  (destination or route with its point, arrival circle, arrival time) the
  same as the master's through both Course APIs each second: a change made
  here alone goes to the master with the control token, anything else takes
  the master's over with the own admin token. The setting is compared and
  written, never the action, so arrivals do not advance twice.
- `alarms-from-master.ts` — `MasterAlarms`: on a member, raises each active
  alarm of the master through `app.notifications`, marked with
  `data.multihelmMaster`, unless this server has an alarm of its own on the
  path; silence and acknowledge go both ways, the master's with the control
  token. Matched by path, since notification ids are per server.
- `installed-apps.ts` — the plugins and webapps on each server:
  `LocalApps` reads this server's from `/skServer/plugins` and
  `/skServer/webapps` with the own admin token (kept a minute) and serves
  them to peers at `installed`, with each plugin's true-or-false
  `multihelm…` settings (how the charts provider shares charts), or a 503
  that names what keeps its own admin access (`access`, read by
  `parseNoAccess`), so the console can say why and what to do there;
  `AppsOverview` reads every answering peer's and `compareApps` lists what
  is missing here, in another version, or off here, leaving out what the user set aside on this server
  (`hidden-apps.json`). The console installs through the App Store's route.
- `app-orders.ts` — the `signalk-multihelm/app-orders` dataset: one entry
  per order (`order-<id>`: install, remove or restart, for one server) and
  per result (`result-<id>`, written only by that server), so orders made
  at the same time on two servers never overwrite each other. `AppOrders`
  carries out this server's orders one at a time, oldest first, through
  `OwnAppStore` (the App Store routes with the own admin token; done when
  the install log or the package on disk says so). A restart is recorded as
  done before it is made, so it is not made again after it.
- `configpanel/` — the settings panel the admin UI shows in place of the
  schema form (Module Federation, `vite.panel.config.ts`): the master
  setting, Multihelm's own access request and a link to the console;
  everything else is in the console. It uses the admin UI's React through
  `host-shim/`, never a copy of its own, and reaches the server modules by
  type imports only. `view.ts` holds what can be tested without a browser;
  `install-watch.ts` follows App Store installs through the server events.
- `plan.ts` — `BoatPlan`: the `signalk-multihelm/plan` dataset, one
  meta-only entry per server (`server-<id>`: location and every setting but
  `master`). Each server applies only its own entry, through
  `savePluginOptions` and a restart of itself; `onStart` decides whether the
  plugin settings or the plan wins, from `applied.json`, the settings it
  last applied or published.
- `boat-master.ts` — `BoatMaster`: the `signalk-multihelm/master` dataset,
  one meta-only entry `master` (`{ serverId, term }`, `''` for none), the
  boat's choice of master. Each server applies it to its own `master`
  setting (`masterOnStart`, and on every change), from which the election
  reads as before; a `master` changed in the plugin settings is published as
  the next term. A peer's choice is taken only over an older one (the later
  term, then the larger server id); otherwise `apply` keeps this server's,
  which goes back to the peers. Applying it awaits the saved setting, so a
  failed save fails `apply` and the next round tries again. A choice still
  to be applied waits in `pending.json`, for the restart applying it
  causes; `master.json` holds the one applied, the one listed. A start
  whose setting follows the pending choice moves it over. A peer's choice
  older than the pending one applies that first and offers it back; one
  made here that fails leaves the pending one as it was. A save in a run
  that was replaced meanwhile fails.
  `applied.json` holds the setting and the term it follows.
- `console/` — the console web app Signal K serves from `public/`
  (`vite.console.config.ts`, built after the panel, which empties
  `public/`): every server side by side, read from `status`. It bundles its
  own React, as it runs on its own page; `view.ts` holds what can be tested
  without a browser. Pairing (`Pairing.tsx`), the plugin lists
  (`PluginLists.tsx`), the apps overview (`Apps.tsx`) and who does what
  for the boat (`WhoDoesWhat.tsx`, from the plan and the apps report) and
  each server's apps (`ServerApps.tsx`, orders through `POST app-orders`)
  live here, editors open in a modal `Sheet`. **Settings** on a server's
  card writes that server's plan entry through `PUT plan/<id>`; **Make
  master** chooses that server through `PUT master`.

## Contracts other software depends on

- **Plan entries** go between servers that may run different Multihelm
  versions: `PlanSettingsSchema` requires today's settings, so a setting
  added later must be optional there, or a server on the new version
  rejects the entries of older ones.

- **The `multihelm` PropertyValue and `api.ts` types.** Consumers act on the
  last value; `{ apiVersion: 1 }` without methods means stopped.
- **Peer routes and their JSON** (`hello`, `manifest`, `file`,
  `vessel-settings`, `shared-data`, `installed`) between
  servers that may run different Multihelm versions: grow by addition and
  bump `PROTOCOL` only for a breaking change. A server asking for `hello`
  says who it is in the query (`from`, `name`, `signalk`, `multihelm`),
  which older peers ignore.
- **The master** is the server set to be it with the smallest server id,
  among this one and the paired peers whose `hello` said `master: true`
  within `MASTER_STALE_MS`, leaving out those whose `masterTerm` is below
  the highest any of them said (one that says none counts). While none has said so within `TAKEOVER_MS`,
  it is the server with the lowest `standby` place. Once any server may take
  over, a server counts a master only while it sees most of the paired
  servers (a tie goes to the side with the one set by hand), and it acts as
  the master only once no peer's `hello` says `acting` (older peers: `master`).
  A server acts until its master-only plugins have stopped, and while it has
  not looked at them without a usable record of them. Taking over needs
  `TAKEOVER_MS` without a master answer since this server's start, every
  paired peer saying `acting` and, in `seesStandby`, this server's current
  `standby` place, and most servers' `elects` votes, its own
  included, counted for `VOTE_COUNT_MS` from when it asked and held by the
  voter for `VOTE_HOLD_MS`; a server gives no vote while it, or a peer it
  sees, acts for another. The one set by hand needs those votes too
  while any server may take over, a tie counting for it; a peer's
  `standby` is kept in the peers file so a restart still knows.
  Every server must reach the same answer.
- **A file is served only if its dataset lists it**, and only while it still
  has the size and time that were hashed.
- **`master/*` forwards only** GET, only to the paired master, only under a
  registered prefix, with the pairing token and none of the caller's
  credentials; admin and access routes are never registrable. It sits
  behind this server's own security, so it gives no one more than they may
  read here.

## Gotchas

- **Schema defaults are not applied at runtime**: `start()` gets `{}` for a
  plugin never configured, so `master` counts only when it is `true`.
- **No install scripts.** Runtime dependencies stay pure JS (`typebox`,
  `multicast-dns`).
- **ESM.** Relative imports carry the `.js` extension; the entry is
  `export default function (app)`.
- **Files a round just received are new**, so an entry whose files changed
  waits the settle time before it goes out again; a change of meta alone
  does not wait.

## Code style

- **Code explains itself.** Names and small functions carry the meaning;
  a comment says why, never what, and only where the code cannot. No
  docstrings for their own sake, no long or echo comments.

## Commands

- `npm run format` — prettier + eslint --fix
- `npm run ci-lint` — read-only lint + format check (what CI runs)
- `npm run typecheck` — tsc over `src/` and `test/`, and over the panel and
  the console
- `npm run build` — Vite → `plugin/index.js`, then the panel and the console
  → `public/`; type errors fail it
- `npm test` — vitest
- `npm run build:all` — all of the above, run before every commit

## Workflow

- Conventional commits and PR titles: `<type>(<scope>): <subject>`.
- One logical change per PR. Never bump the version by hand; release-please.
- Branch names use hyphens, no `/`.
- No AI attribution in commits or PRs.
