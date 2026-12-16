// The map draws in a web worker that the browser loads from /public. The worker
// must come from exactly the installed version of maplibre-gl, otherwise the map
// stays empty. Runs before `npm run dev` and `npm run build`.
import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = join(dirname(createRequire(import.meta.url).resolve('maplibre-gl/package.json')), 'dist');
const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

copyFileSync(join(dist, 'maplibre-gl-worker.mjs'), join(publicDir, 'maplibre-worker.mjs'));
copyFileSync(join(dist, 'maplibre-gl-shared.mjs'), join(publicDir, 'maplibre-gl-shared.mjs'));
