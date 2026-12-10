# Student web (Flutter web)

Same codebase as mobile (spec §24). Differences on web:

- Auth uses the API's httpOnly `SameSite=Lax` cookie (`/api/v1/auth/web/login`); no tokens are
  stored in the browser. Requests send `X-Requested-With` for the API's CSRF check.
- Drift runs on WASM SQLite (`web/sqlite3.wasm`, `web/drift_worker.js`, pinned to the
  `sqlite3`/`drift` package versions — update them together). When the browser offers no persistent
  storage (OPFS/IndexedDB unavailable, some private modes), drift falls back to memory; the app then
  shows an "online only" notice above every tab (`ephemeralDatabase`).
- Offline packs on web (§22.8, owner decision): images in IndexedDB, AES-GCM under a non-extractable
  Web Crypto key (`lib/core/offline/pack_files_web.dart`); off when drift fell back to memory. The
  service worker precaches the app shell (`tool/web_sw_version.mjs` writes the file list), so the
  installed app opens offline; the last signed-in profile lets an offline start in (`auth.me`).
- Path URL strategy; hosting falls back to `index.html` for unknown paths (Cloudflare Pages does
  this by default when no `404.html` exists).
- Built with `--no-web-resources-cdn`: CanvasKit and the Arabic font are served from the app's own
  origin.
- Responsive (§24): below 600 px a bottom bar; above it a navigation rail, reading/study/quiz
  screens capped at 720 px (`ContentWidth`), and lists as 2–3 column grids (`ResponsiveList`).
- Keyboard (§13.3): Study — Space flips, 1/2/3 rate Again/Good/Easy, Z undoes; Browse — Space flips,
  arrows move (mirrored for RTL).
