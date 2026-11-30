import { useEffect, useState } from 'react';
import { CheckIcon } from '../components/Icons.jsx';
import PremiumCape from '../components/PremiumCape.jsx';
import PremiumGamePreview from '../components/PremiumGamePreview.jsx';
import PremiumSwatches from '../components/PremiumSwatches.jsx';
import SkinFace from '../components/SkinFace.jsx';
import { SUPPORTERS } from '../utils/authors.js';
import { usePremium, refreshPremium, chooseNickColor, nickStyle } from '../utils/usePremium.js';
import starPng from '../assets/pixel/star_x8.png';
import capesPng from '../assets/pixel/capes.png';
import skinsPng from '../assets/pixel/skins.png';
import libraryPng from '../assets/pixel/library.png';
import { bundledCapePreview } from '../utils/capePreviews.js';
import './premium.css';

const SITE = 'https://aestmc.ru';
const BOOSTY = 'https://boosty.to/miha1ych';
const open = (url) => window.api.shell.openExternal(url);
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long' });

function CapeShowcase() {
  const capes = ['eternal', 'caaat', 'rose']
    .map((id) => ({ id, texture: bundledCapePreview(id) }))
    .filter(({ texture }) => texture);
  if (capes.length === 0) return null;

  return (
    <figure className="premium-showcase">
      <div className="premium-showcase-capes" aria-hidden="true">
        {capes.map(({ id, texture }) => <PremiumCape key={id} texture={texture} turn={id === 'caaat' ? -1 : 1} />)}
      </div>
      <figcaption>Уникальные плащи</figcaption>
    </figure>
  );
}

