# Easy RMCAD

[![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](#run-locally)
[![Yjs CRDTs](https://img.shields.io/badge/Yjs-CRDTs-8B5CF6?style=flat-square)](#highlights)
[![SQLite storage](https://img.shields.io/badge/Storage-SQLite-003B57?style=flat-square&logo=sqlite&logoColor=white)](#deploy)
[![One-tap UI](https://img.shields.io/badge/UI-one--tap-0F766E?style=flat-square)](#highlights)
[![Offline with IndexedDB](https://img.shields.io/badge/Offline-IndexedDB-7C3AED?style=flat-square)](#backups-and-offline-data)
[![Three access roles](https://img.shields.io/badge/Access-3_roles-475569?style=flat-square)](#highlights)

**Easy RMCAD** is an offline-first computer-aided dispatch (CAD) system designed for event medical operations. It makes it easy to manage calls, track units, document incidents, and collaborate in real time, all from a shared workspace that keeps working even without an internet connection.

[Training demo](https://charlotteshixiaoyi.github.io/easy-rmcad/) · [Run locally](#run-locally) · [Access and API](ACCESS.md) · [Testing](TESTING.md)

![Easy RMCAD dispatch board](<img width="1512" height="938" alt="Screenshot 2026-12-02 at 9 59 29 PM" src="https://github.com/user-attachments/assets/d28fee37-b497-4b9f-b427-50f364410d19" />)

## Highlights

- **Quick and intuitive dispatching.** Update unit location/status and call details directly from the dispatch board. Supports inline editing, searchable dropdowns, resizable columns, and light and dark themes, allowing dispatchers to customize their workspace.
- **Real-time collaboration.** Yjs CRDTs allow multiple dispatchers to edit the same call without overwriting each other's text changes. Live cursors, editor indicators, and Server-Sent Events (SSE) keep connected users in sync.
- **Offline functionality.** IndexedDB stores changes locally, even across browser reloads. Pending changes automatically synchronize upon reconnection, with duplicate-safe retries and conflict review.
- **Unit tracking and venue mapping.** Monitor unit locations, availability, and assignments. *Interactive venue mapping with floor selection and rotation currently supports Bill Graham Civic Auditorium.*
- **Role-based access.** Server-enforced Manager, Dispatcher, and Viewer permissions, with password resets, session revocation, and access history.
- **Incident documentation.** Track unit assignments, clinic encounters, meal breaks, resource requests, 911 activations, and EMS transports. Includes activity history, printable call records, JSON event exports, and CSV call exports.


## Run locally

Install **Node.js 24 or newer**. From a fresh project folder:

```sh
npm ci
npm run setup:manager -- manager
npm start
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). Setup prints a temporary password; the first sign-in asks you to choose a new one. Create a show, add accounts through **Manage users**, and add units or posts through **Event tools → Add teams or posts**.

On an existing installation, skip `setup:manager` and keep using the same `DB_PATH`. The default database is `.data/dispatch.sqlite`.

### Try shared editing

1. Sign in with one account in a normal browser window and a second account in a private window.
2. Open the same show and call in both windows, keeping both visible.
3. Type in different parts of CC / Notes. Both screens should show the merged text and the other editor's cursor. Try changing a dropdown or unit response status too.

## Training and builds

Use `npm start` for shared records, accounts, and live editing. The [online demo](https://charlotteshixiaoyi.github.io/easy-rmcad/) and the following commands provide training previews:

```sh
npm run dev
npm run build
npm run build:standalone
```

`dev` serves the training frontend locally. `build` writes static assets to `dist/`; `build:standalone` generates the self-contained `dispatch-preview.html`. Both build commands require Python 3. GitHub Pages hosts the static training frontend.

## Deploy

Run a **single Node server** behind HTTPS, with a persistent writable disk for SQLite. Serve the frontend and `/api/` from the same origin. Create a `.env` file with your deployment settings:

```text
APP_ORIGIN=https://dispatch.example.org
HOST=127.0.0.1
PORT=8080
DB_PATH=/absolute/persistent/path/dispatch.sqlite
```

Keep `DB_PATH` outside the release folder. Route the app through your HTTPS reverse proxy and allow `/api/events/:id/live` to stream without buffering. The server supplies heartbeats and `X-Accel-Buffering: no`. Static hosting and ephemeral containers cannot retain the shared backend's database.

Optional Docker deployment:

```sh
docker compose build
docker compose run --rm dispatch npm run setup:manager -- manager
docker compose up -d
```

Set `APP_ORIGIN` in `.env` first. Compose keeps the database in a named volume and exposes the app to the host at `127.0.0.1:8080`. Validate the Docker deployment on your chosen host; the automated server checks run against Node directly.

For updates, copy frontend and server files together, restart Node, and reload connected browsers. Existing records need no manual database conversion. Older unsent drafts are retained; conflicting older edits and text merges over a field's length limit remain available for review.

## Backups and offline data

Create a consistent server backup, including accounts and events:

```sh
npm run backup:database -- /absolute/backup/path/dispatch-backup.sqlite
```

The command uses SQLite's backup API and refuses to overwrite an existing backup. To restore, stop the server, move aside the existing database and any `-wal`/`-shm` files, place the backup at `DB_PATH`, then restart.

An event download can also preserve the visible record, confirmed server copy, pending actions, and unfinished drafts while offline. JSON event restoration in the UI is limited to training mode; it does not import records into the shared server.

Offline use needs an earlier online sign-in and download. Browser storage includes clinical fields and is not encrypted by this app; clearing it removes unuploaded work. Expired sessions require sign-in before uploading, and disconnected devices receive account revocations after reconnecting.

## Verify changes

```sh
npm test
```

Tests use synthetic records and cover dispatch rules, account permissions, concurrent editing, cursor positions, offline recovery, duplicate retries, session expiry, database persistence, and backups. Two-account Chromium checks also covered simultaneous typing, cached-page offline reloads, reconnects, and composition input. See [TESTING.md](TESTING.md) for focused commands and device review steps.

## Project layout

| Files | Purpose |
| --- | --- |
| `workspace.js`, `workspace.css`, `board.js`, `board.css` | Call entry, dispatch controls, unit board, and venue views |
| `shared-fields.js`, `live-board.js`, `note-crdt.js` | Collaborative fields, editor presence, and shift notes |
| `offline-store.js`, `sync-engine.js` | Durable browser storage, uploads, retries, and reconciliation |
| `dispatch-core.js` | Rules and validation shared by browser and server |
| `server/` | API, live streams, sessions, permissions, SQLite, and audit |
| `tests/`, `TESTING.md`, `ACCESS.md` | Verification, account behavior, and API reference |

