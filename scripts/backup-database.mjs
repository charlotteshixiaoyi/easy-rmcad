import { DatabaseSync, backup } from 'node:sqlite';
import { mkdir, open, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
process.umask(0o077);
const source = resolve(process.env.DB_PATH || '.data/dispatch.sqlite');
const target = resolve(process.argv[2] || `.data/backups/dispatch-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
if (source === target) throw Error('Choose a backup path different from the live database.');
await mkdir(dirname(target), { recursive: true, mode: 0o700 });
const database = new DatabaseSync(source, { readOnly: true });
let reserved = false;
try {
    let file;
    try { file = await open(target, 'wx', 0o600); reserved = true; }
    catch (error) { if (error.code === 'EEXIST') throw Error('The backup file already exists. Choose a new filename.'); throw error; }
    await file.close();
    await backup(database, target); console.log(`Database backup written to ${target}`);
} catch (error) { if (reserved) await rm(target, { force: true }); throw error; }
finally { database.close(); }
