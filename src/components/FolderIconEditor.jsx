import { useState } from 'react';
import IconBuilder from './IconBuilder.jsx';
import IconFilePicker from './IconFilePicker.jsx';
import { FolderIcon } from './Icons.jsx';

export default function FolderIconEditor({ folder, draft, onChange, busy, setBusy, disabled }) {
  const [settingsLayers, setSettingsLayers] = useState(folder?.iconLayers);
  const [error, setError] = useState(null);
  const icon = folder ? folder.icon : draft?.icon;
  const layers = folder ? settingsLayers : draft?.iconLayers;
  const locked = busy || disabled;

  async function updateIcon(request, onSuccess) {
    if (locked) return;
    setBusy(true);
    setError(null);
    try {
      const result = await request();
      if (result.ok) onSuccess(result);
      else if (!result.canceled) setError(result.error || 'Не удалось сохранить иконку.');
    } catch {
      setError('Не удалось изменить иконку.');
    } finally {
      setBusy(false);
    }
  }

  function pickFile() {
    if (folder) {
      return updateIcon(() => window.api.folders.setIcon(folder.id), (result) => {
        setSettingsLayers(null);
        onChange(result.folder);
      });
    }
    return updateIcon(() => window.api.folders.pickDraftIcon(), ({ icon, token }) => onChange({ icon, iconToken: token }));
  }

  function changeLayers(iconLayers) {
    setError(null);
    if (folder) setSettingsLayers(iconLayers);
    else onChange({ iconLayers });
  }

  function saveLayers(backgroundId, overlayId) {
    return updateIcon(
      () => window.api.folders.setIconPreset(folder.id, { backgroundId, overlayId }),
      (result) => {
        setSettingsLayers(result.folder.iconLayers);
        onChange(result.folder);
      },
    );
  }

  return (
    <div className="field" role="group" aria-label="Иконка папки">
      <div className="settings-block-label">Иконка</div>
      <IconFilePicker icon={icon} onClick={pickFile} disabled={locked} Placeholder={FolderIcon} />
      <IconBuilder
        kind="folders"
        layers={layers}
        currentIcon={icon}
        onChange={changeLayers}
        onSave={folder ? saveLayers : undefined}
        disabled={locked}
      />
      {error && <div className="error-text" role="alert">{error}</div>}
    </div>
  );
}
