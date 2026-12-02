import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Store, temporaryPassword } from '../server/store.mjs';

process.umask(0o077);
const database = resolve(process.env.DB_PATH || '.data/dispatch.sqlite');
await mkdir(dirname(database), { recursive: true, mode: 0o700 });
const store = new Store(database);
try {
    const password = temporaryPassword();
    const user = await store.bootstrap(process.argv[2] || 'manager', password);
    console.log(`Manager username: ${user.username}\nTemporary password: ${password}\nSign in and choose a new password. This password is shown only once.`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { store.close(); }
