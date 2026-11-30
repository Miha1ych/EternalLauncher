// End-to-end smoke: the real app in real Electron (start/stop and the offline harness - helpers.js).
// Catches what unit tests cannot: the app does not start, the window stays blank, preload and main
// disagree, a page throws on render. Needs the built window: run after `npm run build:renderer`.
// No network is needed for what is checked here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  makeDataDir, removeDataDir, launch, enterApp,
} = require('./helpers');

test('the app starts, renders, keeps an instance across a restart', { timeout: 180_000 }, async () => {
  const dataDir = makeDataDir();
  try {
    let { app, page, errors } = await launch(dataDir);
    try {
      assert.ok(fs.existsSync(path.join(dataDir, 'EternalLauncher')), 'data must go to ETERNAL_DATA_DIR');
      const text = await page.evaluate(() => document.body.innerText);
      assert.ok(text.trim().length > 0, 'the window rendered nothing');

      const created = await page.evaluate(() => window.api.instances.create({ name: 'E2E', mcVersion: '1.20.1', loader: 'vanilla' }));
      assert.equal(created.name, 'E2E');
      // Visit every page of the sidebar (.sidebar-icon in Sidebar.jsx): a page that throws on render shows up in `errors`.
      await enterApp(page);
      const icons = page.locator('.sidebar .sidebar-icon:not([aria-haspopup="dialog"])');
      const count = await icons.count();
      assert.ok(count >= 5, `found only ${count} sidebar pages - the selector no longer matches Sidebar.jsx`);
      for (let i = 0; i < count; i++) {
        const icon = icons.nth(i);
        await icon.click();
        await page.waitForTimeout(400);
        const title = await icon.getAttribute('title');
        assert.match(await icon.getAttribute('class'), /\bactive\b/, `page "${title}" did not open`);
      }
      assert.deepEqual(errors, [], 'errors in the window');
    } finally {
      await app.close();
    }

    ({ app, page, errors } = await launch(dataDir));
    try {
      const list = await page.evaluate(() => window.api.instances.list());
      assert.ok(list.some((i) => i.name === 'E2E'), 'the instance must survive a restart');
    } finally {
      await app.close();
    }
  } finally {
    removeDataDir(dataDir);
  }
});
