export default function PremiumSwatches({ colors, selectedId, onSelect, disabled, allowClear }) {
  return (
    <div className="premium-swatches" role="group" aria-label="Палитра ника">
      {allowClear && (
        <button type="button" onClick={() => onSelect(null)} disabled={disabled} aria-pressed={!selectedId}>Без цвета</button>
      )}
      {colors.map((color) => (
        <button
          type="button"
          key={color.id}
          style={{ background: color.stops.length === 1 ? color.stops[0] : `linear-gradient(135deg, ${color.stops.join(', ')})` }}
          onClick={() => onSelect(color.id)}
          disabled={disabled}
          aria-pressed={selectedId === color.id}
          aria-label={color.name}
          title={color.name}
        />
      ))}
    </div>
  );
}
