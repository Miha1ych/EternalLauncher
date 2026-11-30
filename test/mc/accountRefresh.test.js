// Ловит тихую поломку обновления токена Microsoft: одно общее "обновление в полете" на все аккаунты
// отдавало второму аккаунту токен первого (игра запускалась не под тем аккаунтом), обновление делало
// аккаунт активным и возвращало в список аккаунт, удаленный, пока шел запрос.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccountRefresher } = require('../../electron/mc/accountRefresh');

function fakeStore(init) {
  const data = JSON.parse(JSON.stringify(init));
  return { get: (k) => JSON.parse(JSON.stringify(data[k] ?? null)), set: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } };
}

// refreshAccount that resolves only when the test says so.
function controllableRefresh() {
  const pending = [];
  const fn = (account) => new Promise((resolve) => {
    pending.push({ account, resolve: () => resolve({ ...account, minecraftAccessToken: `new-${account.id}`, minecraftAccessTokenExpiresAt: 9e15 }) });
  });
  return { fn, pending };
}

const A = { id: 'a', type: 'microsoft', name: 'Alice', minecraftAccessToken: 'old-a' };
const B = { id: 'b', type: 'microsoft', name: 'Bob', minecraftAccessToken: 'old-b' };

test('two accounts refresh separately; one account shares one refresh', async () => {
  const store = fakeStore({ accounts: [A, B], activeAccountId: 'a' });
  const r = controllableRefresh();
  const { refresh } = createAccountRefresher({ store, refreshAccount: r.fn });
  const pa1 = refresh(A);
  const pa2 = refresh(A);
  const pb = refresh(B);
  assert.equal(r.pending.length, 2, 'one call per account');
  r.pending.forEach((p) => p.resolve());
  const [a1, a2, b] = await Promise.all([pa1, pa2, pb]);
  assert.equal(a1.minecraftAccessToken, 'new-a');
  assert.equal(a2.minecraftAccessToken, 'new-a');
  assert.equal(b.id, 'b');
  assert.equal(b.minecraftAccessToken, 'new-b');
});

test('a refresh does not change which account is active', async () => {
  const store = fakeStore({ accounts: [A, B], activeAccountId: 'a' });
  const r = controllableRefresh();
  const { refresh } = createAccountRefresher({ store, refreshAccount: r.fn });
  const p = refresh(B);
  r.pending[0].resolve();
  await p;
  assert.equal(store.get('activeAccountId'), 'a');
  assert.equal(store.get('accounts').find((x) => x.id === 'b').minecraftAccessToken, 'new-b');
});

test('an account removed while its refresh ran is not brought back', async () => {
  const store = fakeStore({ accounts: [A, B], activeAccountId: 'a' });
  const r = controllableRefresh();
  const { refresh } = createAccountRefresher({ store, refreshAccount: r.fn });
  const p = refresh(B);
  store.set('accounts', [A]);
  r.pending[0].resolve();
  const renewed = await p;
  assert.equal(renewed.minecraftAccessToken, 'new-b', 'the caller still gets a usable account');
  assert.deepEqual(store.get('accounts').map((x) => x.id), ['a']);
});

test('fields changed during the refresh (cape, skin) are kept', async () => {
  const store = fakeStore({ accounts: [A], activeAccountId: 'a' });
  const r = controllableRefresh();
  const { refresh } = createAccountRefresher({ store, refreshAccount: r.fn });
  const p = refresh(A);
  store.set('accounts', [{ ...A, customCapeId: 'aurora' }]);
  r.pending[0].resolve();
  await p;
  const stored = store.get('accounts')[0];
  assert.equal(stored.customCapeId, 'aurora');
  assert.equal(stored.minecraftAccessToken, 'new-a');
});
