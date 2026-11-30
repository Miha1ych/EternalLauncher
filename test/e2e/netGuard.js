// Loaded into the launcher's MAIN process before electron/main.js (helpers.js starts Electron with `-r <this file>`), so the app under
// test never reaches the network - not even in the first second, before playwright can run anything there (electronApp.evaluate only
// works once the app is up, and by then main.js has already started its own requests).
//
// Where the main process sends a request (electron/mc/netFetch.js):
//   - every fetch() goes to netFetch's apiFetch / bulkFetch, which tries two stacks: Electron's net.fetch (Chromium) and Node's own
//     fetch captured at load time (`nodeFetch`); siteFetch.js and translate.js call those two directly.
// So both are replaced here: globalThis.fetch BEFORE netFetch captures it (its `nodeFetch` becomes this guard), and electron.net.fetch.
// Replacing only globalThis.fetch after startup would miss bulk downloads (download.js keeps bulkFetch) and the site requests.
//
// The test hands canned answers to the guard with electronApp.evaluate (helpers.js setNetRoutes); every other request fails as a network
// error and its address is remembered (helpers.js unexpectedRequests).
const electron = require('electron');

// Same moment, other door out of the test: programs the app would start (see spawnGuard.js).
require('./spawnGuard');

const state = {
  routes: {}, // exact URL -> { status, body, contentType }
  unexpected: [], // URLs nobody gave an answer for, in order (one request can show up twice: netFetch retries on its second stack)
};

function urlOf(input) {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return String((input && input.url) || input);
}

async function guardedFetch(input) {
  const url = urlOf(input);
  const route = state.routes[url];
  if (route) {
    return new Response(route.body, { status: route.status || 200, headers: { 'content-type': route.contentType || 'application/json' } });
  }
  state.unexpected.push(url);
  // Shaped like a real undici failure, so the app takes its ordinary "no network" path.
  const err = new TypeError('fetch failed');
  err.cause = Object.assign(new Error(`e2e: network is off (${url})`), { code: 'ECONNREFUSED' });
  throw err;
}

globalThis.fetch = guardedFetch;
electron.net.fetch = guardedFetch;
if (electron.net.fetch !== guardedFetch) throw new Error('e2e netGuard: electron.net.fetch cannot be replaced - the guard would leak requests');

globalThis.__e2eNet = {
  setRoutes(routes) { state.routes = { ...routes }; },
  unexpected() { return [...state.unexpected]; },
};
