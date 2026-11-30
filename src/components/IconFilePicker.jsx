import { BoxIcon, EditIcon } from './Icons.jsx';

export default function IconFilePicker({ icon, onClick, disabled, Placeholder = BoxIcon, title = 'Выбрать файл иконки' }) {
  return (
    <button
      type="button"
      className="settings-icon-picker"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label="Выбрать файл иконки"
    >
      {icon ? <img src={icon} alt="" /> : <Placeholder width={28} height={28} />}
      <span className="settings-icon-picker-edit"><EditIcon width={13} height={13} /></span>
    </button>
  );
}
