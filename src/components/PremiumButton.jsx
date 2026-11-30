import { usePremium, nickStyle } from '../utils/usePremium.js';
import starPng from '../assets/pixel/star_x8.png';

// variant: 'side' (боковая панель) | 'pill' (главный экран, настройки)
export default function PremiumButton({ variant = 'pill', selected = false, onNavigate }) {
  return (
    <button
      type="button"
      className={variant === 'side' ? `sidebar-icon pm-star ${selected ? 'active' : ''}` : 'pm-star pill'}
      onClick={() => onNavigate('premium')}
      title="Премиум"
      aria-label="Премиум"
      aria-current={selected ? 'page' : undefined}
    >
      <img src={starPng} alt="" />
    </button>
  );
}

// Имя игрока: если у подписчика выбран цвет — градиентом.
export function NickText({ name, className }) {
  const p = usePremium();
  const style = p.active && p.nickColor ? nickStyle(p.colors, p.nickColor) : undefined;
  return <span className={className} style={style}>{name}</span>;
}
