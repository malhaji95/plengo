#!/usr/bin/env node
/*
 * Stamps a web build's service worker with a hash of the build (docs/web.md):
 *
 *   node tool/web_sw_version.mjs build/web
 *
 * `web/sw.js` names its cache `plengo-shell-__PLENGO_BUILD__`. Replacing the marker with a hash of
 * the app's files changes sw.js on every deploy that changes the app, so browsers (and installed
 * home-screen apps) install the new worker, which deletes the previous build's cache.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const out = process.argv[2] ?? 'build/web';
const files = ['main.dart.js', 'flutter_bootstrap.js', 'index.html', 'manifest.json', 'assets/AssetManifest.bin'];
const hash = createHash('sha256');
for (const file of files) {
  try {
    hash.update(file).update(readFileSync(join(out, file)));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}
const version = hash.digest('hex').slice(0, 12);
const swPath = join(out, 'sw.js');
const sw = readFileSync(swPath, 'utf8');
if (!sw.includes('__PLENGO_BUILD__')) throw new Error(`${swPath} has no __PLENGO_BUILD__ marker (already stamped?)`);

/*
 * The app shell the worker downloads on install (offline like the APK). Left out: the worker itself,
 * every CanvasKit/Skwasm build (sw.js picks the one this browser uses), debug symbols, source maps,
 * the licence text, the iOS launch images (iOS keeps them at install) and the static legal pages.
 */
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [relative(out, join(dir, e.name)).split(sep).join('/')],
  );
}
const skip = [/^sw\.js$/, /^\.last_build_id$/, /^canvaskit\//, /\.symbols$/, /\.map$/, /^assets\/NOTICES$/, /^splash\//, /^(privacy|terms)\.html$/];
const precache = walk(out)
  .filter((f) => !skip.some((re) => re.test(f)))
  .sort();
const marker = '[] /*__PLENGO_PRECACHE__*/';
if (!sw.includes(marker)) throw new Error(`${swPath} has no ${marker} marker`);
writeFileSync(swPath, sw.replaceAll('__PLENGO_BUILD__', version).replace(marker, JSON.stringify(precache)));
console.log(`stamped ${swPath}: plengo-shell-${version}, ${precache.length} files to precache`);
