import { useState } from 'react';
import FolderIconEditor from './FolderIconEditor.jsx';

export default function FolderSettingsModal({ folder, onClose, onUpdated }) {
  const [busy, setBusy] = useState(false);
  const close = busy ? undefined : onClose;

  return (
    <div className="modal-overlay" onClick={close}>
      <div className="modal" role="dialog" aria-label="Настройки папки" onClick={(e) => e.stopPropagation()}>
        <h2>Настройки папки</h2>
        <p className="settings-block-hint">{folder.name}</p>
        <FolderIconEditor folder={folder} onChange={onUpdated} busy={busy} setBusy={setBusy} />
        <div className="modal-actions">
          <button className="btn" onClick={close} disabled={busy}>Закрыть</button>
        </div>
      </div>
    </div>
  );
}
