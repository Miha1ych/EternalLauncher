// E2E: a build (instance) from the library to its settings, through the real window. Offline: the main process answers only the
// version list (fixture in helpers.js), everything else is blocked and listed. The game is never downloaded or started.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  withLauncher, enterApp, openSidebarPage, pickOption, setNetRoutes, unexpectedRequests, MANIFEST_URL, VERSION_MANIFEST, gameHostRequests,
} = require('./helpers');

const ROUTES = { [MANIFEST_URL]: { json: VERSION_MANIFEST } };

// Lists what was blocked (for the reader of the test log) and fails only on the game hosts: see GAME_HOSTS in helpers.js.
async function checkNetwork(t, app, rendererRequests) {
  const main = await unexpectedRequests(app);
  if (main.length) t.diagnostic(`blocked in the main process: ${main.join(', ')}`);
  if (rendererRequests.length) t.diagnostic(`blocked in the window: ${[...new Set(rendererRequests)].join(', ')}`);
  assert.deepEqual(gameHostRequests([...main, ...rendererRequests]), [], 'the scenario reached for game files that nobody asked for');
}

// The form itself is the first test; the others make their build directly. The window reads the library once at start, so it is
// reloaded to show the new build.
async function createViaApi(page, name) {
  const created = await page.evaluate((n) => window.api.instances.create({ name: n, mcVersion: '1.20.1', loader: 'vanilla' }), name);
  await page.reload();
  await enterApp(page);
  return created;
}

// Opens a build from the library by its tile and waits for its page.
async function openFromLibrary(page, name) {
  await openSidebarPage(page, 'Библиотека');
  const tile = page.locator('.instance-tile').filter({ has: page.locator('.instance-tile-name', { hasText: new RegExp(`^${name}$`) }) });
  await tile.waitFor();
  await tile.click();
  await page.locator('.instance-page .instance-hero h1', { hasText: name }).waitFor();
}

