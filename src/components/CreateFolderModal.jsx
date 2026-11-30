import { useState } from 'react';
import FolderIconEditor from './FolderIconEditor.jsx';

export default function CreateFolderModal({ instanceA, instanceB, onClose, onCreated }) {
  const merging = Boolean(instanceA && instanceB);
  const [name, setName] = useState(merging ? 'Новая папка' : '');
  const [busy, setBusy] = useState(false);
  const [iconBusy, setIconBusy] = useState(false);
  const [iconDraft, setIconDraft] = useState(null);
  const [error, setError] = useState(null);
  const locked = busy || iconBusy;
  const close = locked ? undefined : onClose;
  const title = merging ? 'Объединить в папку' : 'Новая папка';

  async function handleCreate(e) {
    e.preventDefault();
    if (locked || (merging && !name.trim())) return;
    setError(null);
    const iconLayers = iconDraft?.iconLayers;
    if (iconLayers?.overlayId && !iconLayers.backgroundId) {
      setError('Выберите фон для значка папки.');
      return;
    }
    const appearance = {
      iconToken: iconDraft?.iconToken,
      iconLayers: iconLayers?.backgroundId ? iconLayers : null,
    };
    setBusy(true);
    try {
      const res = merging
        ? await window.api.instances.mergeIntoFolder(instanceA.id, instanceB.id, name.trim(), appearance)
        : await window.api.folders.create(name.trim(), appearance);
      if (res.ok) onCreated(res.folder, res.instances);
      else setError(res.error || 'Не удалось создать папку.');
    } catch {
      setError('Не удалось создать папку.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={close}>
      <form className="modal" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()} onSubmit={handleCreate}>
        <h2>{title}</h2>
        {merging && (
          <p className="settings-block-hint" style={{ marginTop: -6 }}>
            «{instanceA.name}» и «{instanceB.name}» окажутся в одной новой папке.
          </p>
        )}
        <div className="field">
          <label htmlFor="new-folder-name">{merging ? 'Название папки' : 'Название'}</label>
          <input
            id="new-folder-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Моя папка"
            autoFocus
            onFocus={merging ? (e) => e.target.select() : undefined}
          />
        </div>
        <FolderIconEditor
          draft={iconDraft}
          busy={iconBusy}
          setBusy={setIconBusy}
          disabled={busy}
          onChange={(value) => { setIconDraft(value); setError(null); }}
        />
        {error && <div className="error-text" role="alert">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={close} disabled={locked}>Отмена</button>
          <button type="submit" className="btn btn-primary" disabled={locked || (merging && !name.trim())}>
            {busy ? 'Создание…' : merging ? 'Создать папку' : 'Создать'}
          </button>
        </div>
      </form>
    </div>
  );
}
