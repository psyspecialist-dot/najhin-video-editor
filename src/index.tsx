import { Hono } from 'hono'
import { serveStatic } from 'hono/cloudflare-workers'
import manifestSource from '../public/manifest.webmanifest?raw'
import swSource from '../public/sw.js?raw'

/**
 * Najhin — web host
 *   /            → marketing landing page + download portal (apps/landing)
 *   /app         → web runtime of the editor (apps/desktop, WebCodecs engines)
 *   /api/releases→ release manifest consumed by the download buttons
 *   /download/:platform → 302 to the verified release asset (or the manifest URL)
 *
 * Release assets are published by CI (tauri-action) to GitHub Releases. Until the
 * first public build exists, buttons point at the releases page so the link is
 * never broken; set NAJHIN_RELEASE_BASE / NAJHIN_VERSION as Pages env vars to
 * switch to direct asset downloads without a redeploy.
 */
import { buildManifest, withLiveness, resolvePlatformKey, unavailablePage, notFoundPage, safeReleasesHref, safeNotesHref, HANDLER_VERSION, type Bindings } from './releases'
const BUILT_AT = new Date().toISOString() // evaluated once per worker isolate — identifies the deployed build

const app = new Hono<{ Bindings: Bindings }>()

app.use('/static/*', serveStatic({ root: './public' }))
// PWA files are inlined at build time (Vite ?raw) — Pages has no __STATIC_CONTENT_MANIFEST,
// and a service-worker script must be served same-origin at its scope root without redirects.
app.get('/manifest.webmanifest', (c) => c.body(manifestSource, 200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' }))
app.get('/sw.js', (c) => c.body(swSource, 200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache' }))

app.get('/favicon.ico', (c) => c.redirect('/static/favicon.svg', 301))

app.get('/api/health', (c) => c.json({ ok: true, app: 'Najhin', mode: 'web-host', handler: HANDLER_VERSION, builtAt: BUILT_AT }))

/** Release manifest with per-asset liveness (HEAD-checked, 5-min edge cache). `?check=0` skips the network probe. */
app.get('/api/releases', async (c) => {
  const env = c.env ?? {}
  const check = c.req.query('check') !== '0' && env.NAJHIN_CHECK_ASSETS !== '0'
  const m = await withLiveness(buildManifest(env), check)
  return c.json(m, 200, { 'Cache-Control': 'public, max-age=300' })
})

/**
 * /download/:platform  (windows | windowsMsi | macArm | macIntel | macArmZip | macIntelZip | android | androidAab | pwa | ios | mac | auto)
 *   asset live     → 302 to the file
 *   asset missing  → 200 "not published yet" page with working alternatives (never a dead 404 on GitHub)
 *   ?force=1       → skip the check and redirect anyway (CI smoke tests)
 */
app.get('/download/:platform', async (c) => {
  const env = c.env ?? {}
  const m = buildManifest(env)
  const key = resolvePlatformKey(c.req.param('platform'), c.req.header('user-agent') ?? '')
  if (!key) return c.redirect('/#download', 302)
  const asset = m.assets[key]
  console.log(JSON.stringify({ evt: 'download', platform: key, ref: (c.req.header('referer') ?? '').split('/')[2] ?? '' }))
  if (asset.kind === 'web') return c.redirect(asset.url, 302)
  const force = c.req.query('force') === '1' || env.NAJHIN_CHECK_ASSETS === '0'
  // installers, archives AND store listings are verified before we send anyone there
  const checked = force ? null : await withLiveness(m, true)
  const live = force ? true : checked!.assets[key].live === true
  // Invariant: an external redirect is emitted ONLY for a HEAD-verified URL (or an explicit ?force=1 smoke test).
  if (live) return c.redirect(asset.url, 302, { 'Cache-Control': 'no-store' } as any)
  return c.html(unavailablePage(checked ?? m, asset, new URL(c.req.url).origin), 200, { 'Cache-Control': 'no-store' })
})
app.get('/download', (c) => c.redirect('/#download', 302))
app.get('/download/', (c) => c.redirect('/#download', 302))

/** Release pages: only forward to GitHub when the page really exists; otherwise the Download Center. */
app.get('/releases', async (c) => { const m = await withLiveness(buildManifest(c.env ?? {}), true); return c.redirect(safeReleasesHref(m), 302) })
app.get('/releases/notes', async (c) => { const m = await withLiveness(buildManifest(c.env ?? {}), true); return c.redirect(safeNotesHref(m), 302) })
app.get('/install', (c) => c.redirect('/app?install=1', 302))

const shell = (title: string, entry: string, desc: string) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>${title}</title>
  <meta name="description" content="${desc}" />
  <meta property="og:title" content="${title}" /><meta property="og:description" content="${desc}" /><meta property="og:type" content="website" />
  <meta name="theme-color" content="#0b0b12" />
  <link rel="icon" href="/static/favicon.svg" type="image/svg+xml" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="apple-touch-icon" href="/static/icons/icon-192.png" />
  <meta name="apple-mobile-web-app-capable" content="yes" /><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" /><meta name="mobile-web-app-capable" content="yes" />
  <link rel="preconnect" href="https://fonts.googleapis.com" /><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/static/${entry}/main.css" />
</head>
<body>
  <div id="root"></div>
  <script type="module" src="/static/${entry}/main.js"></script>
</body>
</html>`

app.get('/', (c) => c.html(shell('Najhin — Professional Desktop Video Editor & Screen Recorder', 'landing', 'Najhin is a fast, GPU-accelerated desktop video editor with a multi-track timeline and a built-in high-FPS screen recorder for Windows and macOS.')))
app.get('/app', (c) => c.html(shell('Najhin Editor', 'app', 'Edit and export video in your browser or install Najhin as an app on your phone, tablet or desktop.')))
app.get('/app/*', (c) => c.redirect('/app', 302))

// Never a bare 404: unknown paths get a guided page (editor / download center / install).
app.notFound((c) => c.html(notFoundPage(new URL(c.req.url).pathname), 404))

export default app
