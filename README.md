# Easy RMCAD

**Easy RMCAD** is an offline-first computer-aided dispatch (CAD) system designed for event medical operations. Built for the chaos of event medicine, it makes dispatchers' lives easier by helping them manage calls, track units, document incidents, and collaborate in real time—all from a shared workspace that keeps working even without an internet connection.

[Training demo](https://charlotteshixiaoyi.github.io/easy-rmcad/) · [Run locally](#run-locally) · [Access and API](ACCESS.md) · [Testing](TESTING.md)

<img width="1505" height="931" alt="Screenshot 2026-12-03 at 10 55 02 PM" src="https://github.com/user-attachments/assets/8fc610d3-e3da-4dcb-84b6-81490bdcdd8d" />

## Highlights

- **Quick and intuitive dispatching.** Update unit location/status and call details directly from the dispatch board. Supports inline editing, searchable dropdowns, resizable columns, and light and dark themes, allowing dispatchers to customize their workspace.
- **Real-time collaboration.** Yjs CRDTs allow multiple dispatchers to edit the same call without overwriting each other's text changes. Live cursors, editor indicators, and Server-Sent Events (SSE) keep connected users in sync.
- **Offline functionality.** IndexedDB stores changes locally, even across browser reloads. Pending changes automatically synchronize upon reconnection, with duplicate-safe retries and conflict review.
- **Unit tracking and venue mapping.** Monitor unit locations, availability, and assignments. *Interactive venue mapping with floor selection and rotation currently supports Bill Graham Civic Auditorium.*
- **Wheelchair tracking.** Track available chairs at clinic and table service, chairs in use, and returns through the dispatch workflow.
- **Role-based access.** Server-enforced Manager, Dispatcher, and Viewer permissions, with password resets, session revocation, and access history.
- **Incident documentation.** Track unit assignments, clinic encounters, meal breaks, resource requests, 911 activations, and EMS transports. Includes activity history, printable call records, JSON event exports, and CSV call exports.


## Run locally

Install **Node.js 24 or newer**. From a fresh project folder:

```sh
npm ci
npm run setup:manager -- manager
npm start
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). Setup prints a temporary password; the first sign-in asks you to choose a new one. Create a show, add accounts through **Manage users**, and add units or posts through **Add units / posts** beside the unit board.


Select any unit on the board, map, unit list, or setup roster to use the same status, location, assignment, and meal-break controls. **Board** and **Map** stay available in fullscreen. Use **Add units / posts** beside the board for new units, posts, and wheelchair counts. Use **Admin tools** for show details, existing-unit management, exports, and display settings. **Start a call** is the red primary action in Unit controls. Resource tasks use yellow; transport uses orange. Desktop fullscreen keeps the page within the viewport, with overflow inside the call list, board, and unit list. Use the **+** beside an assigned unit to attach additional teams or a supervisor; attached teams share response status and keep their own posting locations. Recording clinic arrival places the whole response group at Main Medical, including teams attached after arrival. Clear the response together, or use the **minus** beside an attached unit to detach and free it. Clearing or detaching preserves the displayed post. Use **Move to** to change a unit's post. The **?** beside **Units** explains these rules. The **+** opens a colored unit dropdown, and transport methods open in a dropdown beside the response control. **Set up wheelchair tracking** in the transport dropdown opens Setup so counts can be saved before choosing transport again.

The gray **Out of service** button beside **Start meal break** removes a team from the active board and map while preserving its past call records. Clear any active call or resource task first. The location help also explains that original posts stay visible during a response, teams can be reposted after clearing clinic, and **Move to** or dragging changes a unit's post.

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

