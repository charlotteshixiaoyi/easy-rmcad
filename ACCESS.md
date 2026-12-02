# Shared accounts and event access

The shared server serves the frontend and API from the same origin. It uses
Node.js 24's built-in SQLite support. Yjs supplies shared-note merging. Shared
events and the pending upload queue are also saved in the browser's IndexedDB,
separately from browser training records.

## Start locally

```sh
npm ci
npm run setup:manager -- manager
npm start
```

Open http://127.0.0.1:8080. Setup prints one temporary password. The first sign-in
requires choosing a new password of 12 to 256 characters before event data is
available. Signed-in users land on the Shows menu, where they can filter by
venue and click Dispatch to open an accessible show. Log out is in the top
navigation. Setup refuses to add another initial manager to a configured
database. Add subsequent managers through Manage users.

The default database is `.data/dispatch.sqlite`. Set `DB_PATH` for all commands
to use another location. The scripts also read `.env` when present. The database
and environment files are ignored by git.

## Manager workflow

1. Open **Manage users** in the top navigation.
2. Add a username and select Manager, Dispatcher, or Viewer.
3. Share the generated temporary password directly with that person. This app
   does not send messages or email.
4. Create a show with **New show**, or open one with **Dispatch**, then choose **Event tools → Manage event access**.
5. Check the dispatchers and viewers who should have access and save.

Managers can open every event and manage all accounts. Dispatchers can edit calls
and unit boards in assigned events. Viewers can read assigned events and their
history. All users with event access can download its records; an export
restriction is not a separate permission in this version.

Managers can change roles, disable or re-enable accounts, and reset passwords.
Disabling an account preserves its historical authorship and event assignments.
Re-enabling it restores those assignments. Roles, passwords, and event access
are checked by the server. Changing a role, disabling an account, or resetting
a password signs that account out of its existing sessions.

A manager cannot disable or demote their own account. Another manager must do
that, and at least one active manager must remain. Users change their own
password through **Event tools → Change password**. Password changes rotate
the current session and sign out other sessions.

Access history records who created an account, changed its role or status,
reset or changed a password, or changed event access. Passwords, password
hashes, session cookies, and CSRF tokens are excluded from this history and
account-list responses. Passwords are stored as salted scrypt hashes.

## Host the shared server

The shared server needs a persistent writable disk for `DB_PATH`. It is a
single-server SQLite implementation. PostgreSQL and multi-server deployment
would require a database adapter rather than sharing this SQLite file across
hosts. Back up the database as server data, including event records and account
credentials. A GitHub Pages deployment serves the training frontend only.

For HTTPS behind a reverse proxy:

```sh
APP_ORIGIN=https://dispatch.example.org HOST=0.0.0.0 PORT=8080 npm run start:shared
```

Use the actual external origin. Terminate HTTPS at the proxy and route both the
frontend and `/api/` to this server. The server issues HttpOnly, SameSite=Strict
cookies with Secure enabled for HTTPS. Non-loopback HTTP origins are rejected
by the startup script. Session lifetime is 12 hours. Public registration and
default passwords are not provided.

Account management and access changes require a server connection. A revoked
account cannot make further requests using an old session. Cached work on a
disconnected device cannot be remotely revoked instantly. The app rechecks
permissions when reconnecting and retains rejected local edits for review or
backup. Local storage is scoped by account and locked on explicit sign-out,
including a sign-out performed offline. This is an application lock, not
encryption of the browser database. Browser storage contains the clinical fields
needed to work offline. Clearing browser storage removes unuploaded work.

## API

Mutation requests use JSON. Authenticated mutations require the session's
`X-CSRF-Token`. The server checks the current user's role and event assignment
independently of anything the browser sends. Events outside a user's access
return 404 without event data.

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/api/session` | Session status |
| POST | `/api/login` | Sign in; rate limited |
| POST | `/api/logout` | Signed-in user |
| POST | `/api/account/password` | Signed-in user, including temporary-password sessions |
| GET, POST | `/api/users` | Manager |
| PATCH | `/api/users/:id` | Manager |
| POST | `/api/users/:id/password-reset` | Manager, for another account |
| GET | `/api/access-audit` | Manager; latest 200 entries |
| GET | `/api/events` | Only events the user can access |
| POST | `/api/events` | Manager |
| GET | `/api/events/:id` | Event access |
| POST | `/api/events/:id/actions` | Dispatcher with event access, or manager |
| GET, PUT | `/api/events/:id/access` | Manager |
| GET | `/api/events/:id/export` | Event access |
| GET | `/api/events/:id/audit` | Event access |
| GET | `/api/events/:id/calls/:callId/audit` | Event access |

Event metadata, closing, and reopening require manager access. Actions use the
existing `DispatchCore` validation on the server. Event changes, audit entries,
and successful request receipts commit in one transaction. Repeating an action
with its original `requestId` returns the current event without applying it a
second time. Reusing that ID for different action content is rejected. Stale
revisions return 409 with the authorized event snapshot for the existing
frontend conflict handler.

## Verify

```sh
npm run test:access
npm run test:offline
npm test
npm run build
npm run build:standalone
```

The access tests use real HTTP requests and synthetic accounts. Offline tests
exercise real IndexedDB transactions through fake-indexeddb and use the actual
server for reload, login, and reconnect flows. The repository's DOM fixture
checks form behavior. Actual browser and device layout still needs visual review.
