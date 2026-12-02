import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
await mkdir(new URL('../vendor/', import.meta.url), { recursive: true });
await build({ stdin: { contents: 'export * from "yjs"', resolveDir: new URL('../', import.meta.url).pathname }, bundle: true, format: 'iife', globalName: 'YJS', platform: 'browser', minify: true, outfile: new URL('../vendor/yjs.js', import.meta.url).pathname, legalComments: 'eof' });
