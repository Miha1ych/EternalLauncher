// A request to the Eternal site (and to the update feed on it) goes through Chromium's network stack first — the one a browser uses: the Windows
// proxy / VPN settings, secure DNS (see main.js) and the Windows certificate store. A player whose provider blocks the site's name or address
// often reaches it in a browser this way and not with Node's own resolver. Node's fetch is the second try.
// makeInit() gives a fresh set of options (and timeout) for each try. When both fail, the error of the second carries the browser-side reason in
// err.chromium ("net::ERR_NAME_NOT_RESOLVED"), which is the more exact one.
//
// A request that changes something on the site (POST: Telegram sign-in with a one-time code, login, license) is sent a second time only when
// Chromium failed BEFORE it got a connection to the site (see PRE_CONNECT): after that point the site may already have done the work, and a
// repeat through Node would, for example, spend the one-time Telegram code for nothing and answer "code expired".
const { app, net } = require('electron');
const { nodeFetch } = require('./netFetch'); // Node's own fetch (the global one is the two-stack netFetch, which would try Chromium again)

// Chromium errors that mean "no connection to the site was made, nothing was sent": name lookup, the connection itself, the proxy / VPN tunnel,
// the TLS handshake (certificate errors stop it before the request goes out). Everything else (ERR_CONNECTION_RESET, ERR_EMPTY_RESPONSE,
// ERR_TIMED_OUT, the caller's own timeout ...) can happen after the request reached the site.
const PRE_CONNECT = new RegExp(`net::ERR_(${[
  'NAME_NOT_RESOLVED', 'NAME_RESOLUTION_FAILED', 'DNS_[A-Z_]+', 'ADDRESS_INVALID', 'ADDRESS_UNREACHABLE', 'INTERNET_DISCONNECTED',
  'CONNECTION_REFUSED', 'CONNECTION_TIMED_OUT', 'CONNECTION_FAILED', 'NETWORK_ACCESS_DENIED', 'BLOCKED_BY_[A-Z_]+',
  'PROXY_[A-Z_]+', 'TUNNEL_CONNECTION_FAILED', 'SOCKS_CONNECTION_[A-Z_]+', 'CERT_[A-Z_]+', 'SSL_[A-Z_]+',
].join('|')})\\b`);

const isPreConnectError = (err) => PRE_CONNECT.test(String((err && err.message) || err || ''));
const isIdempotent = (init) => ['GET', 'HEAD'].includes(String((init && init.method) || 'GET').toUpperCase());

function defaultStacks() {
  const chromium = net && typeof net.fetch === 'function' && app && typeof app.isReady === 'function' && app.isReady();
  return { netFetch: chromium ? (href, init) => net.fetch(href, init) : null, nodeFetch };
}

async function siteFetch(url, makeInit, stacks = defaultStacks()) {
  const href = typeof url === 'string' ? url : url.href;
  let first = null;
  if (stacks.netFetch) {
    const init = makeInit();
    try {
      return await stacks.netFetch(href, init);
    } catch (err) {
      if (!isIdempotent(init) && !isPreConnectError(err)) {
        if (err && typeof err === 'object' && !err.chromium) err.chromium = String(err.message || err); // license.js names the reason from it
        throw err;
      }
      first = err;
    }
  }
  try {
    return await stacks.nodeFetch(href, makeInit());
  } catch (err) {
    if (first) err.chromium = String((first && first.message) || first);
    throw err;
  }
}

module.exports = { siteFetch, isPreConnectError };
