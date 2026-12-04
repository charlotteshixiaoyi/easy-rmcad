import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { Store, publicUser, problem, hashPassword, verifyPassword, temporaryPassword, tokenHash } from './store.mjs';
import {createLiveHub} from './live.mjs';

const root = new URL('../', import.meta.url);
const assets = /^(?:index\.html|board\.(?:js|css)|appearance\.js|dispatch-core\.js|wheelchair-(?:model|dispatch)\.js|note-crdt\.js|shared-fields\.js|live-board\.js|offline-store\.js|sync-engine\.js|vendor\/(?:yjs\.js|THIRD_PARTY_LICENSES\.txt)|workspace\.(?:js|css)|dispatch(?:\.svg|-(?:192|512)\.png)|manifest\.webmanifest|sw\.js)$/;
const types = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', webmanifest: 'application/manifest+json', txt: 'text/plain; charset=utf-8' };
function equal(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const left = Buffer.from(a), right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}
function cookieToken(req) { return /(?:^|;\s*)rmcad_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1]; }
async function readJson(req) {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw problem(415, 'Send application/json.');
    let size = 0; const chunks = [];
    for await (const chunk of req) { size += chunk.length; if (size > 1024 * 1024) throw problem(413, 'Request is too large.'); chunks.push(chunk); }
    try {
        const data = JSON.parse(Buffer.concat(chunks).toString());
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error();
        return data;
    } catch { throw problem(400, 'Send a valid JSON object.'); }
}