test('a personal mod preset can be created, reopened and previewed from another build', { timeout: 180_000 }, async () => {
  await withLauncher(async ({ app, page, errors }) => {
    const versions = new URLSearchParams({ loaders: '["fabric"]', game_versions: '["1.21.1"]' });
    await setNetRoutes(app, {
      ...ROUTES,
      [`https://api.modrinth.com/v2/project/AANobbMI/version?${versions}`]: { json: [] },
      'https://api.modrinth.com/v2/project/texture': { json: { project_type: 'resourcepack' } },
      'https://api.modrinth.com/v2/project/shade': { json: { project_type: 'shader' } },
      ...Object.fromEntries(['texture', 'shade'].map((id) => [
        `https://api.modrinth.com/v2/project/${id}/version?${new URLSearchParams({ game_versions: '["1.21.1"]' })}`, { json: [] },
      ])),
    });
    const icon = 'https://cdn.modrinth.com/data/AANobbMI/icon.png';
    const mod = { title: 'Sodium', project_id: 'AANobbMI', description: 'Ускоряет рендеринг', icon_url: icon };
    const longTitle = 'Sodium Extra — расширенные настройки графики и производительности';
    await page.route(icon, (route) => route.fulfill({
      contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
    }));
    await page.route('https://api.modrinth.com/v2/**', (route) => {
      const url = new URL(route.request().url());
      const facets = url.searchParams.get('facets') || '';
      let json = [];
      if (url.pathname === '/v2/search' && facets.includes('project_type:resourcepack')) {
        json = { hits: [{ title: 'Textures', project_id: 'texture', versions: ['1.21.1'] }], total_hits: 1 };
      } else if (url.pathname === '/v2/search' && facets.includes('project_type:shader')) {
        json = { hits: [{ title: 'Shade', project_id: 'shade', versions: ['1.21.1'] }], total_hits: 1 };
      } else if (url.pathname === '/v2/search' && url.searchParams.get('query') === 'Sodium') {
        json = {
          hits: [
            { ...mod, author: 'CaffeineMC', versions: ['1.21.1'] },
            { ...mod, title: longTitle, project_id: 'PtjYWJkn', downloads: 293500000, follows: 38100 },
          ],
          total_hits: 2,
        };
      } else if (url.pathname === '/v2/search') json = { hits: [], total_hits: 0 };
      else if (url.pathname === '/v2/project/AANobbMI') {
        json = { ...mod, id: mod.project_id, slug: 'sodium', project_type: 'mod', body: 'Подробное описание Sodium.', game_versions: ['1.21.1'], loaders: ['fabric'] };
      } else if (url.pathname === '/v2/project/AANobbMI/version') {
        json = [{ id: 'v1', name: 'Sodium 0.6.0', version_number: '0.6.0', game_versions: ['1.21.1'], loaders: ['fabric'] }];
      }
      return route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } });
    });
    for (const name of ['Пресет E2E', 'Цель E2E']) {
      const created = await page.evaluate((text) => window.api.instances.create({
        name: text, mcVersion: '1.21.1', loader: 'fabric',
      }), name);
      assert.equal(created.name, name);
    }
    await page.reload();
    await enterApp(page);
    await openFromLibrary(page, 'Пресет E2E');
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('Пресеты').click();
    await page.getByRole('button', { name: /Оптимизация/ }).click();
    await page.getByRole('heading', { name: 'Оптимизация' }).waitFor();
    const dialogSize = () => page.getByRole('dialog').evaluate((dialog) => [dialog.offsetWidth, dialog.offsetHeight]);
    const optimizeSize = await dialogSize();
    await page.keyboard.press('Escape');
    await button('Новый пресет').click();
    await page.getByLabel('Название', { exact: true }).fill('Мой FPS');
    assert.deepEqual(await dialogSize(), optimizeSize);
    await button('Добавить контент').click();
    const search = page.getByLabel('Поиск проектов');
    await search.fill('Sodium');
    const card = button('Открыть Sodium');
    await card.getByText('Ускоряет рендеринг').waitFor();
    await card.getByText('Minecraft 1.21.1').waitFor();
    assert.equal(await card.locator('img').getAttribute('src'), icon);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 660));
    await page.waitForFunction(() => Math.abs(window.innerWidth - 900) < 30);
    const longCard = button(`Открыть ${longTitle}`);
    for (const [style, zoom] of [['classic', 1], ['liquid', 1.3]]) {
      const oldWidth = await page.evaluate(() => window.innerWidth);
      await page.evaluate(([mode, scale]) => {
        document.documentElement.dataset.style = mode;
        window.api.appearance.setZoom(scale);
      }, [style, zoom]);
      if (zoom > 1) await page.waitForFunction((before) => window.innerWidth < before, oldWidth);
      const geometry = await longCard.evaluate((link) => {
        const dialog = link.closest('.mod-presets');
        const row = link.closest('.mod-row');
        const title = link.querySelector('.mod-row-name');
        const action = row.querySelector('.preset-catalog-add');
        const linkBox = link.getBoundingClientRect();
        const actionBox = action.getBoundingClientRect();
        return {
          ratio: dialog.offsetWidth / window.innerWidth,
          overflow: row.scrollWidth > row.clientWidth + 1,
          titleWidth: title.clientWidth,
          singleLine: getComputedStyle(title).whiteSpace === 'nowrap',
          overlap: linkBox.right > actionBox.left + 1 && linkBox.bottom > actionBox.top + 1,
        };
      });
      assert.ok(geometry.ratio >= 0.91, `catalog stays wide for ${style} at ${zoom}: ${geometry.ratio}`);
      assert.ok(geometry.titleWidth >= 115 && geometry.singleLine, `title is readable for ${style} at ${zoom}`);
      assert.equal(geometry.overflow || geometry.overlap, false, `card actions overlap for ${style} at ${zoom}`);
      const visibleResult = await card.evaluate((link) => {
        const dialogBottom = link.closest('.mod-presets').getBoundingClientRect().bottom;
        return link.getBoundingClientRect().top < dialogBottom - 24;
      });
      assert.equal(visibleResult, true, `first result is visible without scrolling for ${style} at ${zoom}`);
    }
    const filters = button('Фильтры');
    await filters.click();
    await page.getByRole('checkbox', { name: 'Fabric', exact: true }).waitFor();
    await filters.click();
    await card.click();
    await page.getByText('Подробное описание Sodium.').waitFor();
    await page.getByRole('button', { name: /^Версии/ }).click();
    await page.getByText('Sodium 0.6.0', { exact: true }).waitFor();
    await button('Добавить в пресет: Sodium').click();
    await button('Назад к результатам').click();
    assert.equal(await search.inputValue(), 'Sodium');
    assert.equal(await button('Убрать из пресета: Sodium').getAttribute('aria-pressed'), 'true');
    const catalog = page.getByRole('dialog', { name: 'Каталог' });
    await catalog.getByRole('button', { name: 'Текстурпаки', exact: true }).click();
    await button('Добавить в пресет: Textures').click();
    await catalog.getByRole('button', { name: 'Шейдеры', exact: true }).click();
    await button('Добавить в пресет: Shade').click();
    await button('К пресету').click();
    const editorToggle = page.getByRole('checkbox', { name: /Sodium/ });
    assert.match(await editorToggle.getAttribute('class'), /\bswitch small\b/);
    await editorToggle.focus();
    await page.keyboard.press('Space');
    assert.equal(await editorToggle.isChecked(), false);
    await editorToggle.check();
    assert.equal(await page.getByRole('checkbox', { name: 'Textures', exact: true }).isChecked(), true);
    assert.equal(await page.getByRole('checkbox', { name: 'Shade', exact: true }).isChecked(), true);
    await button('Сохранить').click();
    await page.getByRole('button', { name: /Мой FPS/ }).first().waitFor();
    await page.reload();
    await enterApp(page);
    await openFromLibrary(page, 'Цель E2E');
    await button('Пресеты').click();
    assert.equal(await button('Изменить «Мой FPS»').locator('svg').count(), 1);
    assert.equal(await button('Удалить «Мой FPS»').locator('svg').count(), 1);
    await page.getByRole('button', { name: /Мой FPS.*Модов/ }).click();
    const applyToggle = page.getByRole('checkbox', { name: /Sodium/ });
    assert.match(await applyToggle.getAttribute('class'), /\bswitch small\b/);
    await applyToggle.uncheck();
    assert.equal(await button('Применить').isEnabled(), true);
    await applyToggle.check();
    await button('Применить').click();
    await page.getByText('Пропущено: 3.', { exact: true }).waitFor();
    assert.equal(await applyToggle.isChecked(), true);
    assert.deepEqual(errors, []);
  });
});