function PremiumOffer({ premium, account }) {
  return (
    <>
      <header className="premium-hero">
        <div className="premium-hero-copy">
          <img src={starPng} className="premium-hero-star" alt="" />
          <h1>Eternal <span>Premium</span></h1>
          <p>Уникальные плащи для лицензионных и офлайн-аккаунтов, сердечки и цвет ника. Твоя подписка помогает развивать Eternal.</p>
          <div className="premium-actions">
            <button type="button" className="premium-primary" onClick={() => open(BOOSTY)}>Получить Премиум</button>
            <button type="button" className="premium-secondary" onClick={() => open(`${SITE}/account.html`)}>У меня есть ключ</button>
          </div>
        </div>
        <CapeShowcase />
      </header>

      <PremiumGamePreview
        account={account}
        nickname={premium.nick || account?.name || 'Nickname'}
        colors={premium.colors}
      />

      <section className="premium-section" aria-labelledby="premium-activation">
        <h2 id="premium-activation">Как подключить</h2>
        <ol className="premium-steps">
          <li><strong>Оформи подписку</strong><span>На странице автора на Boosty.</span></li>
          <li><strong>Получи ключ</strong><span>Его пришлют после оплаты.</span></li>
          <li><strong>Введи ключ на сайте</strong><span>Активируй его в личном кабинете и вернись в лаунчер.</span></li>
        </ol>
        <p className="premium-note">Для запуска игры и основных функций лаунчера подписка не нужна.</p>
      </section>

      {SUPPORTERS.length > 0 && (
        <section className="premium-section" aria-labelledby="premium-supporters">
          <h2 id="premium-supporters">Поддержали Eternal</h2>
          <div className="premium-supporters">
            {SUPPORTERS.map((supporter, i) => (
              <div className="author" key={`${supporter.name}:${i}`} data-name={supporter.name || undefined}>
                <SkinFace src={supporter.skin} size={46} className="author-head" />
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function NickColor({ premium, account }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function pick(id) {
    setBusy(true);
    setError(null);
    try {
      const result = await chooseNickColor(id);
      if (!result?.ok) setError(result?.error || 'Не удалось выбрать цвет');
    } catch {
      setError('Не удалось выбрать цвет');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="premium-card premium-color" aria-labelledby="premium-color">
      <h2 id="premium-color">Цвет ника</h2>
      <div className="premium-sample">
        <span style={nickStyle(premium.colors, premium.nickColor)}>{premium.nick || account?.name || 'Твой ник'}</span>
      </div>
      <PremiumSwatches colors={premium.colors} selectedId={premium.nickColor} onSelect={pick} disabled={busy} allowClear />
      <p className="premium-note">Цвет виден в лаунчере, на сайте и в игре у игроков Eternal на Minecraft 26.1+ и NeoForge 1.20.5+. В игре применится при следующем запуске.</p>
      {error && <p className="error-text" role="alert">{error}</p>}
    </section>
  );
}

function PremiumPanel({ premium, account, onNavigate }) {
  const expires = premium.expiresAt ? new Date(premium.expiresAt) : null;
  let status = 'Подписка активна';
  if (expires?.getFullYear() >= 9000) status += ' навсегда';
  else if (expires && Number.isFinite(expires.getTime())) status += ` до ${dateFormat.format(expires)}`;
  const shortcuts = [
    { title: 'Уникальные плащи', description: 'Выбрать плащ', icon: <img src={capesPng} alt="" />, action: () => onNavigate('skins', { view: 'capes' }) },
    { title: 'Частицы «Сердечки»', description: 'Настроить частицы', icon: <span className="premium-heart" aria-hidden="true">♥</span>, action: () => onNavigate('skins', { view: 'particles' }) },
    { title: 'Костюмы для скина', description: 'На сайте Eternal', icon: <img src={skinsPng} alt="" />, url: `${SITE}/skins.html` },
    { title: 'Сборки Mihalych', description: 'На сайте Eternal', icon: <img src={libraryPng} alt="" />, url: `${SITE}/builds.html` },
  ];

  return (
    <>
      <header className="premium-hero premium-hero-subscriber">
        <div className="premium-hero-copy">
          <img src={starPng} className="premium-hero-star" alt="" />
          <h1>Твой <span>Премиум</span></h1>
          <div className="premium-status"><CheckIcon width={16} height={16} /> {status}</div>
          <div className="premium-actions">
            <button type="button" className="premium-secondary" onClick={() => open(BOOSTY)}>Продлить на Boosty</button>
          </div>
        </div>
        <CapeShowcase />
      </header>

      <div className="premium-member-grid premium-section">
        <NickColor premium={premium} account={account} />
        <section className="premium-card premium-access" aria-labelledby="premium-access">
          <h2 id="premium-access">Что у тебя открыто</h2>
          <div className="premium-links">
            {shortcuts.map(({ title, description, icon, action, url }) => (
              <button type="button" key={title} onClick={url ? () => open(url) : action}>
                <span className="premium-link-icon">{icon}</span>
                <span><strong>{title}</strong><small>{description}</small></span>
                <span className="premium-link-arrow" aria-hidden="true">{url ? '↗' : '→'}</span>
              </button>
            ))}
          </div>
          <p className="premium-note">Ты в списке поддержавших лаунчер. Его можно открыть в настройках, в разделе «Авторы».</p>
        </section>
      </div>
    </>
  );
}

export default function Premium({ account, onNavigate }) {
  const premium = usePremium();
  const [retrying, setRetrying] = useState(false);
  const isSubscriber = premium.loaded && premium.ok && premium.active;

  useEffect(() => { refreshPremium(); }, []);

  async function retry() {
    setRetrying(true);
    await refreshPremium();
    setRetrying(false);
  }

  return (
    <div className={`premium-page${isSubscriber ? ' premium-page-subscriber' : premium.ok ? ' premium-page-offer' : ''}`}>
      {!premium.loaded || !premium.ok ? (
        <header className="premium-hero premium-hero-member">
          <div className="premium-hero-copy">
            <img src={starPng} className="premium-hero-star" alt="" />
            <h1>Eternal <span>Premium</span></h1>
            <p role="status">{!premium.loaded || retrying ? 'Проверяем подписку…' : premium.error || 'Не удалось проверить подписку'}</p>
          </div>
          {premium.loaded && <button type="button" className="premium-secondary" onClick={retry} disabled={retrying}>Повторить</button>}
        </header>
      ) : isSubscriber ? (
        <PremiumPanel premium={premium} account={account} onNavigate={onNavigate} />
      ) : (
        <PremiumOffer premium={premium} account={account} />
      )}
    </div>
  );
}
