// Shared start/stop of the real launcher for the E2E tests (test/e2e/*.e2e.js): real Electron driven by playwright-core, a throwaway
// data folder (ETERNAL_DATA_DIR), the subscription gate off (ETERNAL_NO_LICENSE, development runs only) and no network at all:
//   - main process: netGuard.js is loaded before electron/main.js and answers only what the test handed it (setNetRoutes);
//   - window: every http(s) request of the page is aborted here and remembered.
// Needs the built window: run after `npm run build:renderer`.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron: electron } = require('playwright-core');

const ROOT = path.resolve(__dirname, '..', '..');
const NET_GUARD = path.join(__dirname, 'netGuard.js');
// A name that cannot resolve (RFC 2606): if the window's request interception ever stops working, the positive control below
// leaks a DNS lookup at most, never a real request.
const PROBE_URL = 'https://e2e-probe.invalid/';

function makeDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'eternal-e2e-'));
}

function removeDataDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

// Starts the launcher on dataDir. Returns { app, page, errors, rendererRequests }:
// errors - pageerror and console errors of the window; rendererRequests - http(s) addresses the window tried (all aborted).
async function launch(dataDir) {
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['-r', NET_GUARD, ROOT],
    env: { ...process.env, ETERNAL_DATA_DIR: dataDir, ETERNAL_NO_LICENSE: '1', NODE_ENV: 'production' },
    timeout: 60_000,
  });
  try {
    const rendererRequests = [];
    await app.context().route((u) => /^https?:$/.test(u.protocol), (route) => {
      rendererRequests.push(route.request().url());
      return route.abort('internetdisconnected');
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    // A request aborted by the route above is logged by Chromium as "Failed to load resource: net::ERR_INTERNET_DISCONNECTED": that is
    // this harness, not the app (the address itself is in rendererRequests). Nothing else here produces that code.
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_INTERNET_DISCONNECTED')) errors.push(`console: ${m.text()}`); });
    await page.waitForFunction(() => document.querySelector('#root')?.children.length > 0, null, { timeout: 30_000 });

    // Positive control of both guards: "nothing went out" must not mean "nothing was watching".
    assert(await app.evaluate(() => typeof globalThis.__e2eNet === 'object'), 'netGuard.js is not loaded in the main process');
    await page.evaluate((u) => fetch(u).catch(() => {}), PROBE_URL);
    assert(rendererRequests.includes(PROBE_URL), 'the window\'s requests are not intercepted - the test would reach the network');
    rendererRequests.splice(rendererRequests.indexOf(PROBE_URL), 1);

    return { app, page, errors, rendererRequests };
  } catch (err) {
    await app.close().catch(() => {});
    throw err;
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

// Waits out the loading screen and, on a fresh data folder, answers the first-run question about the home layout
// (HomeLayoutChoice.jsx): the second option keeps the sidebar ("play" hides it). App.jsx shows the question in the same render as the app.
async function enterApp(page) {
  await page.locator('.loading-screen').waitFor({ state: 'detached', timeout: 30_000 });
  if (await page.locator('.hlc-overlay').count()) {
    await page.locator('.hlc-overlay .hlc-option').nth(1).click();
    await page.locator('.hlc-overlay').waitFor({ state: 'detached' });
  }
}

// Opens a sidebar page by its title (Sidebar.jsx: .sidebar-icon[title]) and waits until it is the active one.
async function openSidebarPage(page, title) {
  const icon = page.locator(`.sidebar .sidebar-icon[title="${title}"]`);
  assert(await icon.count() === 1, `sidebar page "${title}" not found - the selector no longer matches Sidebar.jsx`);
  await icon.click();
  await page.waitForFunction((t) => document.querySelector(`.sidebar .sidebar-icon[title="${t}"]`)?.classList.contains('active'), title);
}

// Canned answers for the main process: { [exact URL]: { json } | { status, body, contentType } }. Replaces the previous set.
async function setNetRoutes(app, routes) {
  const prepared = {};
  for (const [url, r] of Object.entries(routes)) {
    prepared[url] = 'json' in r ? { status: r.status || 200, body: JSON.stringify(r.json), contentType: 'application/json' } : r;
  }
  await app.evaluate((_electron, list) => globalThis.__e2eNet.setRoutes(list), prepared);
}

// Addresses the main process asked for without a canned answer (each once).
async function unexpectedRequests(app) {
  return [...new Set(await app.evaluate(() => globalThis.__e2eNet.unexpected()))];
}

// One run of the launcher on a fresh data folder, already past the loading screen: fn({ app, page, errors, rendererRequests, dataDir }).
// The app is closed and the folder removed whatever happens.
async function withLauncher(fn) {
  const dataDir = makeDataDir();
  try {
    const run = await launch(dataDir);
    try {
      await enterApp(run.page);
      return await fn({ ...run, dataDir });
    } finally {
      await run.app.close();
    }
  } finally {
    removeDataDir(dataDir);
  }
}

// Picks an option of a Select.jsx dropdown (a button + a popup of [role=option] in document.body) by its visible label.
async function pickOption(page, selectButton, label) {
  await selectButton.click();
  const option = page.locator('.sel-pop [role="option"]').filter({ has: page.locator('.sel-opt-label', { hasText: new RegExp(`^${escapeRe(label)}$`) }) });
  assert(await option.count() === 1, `option "${label}" not found in the dropdown`);
  await option.click();
  await page.locator('.sel-pop').waitFor({ state: 'detached' });
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Mojang's list of Minecraft versions (electron/mc/versions.js MANIFEST_URL): two releases and a snapshot. The newest release is not
// what the tests pick, so a test that ends up with 1.20.1 proves the form really used this list and the dropdown.
const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const versionEntry = (id, type) => ({
  id, type, url: `https://piston-meta.mojang.com/v1/packages/${'0'.repeat(40)}/${id}.json`, time: '2024-08-08T12:24:45+00:00',
  releaseTime: '2024-08-08T12:24:45+00:00', sha1: '0'.repeat(40), complianceLevel: 1,
});
const VERSION_MANIFEST = {
  latest: { release: '1.21.1', snapshot: '24w14a' },
  versions: [versionEntry('24w14a', 'snapshot'), versionEntry('1.21.1', 'release'), versionEntry('1.20.1', 'release')],
};

// Hosts the game itself comes from (version list, version files, libraries, assets). A request there that the test did not answer means
// the scenario started downloading the game - that must fail the test. Other hosts (news, Modrinth catalog, the Eternal site) can be
// asked by pages in the background; they are blocked all the same and only listed.
const GAME_HOSTS = /(^|\.)(mojang\.com|minecraft\.net)$/i;
const gameHostRequests = (urls) => urls.filter((u) => { try { return GAME_HOSTS.test(new URL(u).hostname); } catch { return true; } });

module.exports = {
  ROOT, makeDataDir, removeDataDir, launch, enterApp, withLauncher, openSidebarPage, pickOption, setNetRoutes, unexpectedRequests,
  MANIFEST_URL, VERSION_MANIFEST, gameHostRequests,
};
