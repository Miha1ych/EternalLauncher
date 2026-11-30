// «Итоги года»: листаемые карточки (как истории) про то, как человек играл в этом году. Открываются сами 28 декабря, а всю неделю 25–31 декабря
// и с главного экрана, и из «Статистики».
// Считает src/utils/recap.js из истории сессий; в конце картинка-карточка, которую можно сохранить и выложить.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computeRecap, dayKey, plural } from '../utils/recap.js';
import { BoxIcon } from './Icons.jsx';
import { NickText } from './PremiumButton.jsx';
import { bytesToDataUrl } from '../utils/thumbs.js';
import { drawRecapLandscape } from './recapArtwork.js';
import { drawRecapPostcard } from './recapPostcard.js';
import RecapMusic from './RecapMusic.jsx';
import './YearRecap.css';

const SLIDE_MS = 7000;
const reduceMotion = () => document.documentElement.dataset.reduceMotion === 'true'
  || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const hoursOf = (ms) => ms / 3600000;
const monthLabel = new Intl.DateTimeFormat('ru-RU', { month: 'short' });
const dateLabel = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });
// Время игры в часах, без «дней» (в итогах «9 дней» про игру читается странно): 45 мин, 3 ч 20 мин, 216 ч
function dur(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${Math.max(1, min)} мин`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h >= 10 || !m ? `${h} ч` : `${h} ч ${m} мин`;
}

// Число, которое «набегает» до значения
function Count({ value, decimals = 0, suffix = '' }) {
  const [shown, setShown] = useState(reduceMotion() ? value : 0);
  useEffect(() => {
    if (reduceMotion()) { setShown(value); return undefined; }
    const start = performance.now();
    let raf;
    const tick = (now) => {
      const t = Math.min(1, (now - start) / 1100);
      setShown(value * (1 - (1 - t) ** 3));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{shown.toFixed(decimals).replace('.', ',')}{suffix}</>;
}

function Bars({ values, highlight, labels, height = 96 }) {
  const max = Math.max(1, ...values);
  return (
    <div className="yr-bars" style={{ height }}>
      {values.map((v, i) => (
        <div className="yr-bar-col" key={i} title={labels ? `${labels[i]}: ${v ? dur(v) : '0 мин'}` : undefined}>
          <div className={`yr-bar ${i === highlight ? 'hot' : ''}`} style={{ height: `${Math.max(v > 0 ? 4 : 0, (v / max) * 100)}%` }} />
        </div>
      ))}
    </div>
  );
}

function PlayCalendar({ year, days, bestDay, now }) {
  const max = Math.max(1, bestDay?.ms || 0);
  return (
    <div className="yr-calendar" aria-label="Календарь игрового времени">
      {Array.from({ length: 12 }, (_, month) => {
        const first = new Date(year, month, 1);
        const offset = (first.getDay() + 6) % 7;
        const length = new Date(year, month + 1, 0).getDate();
        return (
          <div className="yr-month" key={month}>
            <b>{monthLabel.format(first).replace(/\.$/, '')}</b>
            <div className="yr-month-days">
              {Array.from({ length: offset }, (_, i) => <span key={`offset-${i}`} />)}
              {Array.from({ length }, (_, i) => {
                const date = new Date(year, month, i + 1);
                const ms = days.get(dayKey(date)) || 0;
                const level = ms ? Math.min(4, Math.ceil(4 * Math.sqrt(ms / max))) : 0;
                return <span key={i} data-level={level} className={date > now ? 'future' : undefined}
                  title={`${dateLabel.format(date)} · ${ms ? dur(ms) : '0 мин'}`} />;
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function loadImg(src) {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = src;
  });
}


export default function YearRecap({ sessions, instances, account, now, onClose }) {
  const r = useMemo(() => computeRecap(sessions, instances, now), [sessions, instances, now]);
  const [i, setI] = useState(0);
  const [saveMsg, setSaveMsg] = useState('');
  const [paused, setPaused] = useState(false);
  const [saving, setSaving] = useState(false);
  const cardRef = useRef(null);
  const dialogRef = useRef(null);
  const nick = account?.name || '';
  // Случайные кадры из скриншотов этого года (только с этого компьютера, никуда не отправляются): для отдельной карточки и для картинки
  const [shots, setShots] = useState([]);
  const [cardShot, setCardShot] = useState(0); // какой кадр на картинке; -1 — без кадра
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await window.api.screenshots.list();
        if (!alive || !list?.ok) return;
        const from = new Date(r.year, 0, 1).getTime();
        const to = new Date(r.year + 1, 0, 1).getTime();
        const inYear = list.items.filter((s) => s.mtime >= from && s.mtime < to);
        for (let k = inYear.length - 1; k > 0; k -= 1) { const j = Math.floor(Math.random() * (k + 1)); [inYear[k], inYear[j]] = [inYear[j], inYear[k]]; }
        const loaded = await Promise.all(inYear.slice(0, 6).map(async (s) => {
          const t = await window.api.screenshots.thumbnail(s.instanceId, s.filename).catch(() => null);
          if (!t?.ok || !t.bytes) return null;
          const url = await bytesToDataUrl(t.bytes);
          if (!url) return null;
          const img = await loadImg(url);
          return img ? { key: `${s.instanceId}:${s.filename}`, url, img, name: s.instanceName, instanceId: s.instanceId, filename: s.filename } : null;
        }));
        if (alive) setShots(loaded.filter(Boolean));
      } catch { /* без кадров итоги тоже хороши */ }
    })();
    return () => { alive = false; };
  }, [r.year]);

  const selectedShot = shots[cardShot];
  const coverShot = shots[0];
  const slides = (() => {
    if (r.empty) {
      return [{ key: 'empty', body: () => (
        <>
          <div className="yr-kicker">Итоги {r.year}</div>
          <div className="yr-title">В этом году вы почти не играли</div>
          <div className="yr-sub">Зато впереди целый год: сборки ждут.</div>
        </>
      ) }];
    }
    const hrs = hoursOf(r.total);
    const list = [
      { key: 'intro', body: () => (
        <div className="yr-cover">
          {coverShot ? <img className="yr-cover-art" src={coverShot.url} alt="" />
            : <canvas className="yr-cover-art yr-pixel-art" ref={(canvas) => { if (canvas) drawRecapLandscape(canvas); }} aria-hidden="true" />}
          <div className="yr-cover-copy">
            <div className="yr-kicker">Мой год в Minecraft</div>
            <div className="yr-mega">{r.year}</div>
            <div className="yr-title"><NickText name={nick || 'Игрок'} /></div>
          </div>
        </div>
      ) },
      { key: 'total', body: () => (
        <>
          <div className="yr-kicker">Всего в игре</div>
          <div className="yr-big"><Count value={hrs} decimals={hrs < 10 ? 1 : 0} /><span> ч</span></div>
          {hrs >= 24 && <div className="yr-sub">Это {(hrs / 24).toFixed(1).replace('.', ',')} суток в Minecraft.</div>}
        </>
      ) },
      { key: 'sessions', body: () => (
        <>
          <div className="yr-kicker">Запусков игры</div>
          <div className="yr-big"><Count value={r.count} /></div>
          <div className="yr-sub">
            Средний запуск: {dur(r.average)}. Вы играли в {r.activeDays} {plural(r.activeDays, 'день', 'дня', 'дней')} года
            {r.bestStreak > 1 ? `, самая длинная серия: ${r.bestStreak} ${plural(r.bestStreak, 'день', 'дня', 'дней')} подряд.` : '.'}
          </div>
        </>
      ) },
    ];
    if (r.longest) {
      list.push({ key: 'longest', body: () => (
        <>
          <div className="yr-kicker">Самая долгая сессия</div>
          <div className="yr-big">{dur(r.longest.durationMs)}</div>
          <div className="yr-sub">
            {new Date(r.longest.start).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}, сборка «{r.longestName}». Надеемся, вы хоть поели.
          </div>
        </>
      ) });
    }
    if (r.top.length) {
      list.push({ key: 'top', body: () => (
        <>
          <div className="yr-kicker">Любимые сборки</div>
          <div className="yr-top">
            {r.top.map((t, n) => (
              <div className={`yr-top-row${n === 0 ? ' yr-top-favorite' : ''}`} key={t.id}>
                <span className="yr-top-n">{n + 1}</span>
                <span className="yr-top-icon">{t.icon ? <img src={t.icon} alt="" /> : <BoxIcon width={24} height={24} />}</span>
                <span className="yr-top-body">
                  <span className="yr-top-name">{t.name}</span>
                  <span className="yr-top-meta">{dur(t.ms)} · {Math.round(t.share * 100)}%{t.mcVersion ? ` · ${t.mcVersion}` : ''}</span>
                  <span className="yr-top-track"><span style={{ width: `${Math.max(3, t.share * 100)}%` }} /></span>
                </span>
              </div>
            ))}
          </div>
        </>
      ) });
    }
    list.push({ key: 'when', body: () => (
      <>
        <div className="yr-kicker">{r.type}</div>
        <div className="yr-title">Когда вы играли</div>
        <PlayCalendar year={r.year} days={r.days} bestDay={r.bestDay} now={now} />
        <div className="yr-calendar-meta">
          <span>Пик в {String(r.peakHour).padStart(2, '0')}:00 · {r.favWeekdayName}</span>
          <span className="yr-legend" aria-label="От меньшего игрового времени к большему">
            Меньше {[0, 1, 2, 3, 4].map((level) => <span key={level} data-level={level} />)} Больше
          </span>
        </div>
      </>
    ) });
    list.push({ key: 'months', body: () => (
      <>
        <div className="yr-kicker">Самый игровой месяц</div>
        <div className="yr-title" style={{ textTransform: 'capitalize' }}>{r.busiestMonthName}</div>
        <Bars values={r.months} highlight={r.busiestMonth} labels={['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']} />
        <div className="yr-axis yr-axis-12"><span>янв</span><span>мар</span><span>июн</span><span>сен</span><span>дек</span></div>
        {r.bestDay && <div className="yr-sub">Рекордный день: {dur(r.bestDay.ms)} в игре за один день.</div>}
      </>
    ) });
    if (r.version || r.loader) {
      list.push({ key: 'ver', body: () => (
        <>
          <div className="yr-kicker">Ваша версия</div>
          <div className="yr-big">{r.version ? r.version.name : '—'}</div>
          <div className="yr-sub">
            {r.version ? `${Math.round(r.version.share * 100)}% времени.` : ''}{' '}
            {r.loader && r.loader.name !== 'vanilla' ? `Чаще всего с загрузчиком ${r.loader.name[0].toUpperCase()}${r.loader.name.slice(1)}.` : r.loader ? 'Чаще всего чистый Vanilla.' : ''}
          </div>
        </>
      ) });
    }
    if (shots.length) {
      list.push({ key: 'shots', body: () => (
        <>
          <div className="yr-title">Кадры года</div>
          <div className={`yr-shots${shots.length === 1 ? ' yr-shot-single' : ''}`}>
            <figure className="yr-shot-main">
              <img src={(selectedShot || coverShot).url} alt={`Скриншот из сборки «${(selectedShot || coverShot).name}»`} />
              <figcaption>{(selectedShot || coverShot).name}</figcaption>
            </figure>
            {shots.length > 1 && <div className="yr-shot-options">
              {shots.map((s, n) => (
                <button type="button" className="yr-shot-option" key={s.key} aria-pressed={n === cardShot}
                  aria-label={`Выбрать кадр ${n + 1} из сборки «${s.name}» для открытки`}
                  onClick={() => { setCardShot(n); setPaused(true); }}>
                  <img src={s.url} alt="" />
                </button>
              ))}
            </div>}
          </div>
          <div className="yr-sub">Выбранный кадр появится на открытке.</div>
        </>
      ) });
    }
    list.push({ key: 'card', final: true, body: () => (
      <div className="yr-postcard-layout">
        <canvas ref={cardRef} className="yr-card" role="img" aria-label={`Открытка «Мой год в Minecraft», ${r.year}`} />
        <div className="yr-postcard-copy">
          <div className="yr-title">Ваша открытка</div>
          <button type="button" className="yr-button yr-button-primary" disabled={saving} onClick={saveCard}>Сохранить PNG</button>
          {shots.length > 0 && (
            <button type="button" className="yr-button" disabled={saving} onClick={() => setCardShot((n) => (n + 1 >= shots.length ? -1 : n + 1))}>
              {cardShot < 0 ? 'Добавить кадр' : shots.length === 1 ? 'Убрать кадр' : 'Другой кадр'}
            </button>
          )}
          <div className="yr-save-status" role="status">{saveMsg}</div>
        </div>
      </div>
    ) });
    return list;
  })();

  const last = slides.length - 1;
  const cur = slides[Math.min(i, last)];
  const next = useCallback(() => setI((n) => Math.min(last, n + 1)), [last]);
  const prev = useCallback(() => setI((n) => Math.max(0, n - 1)), []);

  // Full-size previews are loaded one at a time. The thumbnail keeps the card usable while loading.
  useEffect(() => {
    if (!cur.final || !selectedShot) return undefined;
    let alive = true;
    window.api.screenshots.full(selectedShot.instanceId, selectedShot.filename).then(async (result) => {
      if (!alive || !result?.ok) return;
      const img = await loadImg(result.dataUrl);
      if (alive && img) setPreview({ key: selectedShot.key, img });
    }).catch(() => {});
    return () => { alive = false; };
  }, [cur.final, selectedShot]);

  const cardImage = selectedShot && preview?.key === selectedShot.key ? preview.img : selectedShot?.img;
  useEffect(() => {
    if (!cur.final || !cardRef.current) return;
    const canvas = cardRef.current;
    let alive = true;
    drawRecapPostcard(canvas, r, nick, cardImage, dur);
    document.fonts?.ready.then(() => {
      if (alive) drawRecapPostcard(canvas, r, nick, cardImage, dur);
    });
    return () => { alive = false; };
  }, [cur.final, r, nick, cardImage]);

  async function saveCard() {
    const canvas = cardRef.current;
    if (!canvas || saving) return;
    setSaving(true);
    setSaveMsg('');
    try {
      drawRecapPostcard(canvas, r, nick, cardImage, dur);
      const res = await window.api.recap.saveCard(canvas.toDataURL('image/png'), `eternal-itogi-${r.year}.png`);
      setSaveMsg(res?.ok ? 'Открытка сохранена.' : (res?.canceled ? '' : res?.error || 'Не удалось сохранить открытку.'));
    } catch {
      setSaveMsg('Не удалось сохранить открытку.');
    } finally {
      setSaving(false);
    }
  }

  const motionReduced = reduceMotion();
  const autoplay = !cur.final && !r.empty && !motionReduced;

  useEffect(() => {
    const priorFocus = document.activeElement;
    dialogRef.current?.focus();
    return () => priorFocus?.focus();
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog.contains(document.activeElement)) dialog.focus();
  }, [cur.key]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight' || (e.key === ' ' && !e.target.closest('button'))) { e.preventDefault(); next(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
      else if (e.key === 'Tab') {
        const buttons = [...dialog.querySelectorAll('button:not(:disabled)')];
        const index = buttons.indexOf(document.activeElement);
        if (index === -1 || (e.shiftKey ? index === 0 : index === buttons.length - 1)) {
          e.preventDefault();
          (e.shiftKey ? buttons.at(-1) : buttons[0])?.focus();
        }
      }
    };
    dialog.addEventListener('keydown', onKey);
    return () => dialog.removeEventListener('keydown', onKey);
  }, [next, prev, onClose]);

  return (
    <div className="yr-overlay" ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`Итоги года ${r.year}`}>
      <div className={`yr-stage${paused ? ' yr-paused' : ''}`} data-slide={cur.key}>
        <div className="yr-header">
          <div className="yr-wordmark">Eternal Launcher</div>
          <div className="yr-progress" aria-hidden="true">
            {slides.map((s, n) => (
              <span key={s.key} className={`yr-seg ${n < i ? 'done' : ''} ${n === i ? 'on' : ''}`}>
                <span className={n === i && autoplay ? 'fill' : ''} style={n === i && autoplay ? { animationDuration: `${SLIDE_MS}ms` } : undefined} onAnimationEnd={n === i && autoplay ? next : undefined} />
              </span>
            ))}
          </div>
          {!r.empty && !motionReduced && (
            <button type="button" className="yr-icon-button" disabled={cur.final}
              onClick={() => setPaused(!paused)} aria-label={paused ? 'Продолжить показ' : 'Приостановить показ'}
              title={paused ? 'Продолжить показ' : 'Приостановить показ'}>{paused ? '▶' : 'Ⅱ'}</button>
          )}
          {!r.empty && <RecapMusic />}
          <button type="button" className="yr-icon-button" onClick={onClose} aria-label="Закрыть" title="Закрыть (Esc)">×</button>
        </div>
        <div className="yr-slide" key={cur.key} tabIndex={-1}>{cur.body()}</div>
        {!r.empty && <div className="yr-footer">
          <button type="button" className="yr-button" onClick={prev} disabled={i === 0}>← Назад</button>
          <span className="yr-position">{i + 1} / {slides.length}</span>
          <button type="button" className="yr-button yr-button-primary" onClick={cur.final ? onClose : next}>
            {cur.final ? 'Готово' : i === 0 ? 'Смотреть итоги →' : 'Дальше →'}
          </button>
        </div>}
      </div>
    </div>
  );
}
