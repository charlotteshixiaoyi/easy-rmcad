# Easy RMCAD

Easy RMCAD is a computer-aided dispatch (CAD) workspace for event medical teams. Its functions include call logging, unit assignments, response tracking, venue maps<sup>*</sup>, clinic care, resource tasks, activity history, and event and CSV exports. The goal is to help medical dispatchers coordinate field responses and maintain a clear call record.

The package currently includes the frontend, backend, offline storage, sync, conflict handling, manager controls, and automated tests. 

<sup>*</sup>Venue map is only available for Bill Graham Civic Auditorium at this moment.
<img width="1440" height="900" alt="721757322-cdb06268-9d30-49c6-9985-2310709d05b5" src="https://github.com/user-attachments/assets/219f2b45-f1af-488e-be23-05b57bf07553" />

## Quick start

Install Node.js 24 or newer, then run from this folder:

```sh
npm ci
npm run setup:manager -- manager
npm start
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). Setup prints a temporary password once. Sign in and choose a new password, create an event, add accounts through **Event tools → Manage users**, and grant access through **Manage event access**. Setup creates only the first manager and will not overwrite an existing deployment.

`npm run dev` starts a separate static training preview. Use `npm start` for shared records, accounts, and synchronization.

## Accounts, offline storage, and sync

Roles are manager, dispatcher, and viewer. Managers have the following powers: create and disable accounts, assign roles and event access, reset passwords, and review access history. The server enforces permissions.

- **Save locally first:** IndexedDB transactions save event state, pending actions, and drafts before upload. Reload restores them.
- **Sync later:** A background loop and reconnect events retry uploads while the app is open. Each request keeps its ID and exact body until its result is known. Reopening resumes the saved queue.
- **Handle concurrent edits:** Separate fields and units can merge. Shared shift notes merge through Yjs. Conflicting patient fields and response actions remain available for explicit review.
- **Keep other work moving:** Tabs safely share the IndexedDB queue. A conflict blocks dependent actions on that record while other calls and units continue syncing.
- **Preserve identity and timing:** Offline calls use client UUIDs; the server assigns final call numbers. Response timestamps keep the recorded device time, and the audit records server receipt time.

Offline use requires the app and events to be downloaded beforehand. A new device needs an initial online sign-in and download. An expired login leaves local work editable but requires sign-in before upload. Explicit sign-out locks the local workspace until the same account signs in again. Server rejections do not silently discard local edits.

## Hosting

Run one Node server serving the frontend and `/api/` at one HTTPS address, with a persistent writable disk for SQLite. Static hosting alone cannot run the backend. This version does not support multiple application servers or ephemeral containers.

Copy `.env.example` to `.env` and set:

```text
APP_ORIGIN=https://your-dispatch-address.example
HOST=127.0.0.1
PORT=8080
DB_PATH=/absolute/persistent/path/dispatch.sqlite
```

Keep `DB_PATH` outside the release folder and unchanged across deployments. Terminate HTTPS at the host's reverse proxy and route the whole app to port 8080. `APP_ORIGIN` must match the external address; it enables Secure cookies and origin checks. No credentials or database files are bundled.

An optional Dockerfile and Compose configuration are included. Set `APP_ORIGIN` in `.env`, then run:

```sh
docker compose build
docker compose run --rm dispatch npm run setup:manager -- manager
docker compose up -d
```

The named volume retains the database. The host's reverse proxy can reach the app at `127.0.0.1:8080`. The Docker recipe was not tested in the authoring workspace; HTTP tests cover the Node server.

## Backups and data

```sh
npm run backup:database -- /absolute/backup/path/dispatch-backup.sqlite
```

This uses SQLite's backup API for a consistent snapshot while the database is open and refuses to overwrite existing backups. Keep regular backups on the host. To restore, stop the server, retain a copy of the old database and its WAL files, replace the database with the backup, and restart with the same `DB_PATH`.

Dispatchers can download an event backup offline. It includes the visible event, confirmed server copy, pending actions, and unfinished drafts. Save one before clearing browser storage or changing devices with uploads pending. JSON event backup restoration in the current UI is limited to training mode; it does not insert records into a shared deployment.

Browser storage contains clinical fields and is not encrypted by this app. Account separation and sign-out locks control access through the UI. Disconnected devices cannot receive account revocations until they reconnect.

## Verify before release

```sh
npm test
npm run build
npm run build:standalone
```

Tests use synthetic data and cover dispatch workflows, manager permissions, offline reloads, drafts, reconnects, expired logins, duplicate retries, separate and conflicting edits, Yjs merging, multiple tabs, server restarts, and database backups.

Browser preview was unavailable during authoring. Check desktop and phone layouts, then test on the chosen HTTPS host:

1. Sign in, create a test event and call, disconnect, edit the call, reload, and reconnect. Confirm the edit uploads once.
2. Repeat with two accounts and review a conflicting location change.
3. After the service worker installs successfully, verify offline page loading.

## Key files

- `workspace.js`: Dispatch UI, manager forms, and local save status.
- `offline-store.js`: IndexedDB transactions and account storage.
- `sync-engine.js`: Durable queue, retries, rebasing, and conflict review.
- `note-crdt.js`, `vendor/yjs.js`: Shared shift-note editing and merging.
- `dispatch-core.js`: Browser and server validation.
- `server/`: API, sessions, permissions, database, and audit.
- `ACCESS.md`: Account behavior and API reference.
- `TESTING.md`, `tests/`: Test coverage and manual review instructions.

[Access and API](ACCESS.md) · [Testing](TESTING.md) · [Training demo](https://charlotteshixiaoyi.github.io/easy-rmcad/)
