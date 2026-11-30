// Renewal of a Microsoft account's Minecraft token (see ipc.js getFreshActiveAccount).
// - One renewal per ACCOUNT at a time: refresh tokens rotate, so two parallel renewals of the same account would invalidate each other;
//   a renewal shared between two accounts handed the second one the first one's token (the game started under the wrong account).
// - The renewed tokens are written into the account as it is NOW in the store: fields changed while the request ran (cape, skin) stay,
//   an account removed meanwhile is not brought back, and which account is active is not touched.
function createAccountRefresher({ store, refreshAccount }) {
  const inFlight = new Map(); // account id -> Promise<account>

  function saveRenewed(before, renewed) {
    const accounts = store.get('accounts') || [];
    const idx = accounts.findIndex((a) => a.id === before.id);
    if (idx < 0) return renewed; // removed meanwhile: the caller may still use it once, it is not stored again
    const changed = {};
    for (const [k, v] of Object.entries(renewed)) if (v !== before[k]) changed[k] = v;
    const merged = { ...accounts[idx], ...changed, id: before.id };
    accounts[idx] = merged;
    store.set('accounts', accounts);
    return merged;
  }

  function refresh(account) {
    let p = inFlight.get(account.id);
    if (!p) {
      p = refreshAccount(account)
        .then((renewed) => saveRenewed(account, renewed))
        .finally(() => { inFlight.delete(account.id); });
      inFlight.set(account.id, p);
    }
    return p;
  }

  return { refresh };
}

module.exports = { createAccountRefresher };
