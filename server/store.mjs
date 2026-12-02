import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

const C = createRequire(import.meta.url)('../dispatch-core.js');
const derive = promisify(scrypt);
const hashOptions = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
export const roles = ['supervisor', 'dispatcher', 'viewer'];
export const tokenHash = token => createHash('sha256').update(token).digest('hex');
export const temporaryPassword = () => randomBytes(18).toString('base64url');
export function problem(status, message, data = {}) { return Object.assign(new Error(message), { status, data }); }
function check(condition, status, message) { if (!condition) throw problem(status, message); }
function username(value) {
    check(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,49}$/.test(value), 400, 'Use 3 to 50 letters, numbers, dots, underscores, or hyphens for the username.');
    return value;
}
function role(value) { check(roles.includes(value), 400, 'Choose Manager, Dispatcher, or Viewer.'); return value; }
export async function hashPassword(password) {
    check(typeof password === 'string' && password.length >= 12 && password.length <= 256, 400, 'Use a password with 12 to 256 characters.');
    const salt = randomBytes(16).toString('hex');
    const key = await derive(password, salt, 64, hashOptions);
    return `${salt}:${key.toString('hex')}`;
}
export async function verifyPassword(password, hash) {
    if (typeof password !== 'string' || password.length > 256) return false;
    const [salt, key] = hash.split(':');
    const actual = await derive(password, salt, 64, hashOptions);
    return timingSafeEqual(actual, Buffer.from(key, 'hex'));
}
export function publicUser(row) {
    return { id: row.id, username: row.username, role: row.role, active: !!row.active, mustChangePassword: !!row.must_change_password };
}

