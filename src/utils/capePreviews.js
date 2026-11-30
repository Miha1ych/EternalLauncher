const textures = import.meta.glob('../assets/capes-local/*.png', { eager: true, import: 'default' });

export function bundledCapePreview(id) {
  return textures[`../assets/capes-local/${id}-cape.png`];
}

export function withCapePreviews(capes) {
  return capes.map((cape) => {
    const preview = bundledCapePreview(cape.id);
    return preview ? { ...cape, url: preview } : cape;
  });
}