test('a build is created through the form and shows up in the library', { timeout: 180_000 }, async (t) => {
  await withLauncher(async ({ app, page, errors, rendererRequests }) => {
    await setNetRoutes(app, ROUTES);
    await openSidebarPage(page, 'Библиотека');
    const createButton = page.getByRole('button', { name: 'Создать сборку', exact: true });
    assert.ok(await createButton.count() > 0, 'the "Создать сборку" button is not found - Library.jsx changed');
    await createButton.first().click();
    const modal = page.locator('.modal-overlay .modal').filter({ has: page.locator('h2', { hasText: 'Создать сборку' }) });
    await modal.waitFor();

    await modal.locator('input[placeholder="Моя сборка"]').fill('Форма E2E');
    const field = (label) => modal.locator('.field').filter({ has: page.locator(`label:text-is("${label}")`) }).locator('.sel-btn');
    assert.equal(await field('Загрузчик модов').count(), 1, 'the loader dropdown is not found - CreateInstanceModal.jsx changed');
    await pickOption(page, field('Загрузчик модов'), 'Vanilla');

    // The version dropdown is disabled until the list arrives; the list must be the fixture (releases only, snapshot hidden).
    const version = field('Версия Minecraft');
    await version.and(page.locator(':enabled')).waitFor({ timeout: 15_000 });
    await version.click();
    const offered = await page.locator('.sel-pop .sel-opt-label').allTextContents();
    assert.deepEqual(offered, ['1.21.1', '1.20.1'], 'the form must list the versions from the (fixture) manifest');
    await version.click();
    await page.locator('.sel-pop').waitFor({ state: 'detached' });
    await pickOption(page, version, '1.20.1');
    assert.equal((await version.textContent()).trim(), '1.20.1');

    await modal.locator('button.btn-primary', { hasText: 'Создать' }).click();
    await modal.waitFor({ state: 'detached' });
    // App.jsx opens the new build right away.
    await page.locator('.instance-page .instance-hero h1', { hasText: 'Форма E2E' }).waitFor();

    await openSidebarPage(page, 'Библиотека');
    const tile = page.locator('.instance-tile').filter({ has: page.locator('.instance-tile-name', { hasText: /^Форма E2E$/ }) });
    await tile.waitFor();
    assert.match(await tile.locator('.instance-tile-meta').textContent(), /^\s*1\.20\.1\s*$/, 'the tile must say vanilla 1.20.1');

    const saved = (await page.evaluate(() => window.api.instances.list())).find((i) => i.name === 'Форма E2E');
    assert.ok(saved, 'the build is not in the store');
    assert.equal(saved.mcVersion, '1.20.1');
    assert.equal(saved.loader, 'vanilla');

    assert.deepEqual(errors, [], 'errors in the window');
    await checkNetwork(t, app, rendererRequests);
  });
});

