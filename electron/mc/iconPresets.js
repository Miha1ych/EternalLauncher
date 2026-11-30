const fs = require('fs');
const path = require('path');
const { decodePng } = require('./pngLite');

function composeIcon(background, overlay) {
  const { encodePng } = require('./worldmap/regionRender');
  const decode = (preset) => decodePng(Buffer.from(preset.dataUrl.split(',')[1], 'base64'));
  const { data, width, height } = decode(background);
  const layer = decode(overlay);
  if (layer.width !== width || layer.height !== height) throw new Error('Размеры слоёв иконки не совпадают.');

  for (let i = 0; i < data.length; i += 4) {
    const front = layer.data[i + 3] / 255;
    if (front === 0) continue;
    const back = (data[i + 3] / 255) * (1 - front);
    const alpha = front + back;
    for (let channel = 0; channel < 3; channel++) {
      data[i + channel] = Math.round((layer.data[i + channel] * front + data[i + channel] * back) / alpha);
    }
    data[i + 3] = Math.round(alpha * 255);
  }
  return `data:image/png;base64,${encodePng(data, width, height).toString('base64')}`;
}

function createCatalog(directory, overlayCategory, overlayKey, layerError) {
  const dir = path.join(__dirname, '..', 'assets', directory);
  let cache;

  function list() {
    if (cache) return cache;
    cache = [];
    try {
      const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
      for (const item of Array.isArray(index) ? index : []) {
        if (typeof item?.id !== 'string' || !/^[a-z0-9_-]{1,24}$/.test(item.id)) continue;
        try {
          const buf = fs.readFileSync(path.join(dir, `${item.id}.png`));
          cache.push({ id: item.id, name: String(item.name || item.id).slice(0, 30), category: item.category || 'icon', dataUrl: `data:image/png;base64,${buf.toString('base64')}` });
        } catch { /* a missing file just isn't offered */ }
      }
    } catch { /* no presets */ }
    return cache;
  }

  // Only a matching id from the bundled catalog can select an image.
  const find = (id) => list().find((preset) => preset.id === id);

  function resolve(presetId, overlayId = null) {
    const preset = find(presetId);
    if (!preset || preset.category === overlayCategory) throw new Error('Такой иконки нет');
    const overlay = overlayId === null ? null : find(overlayId);
    if (overlayId !== null && (preset.category !== 'background' || overlay?.category !== overlayCategory)) {
      throw new Error(layerError);
    }
    const icon = overlay ? composeIcon(preset, overlay) : preset.dataUrl;
    return preset.category === 'background' ? { icon, iconLayers: { backgroundId: preset.id, [overlayKey]: overlayId } } : { icon };
  }

  function resolveLayers(layers) {
    if (!layers || typeof layers !== 'object' || Array.isArray(layers)
      || typeof layers.backgroundId !== 'string'
      || (layers[overlayKey] != null && typeof layers[overlayKey] !== 'string')) {
      throw new Error(layerError);
    }
    const appearance = resolve(layers.backgroundId, layers[overlayKey] ?? null);
    if (!appearance.iconLayers) throw new Error('Выберите фон иконки.');
    return appearance;
  }

  return { list, find, resolve, resolveLayers };
}

module.exports = {
  instanceIcons: createCatalog('instance-icons', 'worm', 'wormId', 'Выберите фон и червяка из списка.'),
  folderIcons: createCatalog('folder-icons', 'folder', 'overlayId', 'Выберите фон и значок папки из списка.'),
};
