# Cloud sync

An optional uTerm account that keeps diagrams, data models, projects and tasks in step between your own computers. uTerm stays local-first: without an
account nothing here runs and nothing leaves the computer. This is not collaboration; it is one person, several computers.

## What is synced (and what never is)

| Synced | Never leaves the computer |
|---|---|
| Diagrams (flows) and their zooms | Terminals, agent sessions and their history |
| Data models (ER) | Database connections and their passwords |
| The folders that hold them | Source code, working directories |
| Projects, their documents and (optional) attachments | API keys, tokens, settings, open tabs |
| Tasks, with their checklist, notes, tags and references | Folder paths of this computer, tag colours |

The API refuses any resource type that is not registered (its type registry, in the server project), so this is enforced on the server too,
not only in the app. A diagram goes up when you choose **Sync to the cloud** (or **Sync all**). Syncing a
diagram also syncs its zooms, the diagram it hangs from, and the folders above it, because the cloud needs those to place it.
A project has its own sync switch, on by default for a new one while a destination is set up. A task follows its project; tasks with no
project have a switch of their own, on by default.

## Parts

```
desktop (Electron)                              api (NestJS)                  MySQL
  SQLite  ── working copy / cache   ── REST ──►  resources, auth     ───────►  source of truth
  cloud engine (main process)       ◄─ WebSocket ─ events (no writes)
```

The server is its own project, **uTerm Pro** (private repository `uterm-pro`, folder `api/`: NestJS 10, TypeScript, TypeORM + MySQL, zod, ws). It is not part of this repository; the app only needs its address. The desktop side, in this repository, is `desktop/src/main/cloud/`:
`api.ts` (HTTP client, renewable token), `login.ts` (browser sign-in), `realtime.ts` (the one WebSocket),
`engine.ts` (the sync rules), `service.ts` (account state). Local state is in SQLite schema v9: `cloud_link`, `cloud_conflict`, `cloud_state`.

## Sign-in

Google through the system browser (RFC 8252), server-mediated so the OAuth client secret never reaches the app:

1. The app listens on `127.0.0.1:<random port>` and opens `GET /v1/auth/google/start?challenge&port&state` (PKCE S256).
2. The API redirects to Google. Google returns to `GET /v1/auth/google/callback` on the API (the only redirect URI Google needs to know).
3. The API creates the user on the first login, then redirects the browser to `http://127.0.0.1:<port>/callback?code&state` with a
   single-use code valid for 60 seconds, bound to the PKCE challenge.
4. The app trades `code + verifier` at `POST /v1/auth/token` for an access token (JWT, 15 min) and a refresh token (60 days, rotated on every
   use; replaying an old one revokes the whole session). That call also registers the device.
5. The refresh token is stored with the same key store as the other secrets (`cloud:refresh`, Electron `safeStorage`). The access token lives in memory only.

Sign-out revokes the device on the server and forgets the token. Removing a device from another computer closes its socket at once.
The Google OAuth client is a "Web application" client; set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the API and register
`<PUBLIC_URL>/v1/auth/google/callback` as an authorized redirect URI.

## Data model (MySQL)

`users`, `devices`, `refresh_tokens`, `auth_codes`, and one generic table `resources`:

`id` (UUID, the same on every computer), `owner_id`, `type` (`folder` | `diagram` | `project` | `document` | `attachment` | `task`), `name`, `folder_id`, `parent_id`, `meta` (JSON, small),
`content` (JSON snapshot), `content_hash`, `version`, `meta_rev`, `created_at`, `updated_at`, `deleted_at` (a tombstone, kept 30 days so other
computers learn of the removal), `last_device_id`.

Two counters on purpose: **`version`** moves when the content changes and is the optimistic-concurrency token; **`meta_rev`** moves when the
name, folder or parent changes and is last-write-wins (cheap to redo, and not worth a conflict dialog). A new kind of resource is a new entry in the type registry; the tables, endpoints, ownership checks and channels need no change.

## REST

All under `/v1`, `Authorization: Bearer <access token>`, every query scoped to the token's user (another user's id answers 404, like a missing one).

