// Голова аккаунта (с вторым слоем): у Microsoft — скин аккаунта, у оффлайн-аккаунта — скин из библиотеки, который он носит в игре.
// Если своего скина нет — голова одного из стандартных персонажей Minecraft (тот же, что стоит на сцене, см. utils/defaultSkin.js).
import { useEffect, useState } from 'react';
import SkinFace from './SkinFace.jsx';
import { UserIcon } from './Icons.jsx';
import { defaultSkinFor, SKIN_LIBRARY_CHANGED } from '../utils/defaultSkin.js';

const cache = new Map(); // id скина из библиотеки → dataUrl (содержимое скина по id не меняется)
async function loadList() {
  const list = (await window.api.skins.list()) || [];
  for (const s of list) cache.set(s.id, s.dataUrl);
  return list;
}

async function wornSkinUrl(id) {
  if (cache.has(id)) return cache.get(id);
  await loadList();
  return cache.get(id) || null;
}

export function useAccountSkinUrl(account) {
  // На неосновном оффлайн-аккаунте скины Eternal не работают, выбранный когда-то скин не показываем
  const wornId = account?.type === 'offline' && account.isMain !== false ? account.offlineSkinId || null : null;
  const [worn, setWorn] = useState(() => (wornId ? cache.get(wornId) || null : null));
  const own = wornId ? worn : (account?.skinUrl || null);
  const needFallback = !!account && !own && !wornId; // while a chosen skin is still being read, no stand-in flashes up
  const [fallback, setFallback] = useState(null);

  useEffect(() => {
    let alive = true;
    if (!wornId) { setWorn(null); return undefined; }
    wornSkinUrl(wornId).then((u) => { if (alive) setWorn(u); }).catch(() => { if (alive) setWorn(null); });
    return () => { alive = false; };
  }, [wornId]);

  useEffect(() => {
    let alive = true;
    if (!needFallback) { setFallback(null); return undefined; }
    let receivedUpdate = false;
    const showFallback = (list) => setFallback(defaultSkinFor(account, list)?.dataUrl || null);
    function onLibraryChanged(event) {
      receivedUpdate = true;
      showFallback(event.detail);
    }
    window.addEventListener(SKIN_LIBRARY_CHANGED, onLibraryChanged);
    loadList()
      .then((list) => { if (alive && !receivedUpdate) showFallback(list); })
      .catch(() => { if (alive && !receivedUpdate) setFallback(null); });
    return () => {
      alive = false;
      window.removeEventListener(SKIN_LIBRARY_CHANGED, onLibraryChanged);
    };
  }, [needFallback, account?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return own || (needFallback ? fallback : null);
}

export default function AccountFace({ account, size, iconSize = 20 }) {
  const url = useAccountSkinUrl(account);
  return url ? <SkinFace src={url} size={size} /> : <UserIcon width={iconSize} height={iconSize} />;
}