test('every tab of a build page and of its settings opens', { timeout: 180_000 }, async (t) => {
  await withLauncher(async ({ app, page, errors, rendererRequests }) => {
    await setNetRoutes(app, ROUTES); // the "Установка" tab of the settings reads the version list
    await createViaApi(page, 'Вкладки E2E');
    await openFromLibrary(page, 'Вкладки E2E');

    // Instance.jsx TABS: each one is checked by something only that tab draws (a fresh vanilla build: no worlds, no logs yet).
    const scope = page.locator('.instance-page');
    const TABS = [
      { label: 'Контент', marker: scope.locator('.content-dropzone .content-toolbar button', { hasText: 'Найти проекты' }) },
      { label: 'Файлы', marker: scope.locator('.fm-wrap .fm-breadcrumbs', { hasText: 'Корень сборки' }) },
      { label: 'Миры', marker: scope.locator('.empty-state', { hasText: 'Пока нет сохранённых миров' }) },
      { label: 'Сервера', marker: scope.locator('.content-toolbar button', { hasText: 'Добавить сервер' }) },
      { label: 'Журнал', marker: scope.locator('.log-tab .log-view') },
    ];
    const buttons = scope.locator('.tab-bar .tab-bar-btn');
    assert.deepEqual((await buttons.allTextContents()).map((s) => s.trim()).sort(), TABS.map((x) => x.label).sort(),
      'the tabs of the build page changed - update TABS here (Instance.jsx)');
    for (const tab of TABS) {
      await buttons.filter({ hasText: new RegExp(`^${tab.label}$`) }).click();
      await tab.marker.first().waitFor({ timeout: 15_000 });
      assert.equal((await scope.locator('.tab-bar .tab-bar-btn.active').textContent()).trim(), tab.label);
      for (const other of TABS) if (other !== tab) assert.equal(await other.marker.count(), 0, `"${other.label}" is still shown on "${tab.label}"`);
    }

    // The settings window (InstanceSettingsModal.jsx TABS).
    await scope.locator('button[title="Настройки сборки"]').click();
    const modal = page.locator('.settings-modal');
    await modal.waitFor();
    const content = modal.locator('.settings-modal-content');
    const SETTINGS_TABS = [
      { label: 'Основные', marker: content.locator('input[placeholder^="Доп. аргументы JVM"]') },
      { label: 'Установка', marker: content.locator('.install-info-table') },
      { label: 'Игра', marker: content.locator('.settings-block-label', { hasText: 'Настройки игры (эталон)' }) },
    ];
    const nav = modal.locator('.settings-modal-nav-item');
    assert.deepEqual((await nav.allTextContents()).map((s) => s.trim()), SETTINGS_TABS.map((x) => x.label),
      'the tabs of the build settings changed - update SETTINGS_TABS here (InstanceSettingsModal.jsx)');
    for (const tab of SETTINGS_TABS) {
      await nav.filter({ hasText: tab.label }).click();
      await tab.marker.waitFor({ timeout: 15_000 });
      assert.equal((await modal.locator('.settings-modal-nav-item.active').textContent()).trim(), tab.label);
      for (const other of SETTINGS_TABS) if (other !== tab) assert.equal(await other.marker.count(), 0, `"${other.label}" is still shown on "${tab.label}"`);
    }
    await modal.locator('.settings-modal-header .icon-btn').click();
    await modal.waitFor({ state: 'detached' });

    assert.deepEqual(errors, [], 'errors in the window');
    await checkNetwork(t, app, rendererRequests);
  });
});