| | |
|---|---|
| `GET /resources?since=<ms>` | the index: everything that exists plus recent tombstones, with no content |
| `GET /resources/:id` | one resource with its content (410 if removed) |
| `POST /resources` | create with a client-chosen UUID; repeating the same call is harmless |
| `PUT /resources/:id/content` `{baseVersion, content}` | save a snapshot, **only if the server still holds `baseVersion`** |
| `PATCH /resources/:id` | rename / move (bumps `meta_rev`) |
| `DELETE /resources/:id` | tombstone; a diagram takes its zooms, a folder's contents move up one level |
| `GET /me`, `GET /devices`, `DELETE /devices/:id`, `POST /auth/logout` | account |

The save is one atomic statement, `UPDATE … WHERE id = ? AND owner_id = ? AND version = ? AND deleted_at IS NULL`; there is no read-then-write.
When it matches nothing the answer is `409 version_conflict {currentVersion}`, unless the server already holds exactly this content (a retry
whose answer was lost), which is a success. Writes go through REST so they are acknowledged and ordered; the WebSocket only announces.

## WebSocket

`wss://…/v1/ws`. First frame `{t:'hello', token}` within 5 s (else close 4408); a bad token closes 4401; browsers (any `Origin`) are refused.

```
→ {t:'sub', ch:'user'}                       ← {t:'subbed'} then {t:'ev', ch:'user', kind:'created'|'meta'|'deleted', id, …}
→ {t:'sub', ch:'res', id, since:<version>}   ← {t:'subbed', version} then {t:'ev', ch:'res', id, version, by, content?}
→ {t:'unsub', ch:'res'}
```

At most one user subscription and one resource subscription per socket. Ownership of `id` is checked server-side. Resource events carry the
snapshot when it is ≤ 256 KB, otherwise the app fetches it over REST. **No gap between the REST read and the subscription:** the server registers
its listener first, then compares the version it holds with the `since` the client sent, and if it is ahead it sends the missing version as a
catch-up event. So the client reads over REST, subscribes with the version it read, and loses nothing in between. Reconnecting does the same.

## Desktop behaviour

- **The diagram on screen is the only live one.** Opening or switching a tab (and leaving the module) calls `sync:activate`. The engine first
  sends and confirms what is pending for the previous diagram, leaves its channel, fetches the new one over REST, updates SQLite, then joins its channel.
  Inactive tabs hold no subscription.
- **Editing:** the canvas still saves to SQLite as before (450 ms). The engine uploads one second after the last change, with `baseVersion` = the
  version it last knew. The answer gives the new version and the link records the hash of what was confirmed. A diagram is shown as **Synced**
  only when the cloud confirmed the exact content; with pending edits it shows **Syncing…** or **Offline: saved here**. A failed upload is retried
  (3 s, doubling to 1 min) and again when the connection returns. Nothing local is ever discarded because of a network failure.
