import { useEffect, useState } from 'react';
import { BoxIcon, ChevronDownIcon, FolderIcon, PaletteIcon } from './Icons.jsx';
import IconPresetPicker from './IconPresetPicker.jsx';

const instanceLayers = { category: 'worm', key: 'wormId', label: 'Червяки', Placeholder: BoxIcon };
const folderLayers = { category: 'folder', key: 'overlayId', label: 'Значки папок', Placeholder: FolderIcon };

export default function IconBuilder({ kind = 'instances', layers, currentIcon, onChange, onSave, disabled }) {
  const [presets, setPresets] = useState([]);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    let active = true;
    window.api[kind].iconPresets().then((list) => {
      if (active) setPresets(list);
    }).catch(() => {
      if (active) setLoadError(true);
    });
    return () => { active = false; };
  }, [kind]);

  const { category, key, label, Placeholder } = kind === 'folders' ? folderLayers : instanceLayers;
  const backgrounds = presets.filter((preset) => preset.category === 'background');
  const overlays = presets.filter((preset) => preset.category === category);
  const background = backgrounds.find((p) => p.id === layers?.backgroundId || (!layers?.backgroundId && p.dataUrl === currentIcon));
  const overlay = overlays.find((p) => p.id === layers?.[key]);

  return (
    <details className={`settings-icon-builder${kind === 'folders' ? ' folder-icon-builder' : ''}`}>
      <summary className="settings-icon-builder-toggle">
        <PaletteIcon width={18} height={18} aria-hidden="true" />
        <span>Собрать иконку</span>
        <ChevronDownIcon className="settings-icon-builder-chevron" width={16} height={16} aria-hidden="true" />
      </summary>
      {loadError && <p className="error-text">Не удалось загрузить пресеты иконок.</p>}
      <div className="settings-icon-layers" role="group" aria-label="Фоны иконки">
        <div className="settings-block-label">Фоны</div>
        <IconPresetPicker presets={backgrounds} selected={background?.id} onPick={(p) => onChange({ backgroundId: p.id, [key]: overlay?.id ?? null })} disabled={disabled} />
      </div>
      <div className="settings-icon-layers" role="group" aria-label={label}>
        <div className="settings-block-label">{label}</div>
        <IconPresetPicker presets={overlays} selected={overlay?.id} onPick={(p) => onChange({ backgroundId: background?.id ?? null, [key]: overlay?.id === p.id ? null : p.id })} disabled={disabled} />
      </div>
      <div className="settings-icon-result">
        <div className="settings-icon-composite" role="img" aria-label="Предпросмотр иконки">
          {background && <img src={background.dataUrl} alt="" />}
          {overlay && <img src={overlay.dataUrl} alt="" />}
          {!background && !overlay && <Placeholder width={26} height={26} />}
        </div>
        {onSave && (
          <button type="button" className="btn btn-primary" onClick={() => onSave(background.id, overlay?.id ?? null)} disabled={!background || disabled}>
            Сохранить иконку
          </button>
        )}
      </div>
    </details>
  );
}