export async function createApplication({ database = ':memory:', origin, secureCookies = true } = {}) {
    const store = new Store(database), attempts = new Map(), live=createLiveHub(store);
    // An unknown username still pays the same password-verification cost.
    const dummyHash = await hashPassword(temporaryPassword());
    const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
    const setCookie = (res, token, maxAge = 43200) => res.setHeader('Set-Cookie', `rmcad_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`);
    const sessionReply = (res, row, session) => {
        setCookie(res, session.token);
        send(res, 200, { mode: 'shared', authenticated: true, features:{collaborativeFields:true,liveUpdates:true}, user: publicUser(row), csrf: session.csrf });
    };
    const server = http.createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Referrer-Policy', 'same-origin');
        try {
            const url = new URL(req.url, 'http://localhost'), path = url.pathname;
            if (!path.startsWith('/api/')) {
                if (!['GET', 'HEAD'].includes(req.method)) throw problem(405, 'Method not allowed.');
                const name = path === '/' ? 'index.html' : path.slice(1);
                if (!assets.test(name)) throw problem(404, 'Not found.');
                const data = await readFile(new URL(name, root));
                res.writeHead(200, { 'Content-Type': types[name.split('.').at(-1)], 'Cache-Control': 'no-cache' });
                return res.end(req.method === 'HEAD' ? undefined : data);
            }
            const mutation = !['GET', 'HEAD'].includes(req.method);
            if (mutation) {
                const expectedOrigin = origin || `http://${req.headers.host}`;
                if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== expectedOrigin)) throw problem(403, 'Request origin is not allowed.');
            }
            const token = cookieToken(req), session = store.session(token);
            if (path === '/api/session' && req.method === 'GET') {
                return send(res, 200, session ? { mode: 'shared', authenticated: true, features:{collaborativeFields:true,liveUpdates:true}, user: publicUser(session), csrf: session.csrf } : { mode: 'shared', authenticated: false, configured: !!store.get('SELECT id FROM users LIMIT 1') });
            }
            if (path === '/api/login' && req.method === 'POST') {
                const input = await readJson(req), key = req.socket.remoteAddress, now = Date.now();
                for (const [ip, attempt] of attempts) if (attempt.until <= now) attempts.delete(ip);
                const attempt = attempts.get(key) || { n: 0, until: now + 15 * 60 * 1000 };
                if (attempt.n >= 15) { res.setHeader('Retry-After', String(Math.ceil((attempt.until - now) / 1000))); throw problem(429, 'Too many sign-in attempts. Try again later.'); }
                // Count before awaiting the hash so parallel attempts cannot bypass the limit.
                attempt.n++; attempts.set(key, attempt);
                const account = typeof input.username === 'string' && input.username.length <= 50 ? store.get('SELECT * FROM users WHERE username = ?', input.username) : null;
                const valid = await verifyPassword(input.password, account?.password_hash || dummyHash);
                if (!valid || !account?.active) throw problem(401, 'Username or password is incorrect.');
                // Password resets and disabling an account may happen while the hash runs.
                const latest = store.user(account.id);
                if (!latest?.active || latest.password_hash !== account.password_hash) throw problem(401, 'Username or password is incorrect.');
                attempts.delete(key);
                if (token) store.run('DELETE FROM sessions WHERE token_hash = ?', tokenHash(token));
                return sessionReply(res, latest, store.newSession(latest.id));
            }
            if (!session) throw problem(401, 'Sign in to continue.');
            if (mutation && !equal(req.headers['x-csrf-token'], session.csrf)) throw problem(403, 'Refresh your session before making changes.');
            if (path === '/api/logout' && req.method === 'POST') {
                store.run('DELETE FROM sessions WHERE token_hash = ?', tokenHash(token)); live.check(); setCookie(res, '', 0); return send(res, 200, { ok: true });
            }
            if (path === '/api/account/password' && req.method === 'POST') {
                const input = await readJson(req);
                const next = await store.changePassword(session.id, input.currentPassword, input.password);
                live.check();
                return sessionReply(res, store.user(session.id), next);
            }
            if (session.must_change_password) throw problem(403, 'Change your temporary password before opening the workspace.', { passwordChangeRequired: true });
            const liveRoute=/^\/api\/events\/([^/]+)\/(live|presence)$/.exec(path);
            if(liveRoute){
                const expectedOrigin=origin||`http://${req.headers.host}`;
                if(req.headers['sec-fetch-site']==='cross-site'||(req.headers.origin&&req.headers.origin!==expectedOrigin))throw problem(403,'Request origin is not allowed.');
                store.event(liveRoute[1],session.id);
                if(liveRoute[2]==='live'&&req.method==='GET')return live.attach(req,res,{eventId:liveRoute[1],clientId:url.searchParams.get('client'),session,token});
                if(liveRoute[2]==='presence'&&req.method==='POST'){live.presence(liveRoute[1],session,await readJson(req));return send(res,200,{ok:true});}
                throw problem(405,'Method not allowed.');
            }
            if (path === '/api/users') {
                store.requireManager(session.id);
                if (req.method === 'GET') return send(res, 200, { users: store.all('SELECT * FROM users ORDER BY username COLLATE NOCASE').map(publicUser) });
                if (req.method === 'POST') return send(res, 201, await store.createUser(session.id, await readJson(req)));
            }
            const userRoute = /^\/api\/users\/([^/]+)(\/password-reset)?$/.exec(path);
            if (userRoute) {
                store.requireManager(session.id);
                if (req.method === 'PATCH' && !userRoute[2]) {const result=store.updateUser(session.id,userRoute[1],await readJson(req));live.check();return send(res,200,result);}
                if (req.method === 'POST' && userRoute[2]) { await readJson(req);const result=await store.resetPassword(session.id,userRoute[1]);live.check();return send(res,200,result); }
            }
            if (path === '/api/access-audit' && req.method === 'GET') {
                store.requireManager(session.id);
                return send(res, 200, { audit: store.all(`SELECT a.id,a.at,u.username AS actor,a.action,a.details FROM access_audit a JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 200`).map(r => ({ ...r, details: JSON.parse(r.details) })) });
            }
            if (path === '/api/events') {
                if (req.method === 'GET') return send(res, 200, { events: store.events(session.id) });
                if (req.method === 'POST') { store.requireManager(session.id); return send(res, 200, store.createEvent(session.id, await readJson(req))); }
            }
            const eventRoute = /^\/api\/events\/([^/]+)(?:\/(actions|access|export|audit|calls\/([^/]+)\/audit))?$/.exec(path);
            if (eventRoute) {
                const [, id, action, callId] = eventRoute;
                store.event(id, session.id);
                if (action === 'access') {
                    store.requireManager(session.id);
                    throw problem(410, 'Show access follows account roles. Use Manage users to change roles.');
                } else if (action === 'actions' && req.method === 'POST') {
                    const input=await readJson(req),before=store.event(id,session.id),snapshot=store.action(session.id,id,input);live.changed(before,snapshot);return send(res,200,snapshot);
                } else if (req.method === 'GET' && action !== 'actions') {
                    const snapshot = store.snapshot(id, session.id);
                    if (action === 'audit' || callId) return send(res, 200, { audit: snapshot.audit.filter(a => !callId || a.callId === callId) });
                    return send(res, 200, snapshot);
                }
            }
            throw problem(404, 'Not found.');
        } catch (error) {
            if (res.headersSent) return res.end();
            send(res, error.status || 500, { error: error.status ? error.message : 'The server could not complete the request.', ...(error.data || {}) });
        }
    });
    server.requestTimeout = 15000;
    return { server, store, close: async () => { live.close();await new Promise(resolve => server.close(resolve)); store.close(); } };
}