- **Incoming change** over a clean local copy is applied and the open canvas reloads. Over unsent edits it is a **conflict**.
- **Conflict:** neither side is overwritten. The local copy stays, the cloud's is stored aside, the diagram shows *Conflict* and a dialog
  offers **Keep mine** (saved on top of the cloud's current version) or **Use the cloud's** (your version is first saved as a separate local
  diagram, "… (my version)"). No merge.
- **The list** (new, renamed, moved, removed diagrams and folders) follows the user channel. A diagram that appears from another computer is
  empty locally until opened, which is when its content is fetched. The local database may lag behind by design; MCP tools read the local copy.
- **Removing** a synced diagram removes it from the cloud and from your other computers. One with unsent edits on another computer is kept
  there, no longer synced. **Stop syncing** keeps the local copy and the cloud copy and remembers to ignore it; **Remove from the cloud** deletes the cloud copy.
- **Signing in as someone else** unlinks everything (the diagrams stay, local). The same account on a new computer simply downloads its list.

## Tasks

One resource per task (`desktop/src/main/cloud/taskSync.ts`, SQLite `task_links`). Unlike diagrams, two changed copies are merged field by
field against the last version both agreed on: checklist, tags, references and notes merge item by item, the rest of the history only
grows, and only a title or description changed differently on both sides becomes a conflict to choose.

## Shared folder (no account, no internet)

The folder is for people whose computers cannot reach the cloud (a corporate proxy) but can reach one folder, such as a Mac's folder mounted on a Linux
machine with sshfs. It speaks the same calls as the API (`RemoteApi` in `desktop/src/main/cloud/api.ts`), so the engine, the opt-in rule, the
conflict dialog and the interface are the same; only the transport changes (`folderRemote.ts`, `folderRealtime.ts`).

A computer can use the cloud, a shared folder, or **both at once**. Each destination has its own engine, links, versions and conflicts (`cloud_*` and `folder_*` tables). A synced diagram goes to every destination set up on the computer, and what arrives from one is passed on to the other, so a computer with both is the bridge between one that only reaches the folder and the ones that only reach the cloud. The bridge works only while that computer runs uTerm. Content is fetched as it changes (not only when opened) from the folder, and from the cloud when a folder is also set up. A change made on another cloud computer to a diagram that is not on screen reaches the bridge when it reconnects or on **Sync now**. A copy that has not been fetched yet is never passed on, and a removal on one side keeps a diagram the other side has not sent yet.

```
<root>/.uterm-sync.json        marks a sync folder and says which one it is ({ format, id })
<root>/items/<id>.json         the resource as the API would return it, without content (version, metaRev, name, folder, tombstone, ...)
<root>/content/<id>.<v>.json   the content of version <v>; written once, never changed
<root>/.locks/<id>/            held (mkdir is atomic) while one computer changes that resource
```

- **Atomic and versioned.** Files are written under a temporary name and renamed into place. A save is checked against the version it was based on
  while the resource is locked, and refused with the API's own `409 version_conflict` otherwise. A lock older than 60 s is taken over.
- **Removals** leave a tombstone for 30 days, like the cloud; a diagram takes its zooms with it, a folder moves what was inside up one level.
- **It must really be there.** Every call first reads the marker. A folder that is missing, unmounted, not marked, or a different one from the one
  this computer used before is treated as unreachable ("Offline: saved here"), and nothing is ever created in its place. Choosing a folder is only
  allowed for an empty one (or one that already is a sync folder).
- **How often** is a per-computer choice (`folderEvery`, seconds; the list is read at least 30 s apart). With 0 (manual, the default) the folder is behind a gate: calls fail as unreachable, so edits stay pending, and "Sync now" (or another action of the person) opens it, waits for the uploads and closes it.
- **Looking instead of listening.** There is no push: every 3 seconds the link is checked and the diagram on screen is read, the whole list every
  30 seconds, and **Sync now** looks immediately. An edit on one computer shows on the other within a few seconds if it has that diagram open.
- **Nothing is replaced by surprise.** A diagram that already exists here and also in the folder, but is not linked (it was synced before and then
  unlinked, or the folder was chosen again), is linked without touching its content; the first save meets the folder's version and either links
  (same content) or becomes a conflict. This rule applies to the cloud too.
- **Limits.** Locks compare file times across computers, so clocks should agree within a minute. A network file system that does not rename over
  an existing file atomically is not supported (sshfs to a macOS or Linux server is). Two computers are the target; there is no merge.

## Configuration

The cloud address is set in the account window (the tile at the bottom of the left bar; https only, `http://` only for this computer). `UTERM_CLOUD_URL` provides a default.
The API settings are documented in the server project. In production it refuses to start with `AUTH_DEV_LOGIN=true` or without Google credentials.

## Running it locally

The server lives in the `uterm-pro` repository (`api/`, see its README). With it running, point the desktop at it:
`UTERM_CLOUD_URL=http://127.0.0.1:4170 UTERM_CLOUD_DEV_EMAIL=you@example.com` (the API started with `AUTH_DEV_LOGIN=true`, which enables
`GET /v1/auth/dev/start?email=…`: the same flow with no Google, development only). End-to-end test with two simulated computers:
`UTERM_LIVE_API=http://127.0.0.1:4170 npx vitest run tests/live` (from `desktop/`, on an empty database).

## Going to production (checklist)

A domain with HTTPS for the API (WSS follows); the Google OAuth client with `<PUBLIC_URL>/v1/auth/google/callback` registered; a dedicated MySQL
schema and a user limited to it; `NODE_ENV=production`, `TRUST_PROXY=true` behind a proxy such as Caddy, `DATABASE_SSL=true` for a remote MySQL.
One API process is assumed (the event hub is in memory); several instances would need a shared broker, which is deliberately not built.

## Known limits

No offline queue beyond "pending edits go out when the connection returns"; no merge, no version history; the API cannot yet be told to
purge an account; one API instance. Visual states of the new interface were checked only in tests of the logic, not on a real window.
