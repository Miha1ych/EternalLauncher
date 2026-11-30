// Настройки мода Female Gender для персонажа в лаунчере (чтобы на главном экране и в «Скинах» была видна грудь, как в игре).
// Берутся из той сборки с модом, в которую играли последней; без мода или без аккаунта — null (персонаж как обычно).
import { useEffect, useState } from 'react';

export const GENDER_CHANGED = 'eternal:gender-changed';

export function useGenderLook(account) {
  const [result, setResult] = useState(null);
  const id = account?.id || null;

  useEffect(() => {
    if (!id) return undefined;
    let request = 0;
    async function load() {
      const current = ++request;
      const response = await window.api.genderMod.look(id).catch(() => null);
      if (current !== request) return;
      const look = response?.ok && response.present ? { ...response.settings, uv: response.uv || undefined } : null;
      setResult({ id, look });
    }
    load();
    window.addEventListener(GENDER_CHANGED, load);
    return () => { request++; window.removeEventListener(GENDER_CHANGED, load); };
  }, [id]);

  return result?.id === id ? result.look : null;
}
