import newspaper from '../assets/pixel/newspaper.png';
import './News.css';

export default function NewsButton({ variant, onOpen, unread }) {
  const placement = variant === 'side' ? 'sidebar-icon' : 'news-button-play';
  const label = unread ? 'Новости — есть непрочитанное' : 'Новости';
  return (
    <button
      type="button"
      className={`news-button ${placement}${unread ? ' is-unread' : ''}`}
      title={label}
      aria-label={label}
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      <img src={newspaper} alt="" />
      {unread && <span className="news-unread-mark" aria-hidden="true" />}
    </button>
  );
}
