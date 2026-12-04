// Static frontend development server.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8' };
http.createServer(async (req, res) => {
    const name = new URL(req.url, 'http://preview.invalid').pathname;
    const allowed = /^\/(?:index\.html|board\.(?:js|css)|appearance\.js|dispatch-core\.js|wheelchair-(?:model|dispatch)\.js|note-crdt\.js|shared-fields\.js|live-board\.js|offline-store\.js|sync-engine\.js|vendor\/(?:yjs\.js|THIRD_PARTY_LICENSES\.txt)|workspace\.(?:js|css)|dispatch(?:\.svg|-(?:192|512)\.png)|manifest\.webmanifest|sw\.js)$/;
    if (name !== '/' && !allowed.test(name)) { res.writeHead(404); return res.end('Not found'); }
    try { const file = resolve(root, name === '/' ? 'index.html' : name.slice(1)); const data = await readFile(file); res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(data); }
    catch { res.writeHead(404); res.end('Not found'); }
}).listen(Number(process.env.PORT || 8080), process.env.HOST || '0.0.0.0', () => console.log(`Training preview ready on port ${process.env.PORT || 8080}`));
