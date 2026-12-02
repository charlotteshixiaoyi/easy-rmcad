import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createApplication } from './app.mjs';

process.umask(0o077);
const database = resolve(process.env.DB_PATH || '.data/dispatch.sqlite');
await mkdir(dirname(database), { recursive: true, mode: 0o700 });
const origin = process.env.APP_ORIGIN || 'http://127.0.0.1:8080';
const address = new URL(origin);
if (address.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname)) throw Error('Use an HTTPS APP_ORIGIN for a shared deployment.');
const app = await createApplication({ database, origin: address.origin, secureCookies: address.protocol === 'https:' });
app.server.listen(Number(process.env.PORT || 8080), process.env.HOST || '127.0.0.1', () => console.log(`Shared workspace ready at ${address.origin}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await app.close(); process.exit(0); });
