// Показывает тихую поломку, при которой картинка видна на плитке, но выбранные слои теряются при повторном открытии.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ROOT, enterApp, openSidebarPage, withLauncher } = require('./helpers');

test('folder icons can be composed, edited and replaced with a file', { timeout: 180_000 }, async () => {
  await withLauncher(async ({ app, page, errors }) => {
    await openSidebarPage(page, 'Библиотека');
    await page.getByRole('button', { name: 'Новая папка', exact: true }).click();
    const create = page.getByRole('dialog', { name: 'Новая папка' });
    await create.getByLabel('Название').fill('Папка E2E');
    await create.getByText('Собрать иконку').click();
    const backgrounds = (modal) => modal.getByRole('group', { name: 'Фоны иконки' });
    const overlays = (modal) => modal.getByRole('group', { name: 'Значки папок' });
    const choice = (group, name) => group.getByRole('button', { name, exact: true });
    const preview = create.getByRole('img', { name: 'Предпросмотр иконки' });

    await choice(overlays(create), 'Оранжевая папка').click();
    await create.getByRole('button', { name: 'Создать', exact: true }).click();
    assert.match(await create.getByRole('alert').textContent(), /Выберите фон/);
    await choice(backgrounds(create), 'Серо-синий').click();
    assert.equal(await backgrounds(create).getByRole('button').count(), 6);
    assert.equal(await overlays(create).getByRole('button').count(), 6);
    assert.equal(await preview.locator('img').count(), 2);
    await create.getByRole('button', { name: 'Создать', exact: true }).click();
    await create.waitFor({ state: 'detached' });

    const tile = page.locator('.folder-tile').filter({ hasText: 'Папка E2E' });
    const tileIcon = tile.locator('.folder-tile-icon img');
    const saved = () => page.evaluate(async () => (await window.api.folders.list()).find((folder) => folder.name === 'Папка E2E'));
    const original = await saved();
    assert.deepEqual(original.iconLayers, { backgroundId: 'folder_slate_background', overlayId: 'folder_orange_icon' });
    assert.equal(await tileIcon.getAttribute('src'), original.icon);

    async function openSettings() {
      await tile.click({ button: 'right' });
      await page.getByRole('button', { name: 'Настройки папки' }).click();
      const modal = page.getByRole('dialog', { name: 'Настройки папки' });
      await modal.getByText('Собрать иконку').click();
      return modal;
    }

    await page.reload();
    await enterApp(page);
    await openSidebarPage(page, 'Библиотека');
    const settings = await openSettings();
    assert.equal(await choice(backgrounds(settings), 'Серо-синий').getAttribute('aria-pressed'), 'true');
    assert.equal(await choice(overlays(settings), 'Оранжевая папка').getAttribute('aria-pressed'), 'true');
    await choice(overlays(settings), 'Магическая папка').click();
    await settings.getByRole('button', { name: 'Сохранить иконку' }).click();
    await page.waitForFunction(async (id) => (await window.api.folders.list()).find((folder) => folder.id === id)?.iconLayers?.overlayId === 'folder_magic_icon', original.id);
    const updated = await saved();
    assert.notEqual(updated.icon, original.icon);
    await page.waitForFunction((src) => document.querySelector('.folder-tile-icon img')?.getAttribute('src') === src, updated.icon);

    // Подменяем только системный диалог. Лаунчер сам читает PNG и сохраняет его через настоящий обработчик.
    const file = path.join(ROOT, 'electron', 'assets', 'folder-icons', 'folder_tech_icon.png');
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
    }, file);
    await settings.getByRole('button', { name: 'Выбрать файл иконки' }).click();
    await page.waitForFunction(async (id) => (await window.api.folders.list()).find((folder) => folder.id === id)?.iconLayers === undefined, original.id);
    const uploaded = await saved();
    assert.notEqual(uploaded.icon, updated.icon);
    await settings.getByRole('button', { name: 'Закрыть' }).click();
    assert.equal(await tileIcon.getAttribute('src'), uploaded.icon);

    await page.getByRole('button', { name: 'Новая папка', exact: true }).click();
    await create.getByLabel('Название').fill('Папка из файла E2E');
    await create.getByRole('button', { name: 'Выбрать файл иконки' }).click();
    await create.locator('.settings-icon-picker img').waitFor();
    await create.getByRole('button', { name: 'Создать', exact: true }).click();
    await create.waitFor({ state: 'detached' });
    const uploadedTile = page.locator('.folder-tile').filter({ hasText: 'Папка из файла E2E' });
    assert.equal(await uploadedTile.locator('.folder-tile-icon img').getAttribute('src'), uploaded.icon);

    const pair = await page.evaluate(async () => {
      const first = await window.api.instances.create({ name: 'Первая E2E', mcVersion: '1.20.1' });
      const second = await window.api.instances.create({ name: 'Вторая E2E', mcVersion: '1.20.1' });
      return [first.id, second.id];
    });
    await page.reload();
    await enterApp(page);
    await openSidebarPage(page, 'Библиотека');
    const first = page.locator('.instance-tile').filter({ hasText: 'Первая E2E' });
    const second = page.locator('.instance-tile').filter({ hasText: 'Вторая E2E' });
    await first.dragTo(second);
    const merge = page.getByRole('dialog', { name: 'Объединить в папку' });
    await merge.getByLabel('Название папки').fill('Объединение E2E');
    await merge.getByText('Собрать иконку').click();
    await choice(backgrounds(merge), 'Магия').click();
    await choice(overlays(merge), 'Техническая папка').click();
    await merge.getByRole('button', { name: 'Создать папку' }).click();
    await merge.waitFor({ state: 'detached' });
    const merged = await page.evaluate(async (ids) => {
      const folder = (await window.api.folders.list()).find((item) => item.name === 'Объединение E2E');
      const builds = (await window.api.instances.list()).filter((build) => ids.includes(build.id));
      return { folder, folderIds: builds.map((build) => build.folderId) };
    }, pair);
    assert.deepEqual(merged.folder.iconLayers, { backgroundId: 'folder_magic_background', overlayId: 'folder_tech_icon' });
    assert.deepEqual(merged.folderIds, [merged.folder.id, merged.folder.id]);
    assert.deepEqual(errors, []);
  });
});
