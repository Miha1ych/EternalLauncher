// Готовые иконки и фоны для сборки: клик по иконке — onPick(пресет). selected — id или dataUrl выбранной сейчас.
export default function IconPresetPicker({ presets, selected, onPick, disabled = false }) {
  if (presets.length === 0) return null;
  return (
    <div className="icon-presets">
      {presets.map((p) => (
        <button
          key={p.id}
          type="button"
          className={`icon-preset ${selected === p.id || selected === p.dataUrl ? 'active' : ''}`}
          onClick={() => onPick(p)}
          title={p.name}
          aria-pressed={selected === p.id || selected === p.dataUrl}
          disabled={disabled}
        >
          <img src={p.dataUrl} alt={p.name} />
        </button>
      ))}
    </div>
  );
}
