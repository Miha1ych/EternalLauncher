// «Мой сервер»: from the classic home page to the DraconicTechnoMagic page (pages/MyServer.jsx), and «Играть» end to end through the
// real IPC with the network and the starter both cut off (netGuard.js, spawnGuard.js): the main process must ask HardMine's two mirrors in
// order, start nothing, and the player must see a plain error. Catches: the page throwing on render, the entry gone from Home, the
// preload and main process disagreeing on the channel, a failed download passing silently.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { withLauncher, unexpectedRequests } = require('./helpers');

const MIRRORS = [
  'https://hardmine.ru/uploads/new-starter/HardMine.exe',
  'https://hardmine.space/uploads/new-starter/HardMine.exe',
];

test('Home -> «Мой сервер»: the page renders, «Играть» without network shows an error and starts nothing', { timeout: 180_000 }, async () => {
  await withLauncher(async ({ app, page, errors, dataDir }) => {
    assert.ok(await app.evaluate(() => typeof globalThis.__e2eSpawn === 'object'), 'spawnGuard.js is not loaded in the main process');

    await page.locator('.ms-banner').click();
    await page.locator('.ms-title').waitFor();
    assert.equal(await page.locator('.ms-title').innerText(), 'DraconicTechnoMagic');
    assert.ok(await page.locator('video.ms-video').getAttribute('src'), 'the background video has no source');
    const play = page.locator('.ms-play-btn');
    assert.ok(await play.isVisible(), '«Играть» is not visible');
    assert.match(await play.innerText(), /Играть/);

    await play.click();
    await page.locator('.ms-error').waitFor({ timeout: 60_000 });
    assert.match(await page.locator('.ms-error').innerText(), /Не удалось загрузить игру с серверов HardMine/);
    assert.match(await play.innerText(), /Играть/, 'the button must come back after the failure');

    // The result lives in the main process: the page opened again still shows it.
    await page.locator('.sidebar .sidebar-icon[title="Главная"]').click();
    await page.locator('.ms-banner').click();
    await page.locator('.ms-error').waitFor({ timeout: 10_000 });
    assert.match(await page.locator('.ms-error').innerText(), /Не удалось загрузить игру с серверов HardMine/);

    // Each address once (unexpectedRequests drops repeats: the freshness HEAD and the download GET are the same address).
    const asked = (await unexpectedRequests(app)).filter((u) => u.includes('/uploads/new-starter/'));
    assert.deepEqual(asked, MIRRORS, 'the main process must try both mirrors, in this order');
    assert.deepEqual(await app.evaluate(() => globalThis.__e2eSpawn.refused()), [], 'nothing may be started after a failed download');
    const dir = path.join(dataDir, 'EternalLauncher', 'servers', 'hardmine');
    assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], [], 'a failed download must leave no file');
    assert.deepEqual(errors, [], 'errors in the window');
  });
});
