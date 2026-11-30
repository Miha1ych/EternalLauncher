import { CloseIcon } from './Icons.jsx';
import newspaper from '../assets/pixel/newspaper.png';
import { launcherNews } from '../news.js';
import './News.css';

const publicationDate = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export default function NewsDialog({ dialogRef }) {
  function closeFromBackdrop(event) {
    if (event.target !== event.currentTarget) return;
    const dialog = event.currentTarget;
    const { left, top, right, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) {
      dialog.close();
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="modal news-dialog"
      aria-labelledby="news-title"
      onClick={closeFromBackdrop}
    >
      <header className="news-header">
        <img src={newspaper} alt="" />
        <h2 id="news-title">Новости лаунчера</h2>
        <button type="button" className="news-close" aria-label="Закрыть новости" onClick={() => dialogRef.current.close()}>
          <CloseIcon width={18} height={18} aria-hidden="true" />
        </button>
      </header>
      {launcherNews.map(({ id, publishedOn, title, paragraphs }) => (
        <article key={id} className="news-article">
          <time className="news-date" dateTime={publishedOn}>{publicationDate.format(new Date(publishedOn))}</time>
          <h3>{title}</h3>
          {paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
        </article>
      ))}
    </dialog>
  );
}