export class Store {
    constructor(path) {
        this.db = new DatabaseSync(path);
        this.db.exec(`
            PRAGMA foreign_keys = ON;
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 5000;
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE,
                role TEXT NOT NULL CHECK(role IN ('supervisor','dispatcher','viewer')),
                password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
                must_change_password INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
                csrf TEXT NOT NULL, expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS event_access (
                event_id TEXT NOT NULL REFERENCES events(id), user_id TEXT NOT NULL REFERENCES users(id),
                PRIMARY KEY(event_id,user_id)
            );
            CREATE TABLE IF NOT EXISTS event_audit (
                id INTEGER PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id), data TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS receipts (
                user_id TEXT NOT NULL REFERENCES users(id), request_id TEXT NOT NULL, event_id TEXT NOT NULL REFERENCES events(id),
                fingerprint TEXT NOT NULL, PRIMARY KEY(user_id,request_id)
            );
            CREATE TABLE IF NOT EXISTS access_audit (
                id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id),
                action TEXT NOT NULL, details TEXT NOT NULL
            );
        `);
    }
    get(sql, ...args) { return this.db.prepare(sql).get(...args); }
    all(sql, ...args) { return this.db.prepare(sql).all(...args); }
    run(sql, ...args) { return this.db.prepare(sql).run(...args); }
    transaction(fn) {
        this.db.exec('BEGIN IMMEDIATE');
        try { const result = fn(); this.db.exec('COMMIT'); return result; }
        catch (error) { this.db.exec('ROLLBACK'); throw error; }
    }
    user(id) { return this.get('SELECT * FROM users WHERE id = ?', id); }
    requireManager(id) {
        const user = this.user(id);
        check(user?.active && user.role === 'supervisor' && !user.must_change_password, 403, 'Manager access is required.');
        return user;
    }
    log(actorId, action, details) { this.run('INSERT INTO access_audit(at,actor_id,action,details) VALUES(?,?,?,?)', Date.now(), actorId, action, JSON.stringify(details)); }
    async bootstrap(name, password) {
        name = username(name);
        const hash = await hashPassword(password);
        return this.transaction(() => {
            check(!this.get('SELECT id FROM users LIMIT 1'), 409, 'A manager is already configured. Use Manage users to add accounts.');
            const id = randomUUID();
            this.run('INSERT INTO users(id,username,role,password_hash,created_at) VALUES(?,?,?,?,?)', id, name, 'supervisor', hash, Date.now());
            this.log(id, 'manager.bootstrap', { userId: id, username: name });
            return publicUser(this.user(id));
        });
    }
    async createUser(actorId, input) {
        this.requireManager(actorId);
        const name = username(input.username), accountRole = role(input.role), password = temporaryPassword();
        const hash = await hashPassword(password);
        return this.transaction(() => {
            this.requireManager(actorId);
            check(!this.get('SELECT id FROM users WHERE username = ?', name), 409, 'That username is already in use.');
            const id = randomUUID();
            this.run('INSERT INTO users(id,username,role,password_hash,created_at) VALUES(?,?,?,?,?)', id, name, accountRole, hash, Date.now());
            this.log(actorId, 'user.create', { userId: id, username: name, role: accountRole });
            return { user: publicUser(this.user(id)), temporaryPassword: password };
        });
    }
    updateUser(actorId, id, input) {
        return this.transaction(() => {
            this.requireManager(actorId);
            const before = this.user(id); check(before, 404, 'Account not found.');
            const nextRole = role(input.role ?? before.role), active = input.active ?? !!before.active;
            check(typeof active === 'boolean', 400, 'Account status must be active or disabled.');
            check(id !== actorId || (active && nextRole === 'supervisor'), 409, 'Another manager must change your own access.');
            if (before.role === 'supervisor' && before.active && (!active || nextRole !== 'supervisor')) {
                check(this.get("SELECT count(*) AS n FROM users WHERE role = 'supervisor' AND active = 1").n > 1, 409, 'Keep at least one active manager.');
            }
            this.run('UPDATE users SET role = ?, active = ? WHERE id = ?', nextRole, Number(active), id);
            if (nextRole !== before.role || active !== !!before.active) {
                this.run('DELETE FROM sessions WHERE user_id = ?', id);
                this.log(actorId, 'user.update', { userId: id, username: before.username, before: { role: before.role, active: !!before.active }, after: { role: nextRole, active } });
            }
            return { user: publicUser(this.user(id)) };
        });
    }
    async resetPassword(actorId, id) {
        this.requireManager(actorId);
        check(id !== actorId, 400, 'Use Change password for your own account.');
        const password = temporaryPassword(), hash = await hashPassword(password);
        return this.transaction(() => {
            this.requireManager(actorId); check(this.user(id), 404, 'Account not found.');
            this.run('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', hash, id);
            this.run('DELETE FROM sessions WHERE user_id = ?', id);
            this.log(actorId, 'user.password-reset', { userId: id });
            return { user: publicUser(this.user(id)), temporaryPassword: password };
        });
    }
    session(token) {
        if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
        return this.get(`SELECT sessions.csrf, sessions.expires_at, users.* FROM sessions JOIN users ON users.id = sessions.user_id
            WHERE token_hash = ? AND expires_at > ? AND users.active = 1`, tokenHash(token), Date.now());
    }
    newSession(userId) {
        const token = randomBytes(32).toString('hex'), csrf = randomBytes(32).toString('hex');
        const expires = Date.now() + 12 * 60 * 60 * 1000;
        this.run('DELETE FROM sessions WHERE expires_at <= ?', Date.now());
        this.run('INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES(?,?,?,?)', tokenHash(token), userId, csrf, expires);
        return { token, csrf };
    }
    async changePassword(id, oldPassword, newPassword) {
        const before = this.user(id);
        check(before?.active && await verifyPassword(oldPassword, before.password_hash), 400, 'Current password is incorrect.');
        check(oldPassword !== newPassword, 400, 'Choose a new password.');
        const hash = await hashPassword(newPassword);
        return this.transaction(() => {
            const current = this.user(id);
            check(current?.active && current.password_hash === before.password_hash, 409, 'Your account changed. Sign in again.');
            this.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hash, id);
            this.run('DELETE FROM sessions WHERE user_id = ?', id);
            this.log(id, 'user.password-change', { userId: id });
            return this.newSession(id);
        });
    }
    event(id, userId) {
        const user = this.user(userId);
        const row = this.get('SELECT data FROM events WHERE id = ?', id);
        check(user?.active && !user.must_change_password && row && (user.role === 'supervisor' || this.get('SELECT 1 FROM event_access WHERE event_id = ? AND user_id = ?', id, userId)), 404, 'Event unavailable or access removed.');
        return JSON.parse(row.data);
    }
    snapshot(id, userId) {
        return { event: this.event(id, userId), audit: this.all('SELECT id,data FROM event_audit WHERE event_id = ? ORDER BY id', id).map(r => ({ ...JSON.parse(r.data), id: String(r.id) })) };
    }
    events(userId) {
        const user = this.user(userId);
        const rows = user.role === 'supervisor' ? this.all('SELECT data FROM events') : this.all('SELECT events.data FROM events JOIN event_access ON events.id = event_access.event_id WHERE user_id = ?', userId);
        return rows.map(r => { const e = JSON.parse(r.data); return { id: e.id, name: e.name, date: e.date, venueName: e.venueName, status: e.status, revision: e.revision }; });
    }
    requestId(id) { check(typeof id === 'string' && /^[a-zA-Z0-9_-]{8,100}$/.test(id), 400, 'A unique request ID is required.'); }
    createEvent(userId, input) {
        return this.transaction(() => {
            const actor = this.requireManager(userId); this.requestId(input.requestId);
            const fingerprint = tokenHash(JSON.stringify({ id: input.id, meta: input.meta, board: input.board }));
            const existing = this.get('SELECT * FROM receipts WHERE user_id = ? AND request_id = ?', userId, input.requestId);
            if (existing) { check(existing.fingerprint === fingerprint, 409, 'Request ID was already used for a different action.'); return this.snapshot(existing.event_id, userId); }
            let event;
            try {
                if (input.id != null && (typeof input.id !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(input.id))) throw Error('Invalid event identifier.');
                if (input.id && this.get('SELECT id FROM events WHERE id = ?', input.id)) throw Error('That event identifier is already in use.');
                event = C.createEvent(input.meta, input.board, { id: input.id || randomUUID(), now: Date.now() });
            }
            catch (error) { throw problem(400, error.message); }
            this.run('INSERT INTO events(id,data) VALUES(?,?)', event.id, JSON.stringify(event));
            this.run('INSERT INTO event_audit(event_id,data) VALUES(?,?)', event.id, JSON.stringify({ at: event.createdAt, actor: actor.username, role: actor.role, type: 'event.create', message: 'Created event', revision: 0, requestId: input.requestId }));
            this.run('INSERT INTO receipts VALUES(?,?,?,?)', userId, input.requestId, event.id, fingerprint);
            return this.snapshot(event.id, userId);
        });
    }
    action(userId, id, input) {
        return this.transaction(() => {
            const event = this.event(id, userId), actor = this.user(userId);
            check(['supervisor', 'dispatcher'].includes(actor.role), 403, 'This account has view-only access.');
            check(typeof input.operation?.type === 'string', 400, 'An operation is required.');
            if (input.operation.type.startsWith('event.')) this.requireManager(userId);
            this.requestId(input.requestId);
            const fingerprint = tokenHash(JSON.stringify({ eventId: id, operation: input.operation }));
            const existing = this.get('SELECT * FROM receipts WHERE user_id = ? AND request_id = ?', userId, input.requestId);
            if (existing) { check(existing.fingerprint === fingerprint, 409, 'Request ID was already used for a different action.'); return this.snapshot(id, userId); }
            if (input.revision !== event.revision && input.operation.type !== 'notes.update') throw problem(409, 'Event changed on another screen.', this.snapshot(id, userId));
            let result;
            const receivedAt = Math.max(Date.now(), event.updatedAt + 1);
            const occurredAt = Number.isSafeInteger(input.occurredAt) && input.occurredAt > 0 && input.occurredAt <= Date.now() + 300000 ? input.occurredAt : null;
            try { result = C.applyOperation(event, input.operation, { now: occurredAt || receivedAt, actor: actor.username, role: actor.role, newId: randomUUID() }); result.event.updatedAt = receivedAt; }
            catch (error) { throw problem(400, error.message); }
            this.run('UPDATE events SET data = ? WHERE id = ?', JSON.stringify(result.event), id);
            this.run('INSERT INTO event_audit(event_id,data) VALUES(?,?)', id, JSON.stringify({ ...result.audit, at: receivedAt, ...(occurredAt ? { occurredAt } : {}), requestId: input.requestId }));
            this.run('INSERT INTO receipts VALUES(?,?,?,?)', userId, input.requestId, id, fingerprint);
            return this.snapshot(id, userId);
        });
    }
    setAccess(actorId, eventId, userIds) {
        return this.transaction(() => {
            this.requireManager(actorId); this.event(eventId, actorId);
            check(Array.isArray(userIds) && userIds.length <= 1000 && userIds.every(id => typeof id === 'string'), 400, 'Choose valid user accounts.');
            const unique = [...new Set(userIds)];
            for (const id of unique) { const user = this.user(id); check(user?.active && user.role !== 'supervisor', 400, 'Choose active dispatcher or viewer accounts.'); }
            const before = this.all('SELECT user_id FROM event_access WHERE event_id = ?', eventId).map(r => r.user_id);
            this.run('DELETE FROM event_access WHERE event_id = ?', eventId);
            for (const id of unique) this.run('INSERT INTO event_access VALUES(?,?)', eventId, id);
            this.log(actorId, 'event.access', { eventId, before, after: unique });
            return { userIds: unique };
        });
    }
    close() { this.db.close(); }
}