// The main process refuses JVM flags that run a system command (safe.js checkJavaArgs). The string below is only text: nothing is
// started, the game is never launched by this test.
test('build settings: a dangerous JVM argument is refused visibly, a normal one is saved', { timeout: 180_000 }, async (t) => {
  await withLauncher(async ({ app, page, errors, rendererRequests }) => {
    await setNetRoutes(app, ROUTES);
    const created = await createViaApi(page, 'Java E2E');
    await openFromLibrary(page, 'Java E2E');

    const openSettings = async () => {
      await page.locator('.instance-page button[title="Настройки сборки"]').click();
      const modal = page.locator('.settings-modal');
      await modal.waitFor();
      const input = modal.locator('input[placeholder^="Доп. аргументы JVM"]');
      assert.equal(await input.count(), 1, 'the JVM arguments field is not found - InstanceSettingsModal.jsx changed');
      return { modal, input };
    };
    const storedArgs = async () => (await page.evaluate(() => window.api.instances.list())).find((i) => i.id === created.id).javaArgs ?? null; // a fresh build has no key yet
    const javaError = (modal) => modal.locator('.error-text', { hasText: 'OnError' });

    let { modal, input } = await openSettings();
    // Refused: the person must see why (saving happens when the field loses focus).
    await input.fill('-XX:OnError=calc');
    await input.blur();
    await javaError(modal).waitFor({ timeout: 10_000 });
    assert.match(await javaError(modal).textContent(), /запрещен/);
    assert.equal(await storedArgs(), null, 'a refused argument must not be stored');

    // The legal pair: saved, the error goes away, and it is still there after the settings are opened again.
    await input.fill('-XX:+UseG1GC');
    await input.blur();
    await page.waitForFunction(async (id) => (await window.api.instances.list()).find((i) => i.id === id).javaArgs === '-XX:+UseG1GC', created.id);
    await javaError(modal).waitFor({ state: 'detached' });
    await modal.locator('.settings-modal-header .icon-btn').click();
    await modal.waitFor({ state: 'detached' });

    ({ modal, input } = await openSettings());
    assert.equal(await input.inputValue(), '-XX:+UseG1GC', 'the saved argument must be shown when the settings are opened again');
    assert.equal(await javaError(modal).count(), 0);

    assert.deepEqual(errors, [], 'errors in the window');
    await checkNetwork(t, app, rendererRequests);
  });
});
