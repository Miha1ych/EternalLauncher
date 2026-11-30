export const SKIN_LIBRARY_CHANGED = 'eternal:skin-library-changed';

// Show a vanilla preview only while the player has no imported skins.
export function defaultSkinFor(account, skins) {
  if (!account || skins?.some((s) => s && !s.vanilla)) return null;
  const pool = (skins || []).filter((s) => s && s.vanilla && s.dataUrl);
  if (!pool.length) return null;
  const key = String(account.id || account.name || '');
  let h = 0;
  for (let i = 0; i < key.length; i += 1) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return pool[h % pool.length];
}