- An HTML loading screen (`web/index.html`, removed by `web/boot.js` at Flutter's first frame)
  covers the download on slow networks.
- `web/sw.js` is a network-first service worker for same-origin files only: online behaviour is
  unchanged, and a student who opened the app once can reload it offline. It never touches `/api/*`
  (hosts that proxy the API on the app's origin). `tool/web_sw_version.mjs` stamps its cache name
  with a hash of the build, so each deploy installs a new worker that drops the old cache;
  `web/boot.js` also checks for a new worker whenever the app returns to the foreground. Flutter's
  own deprecated worker is not registered (custom `web/flutter_bootstrap.js`).
- Push on web (FCM web push) arrives with the FCM client wiring in Phase 13; the in-app inbox works
  everywhere.

## Installable web app (PWA)

The owner turned installation on (December 2026) so iPhone students can use the web app like an app
before the App Store (the install half of Plan B, spec §0.5); it replaces the earlier
`display: browser`.

- `web/manifest.json`: `display: standalone`, `id`/`scope` `/`, `start_url` `/?source=pwa` (the
  router treats the bare root as the splash), Arabic RTL, «Plengo بلينغو», yellow `#FFD62C` theme and
  background, regular and maskable icons.
- `web/index.html` for iOS: `apple-mobile-web-app-capable`, status bar `default` (dark text on a
  light bar; `black-translucent` would put white text on the yellow splash),
  `icons/apple-touch-icon.png` (180 × 180, from the iOS app icon) and `splash/launch-*.png`: launch
  images for eight portrait iPhone sizes (SE to 15/16 Pro Max), yellow with the blue wordmark
  where the loading screen and the Flutter splash draw it. Other sizes show the yellow HTML loading
  screen after a brief blank.
- Safe areas: `viewport-fit=cover` lets the installed app use the whole screen. Flutter web reports no
  system padding and replaces the viewport tag at start-up, so `lib/core/platform/browser_web.dart`
  puts `viewport-fit=cover` back and `BrowserSafeArea` (`lib/app/app.dart`) adds CSS
  `env(safe-area-inset-*)` to `MediaQuery` padding: every `SafeArea` (bottom bar, bottom buttons,
  sheets) keeps clear of the notch and home indicator as on native iOS.
- Install offer (`lib/features/install_hint/`, web only): above the bottom bar, once signed in. iPhone
  and iPad Safari get «ثبّت بلينغو على شاشتك الرئيسية: اضغط زر المشاركة ثم "إضافة إلى الشاشة
  الرئيسية"» with the share icon; Android Chrome gets «تثبيت التطبيق», which opens Chrome's install
  dialog (`beforeinstallprompt`, kept by `web/boot.js`). Never shown in the native apps, in the
  installed app (`navigator.standalone` or `display-mode: standalone`), in other iOS browsers or
  in-app browsers, or after the student closes it (`localStorage` `plengo.installHint.dismissed`).
- iOS limits: the installed app keeps its own storage, separate from Safari, so students sign in
  once more after installing; Safari may clear a web app's local data after weeks without use
  (cached reviews resync from the server; unsynced offline reviews could be lost); no offline packs
  on web (§22.8); web push to iPhones needs iOS 16.4+, an installed app and the FCM web wiring, which
  is not built yet (the in-app inbox works).

## Deployment (Cloudflare Pages)

`.github/workflows/deploy-web.yml` (manual, per environment) builds the app, stamps the service worker, writes `_headers`, checks
the size budget and publishes with `wrangler pages deploy`. Environment variables: `API_BASE_URL`,
`MEDIA_ORIGINS` (comma-separated: the public CDN origin and the private bucket's R2 origin used by
presigned URLs), `SENTRY_ORIGIN`, `SENTRY_DSN_PUBLIC`, `CLOUDFLARE_PAGES_PROJECT`; secrets
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`. The API's `WEB_ORIGIN` must be the Pages domain
(`app.<domain>`) for cookies and CORS.

`tool/web_headers.mjs` writes the headers: a Content-Security-Policy that allows scripts only from
the app origin (plus `wasm-unsafe-eval` for CanvasKit and SQLite), network access only to the API,
media and Sentry origins, and no framing; HSTS, `nosniff`, a strict referrer policy and a
permissions policy. Every file is `Cache-Control: no-cache`: browsers keep the files and revalidate
them by ETag, so a repeat visit costs a round of 304s. Longer lifetimes are unsafe because Flutter's
engine files are not content-hashed (an old CanvasKit must never meet a new `main.dart.js`).

### Demo copy on Vercel

`apps/mobile/vercel.json` (Vercel project with Root Directory `apps/mobile`, framework "Other"; steps
in `docs/demo-hosting.md` step 7b) runs `tool/vercel_build.sh`: it shallow-clones Flutter 3.47.5
into `node_modules/.cache` (kept by Vercel's build cache when it can), builds with an empty
`API_BASE_URL` (the app then calls `/api` on its own origin, `lib/core/api/api_base_url.dart`),
stamps the service worker and checks the size budget. `vercel.json` forwards `/api/*` to the Render
API (first-party cookie), falls back to `index.html` for app paths, and sets the same headers as
`tool/web_headers.mjs` with the demo's media origins written in; keep the two policies in step. The
API accepts several student web origins: `APP_WEB_ORIGIN` is a comma-separated list.

## Performance (§34.3)

`tool/web_size.mjs build/web` sums the brotli size of the first-load set and fails above 4 MB; CI runs
it after the web build. `tool/measure_web.mjs build/web --profile fast3g|slow3g --cpu 4` serves the
build like Cloudflare (brotli, ETags, the generated `_headers` including the CSP), loads it in
headless Chromium with DevTools network and CPU throttling, and reports bytes and the time to
Flutter's first frame for a first visit, a repeat visit (HTTP cache only) and a reload with the
server stopped (service worker). Any console error or CSP violation is reported.

### Measured 2026-09-28 (Phase 12, full app)

First-load set, release build (`tool/web_size.mjs`):

| Browser                          | Raw     | gzip    | brotli (served) |
| -------------------------------- | ------- | ------- | --------------- |
| Chrome/Edge (Chromium CanvasKit) | 12.1 MB | 4.22 MB | **3.24 MB**     |
| Firefox/Safari (full CanvasKit)  | 13.8 MB | 5.04 MB | **3.92 MB**     |

Throttled loads in Chromium, 4× CPU slowdown, API unreachable (the app stops at the login screen):

| Profile (DevTools preset)       | Visit                  | Transferred | First frame |
| ------------------------------- | ---------------------- | ----------- | ----------- |
| Fast 3G (1.44 Mbps, 562 ms RTT) | first                  | 2,862 KB    | 40.6 s      |
|                                 | repeat (HTTP cache)    | 12 KB       | 4.4 s       |
|                                 | reload, server offline | 0 KB        | 1.7 s       |
| Slow 3G (400 kbps, 2 s RTT)     | first                  | 2,862 KB    | 87.1 s      |
|                                 | repeat (HTTP cache)    | 12 KB       | 13.6 s      |
|                                 | reload, server offline | 0 KB        | 1.9 s       |

No console errors or CSP violations in any run.

**Assessment.** The size target is met: 3.24 MB compressed on Chromium and 3.92 MB elsewhere,
against ≤ 4 MB. Repeat loads come from the cache (a few KB of revalidation), meeting the second
target. The first visit on 3G is slow: CanvasKit (1.5 MB) and the compiled app (1 MB) must arrive
before anything renders, which the loading screen makes visible rather than blank. The `--wasm`
(skwasm) build was measured and does not help: its wasm module is only requested after its JS
loader, and the bytes are about the same. Remaining options, not needed to meet §34.3: deferred
imports to split rarely used screens out of `main.dart.js`, and subsetting the Arabic font weights.
