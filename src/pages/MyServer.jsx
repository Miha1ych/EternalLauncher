// «Мой сервер»: страница сервера DraconicTechnoMagic проекта HardMine. Фон - зацикленный ролик (src/assets/servers/dtm-background.mp4,
// постер - .webp рядом; новый ролик кладётся поверх тех же файлов), поверх - звёзды и искры HeroScene в цвет акцента.
// «Играть» просит главный процесс скачать и запустить игру HardMine (electron/mc/hardmine.js); окно ничего, кроме «запусти», не передаёт.
import { useEffect, useRef, useState } from 'react';
import HeroScene from '../components/HeroScene.jsx';
import videoUrl from '../assets/servers/dtm-background.mp4';
import posterUrl from '../assets/servers/dtm-background.webp';
import './MyServer.css';

// How long «Открываем игру…» stays after the start: the game's own window takes a few seconds to appear.
const STARTED_NOTE_MS = 8_000;
// lastResult lives for the whole session of the main process: an error older than this when the page opens is not shown
// (a failure in the morning must not greet the player in the evening); one that arrives while the page is open stays.
const ERROR_FRESH_MS = 2 * 60_000;

function Online() {
  const [status, setStatus] = useState(null);
  useEffect(() => {
    let alive = true;
    window.api.hardmine.status().then((s) => { if (alive) setStatus(s); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!status?.configured) return null; // адрес сервера ещё не задан (TODO в hardmine.js)
  if (!status.reachable) return <div className="ms-online off">Сервер сейчас не отвечает</div>;
  return (
    <div className="ms-online">
      <span className="hp-live-dot" />
      {status.online ?? '?'}{status.max != null ? ` из ${status.max}` : ''} онлайн
    </div>
  );
}

export default function MyServer() {
  // The run itself lives in the main process (electron/mc/hardmine.js): this page only mirrors its state, so leaving the page and coming back
  // shows a download still going, the last error, or «Открываем игру…» right after a start.
  // { busy, stage: idle|download|starting, completed, total, lastResult: { ok, error, at } | null }
  const [op, setOp] = useState(null);
  const [callError, setCallError] = useState(null); // the call itself failed (not a result from the main process)
  const [started, setStarted] = useState(false); // «Открываем игру…» for a while after a successful start
  const alive = useRef(true);
  const [errorsSince, setErrorsSince] = useState(null); // results older than this were finished before the page opened
  useEffect(() => {
    alive.current = true;
    setErrorsSince(Date.now() - ERROR_FRESH_MS);
    const off = window.api.hardmine.onProgress((s) => { if (alive.current) setOp(s); });
    window.api.hardmine.state().then((s) => { if (alive.current) setOp((cur) => cur || s); }).catch(() => {});
    return () => { alive.current = false; off(); };
  }, []);

  const last = op?.lastResult;
  const startedAt = last?.ok && !op?.busy ? last.at : null;
  // Time is read here, not in render (render must stay pure); the note switches off by itself when its time is up.
  useEffect(() => {
    const left = startedAt ? STARTED_NOTE_MS - (Date.now() - startedAt) : 0;
    const t = setTimeout(() => setStarted(left > 0), 0);
    const off = left > 0 ? setTimeout(() => setStarted(false), left) : null;
    return () => { clearTimeout(t); clearTimeout(off); };
  }, [startedAt]);

  async function play() {
    if (op?.busy) return;
    setCallError(null);
    try {
      await window.api.hardmine.play();
      const s = await window.api.hardmine.state();
      if (alive.current) setOp(s);
    } catch {
      if (alive.current) setCallError('Не удалось запустить игру HardMine. Попробуйте ещё раз');
    }
  }

  const busy = !!op?.busy;
  const shown = busy ? (op.stage === 'starting' ? 'starting' : 'loading') : 'idle';
  const pct = busy && op.total > 0 ? Math.min(100, Math.round((op.completed / op.total) * 100)) : null;
  const lastFresh = !!last && errorsSince != null && last.at >= errorsSince;
  const error = callError || (lastFresh && !last.ok ? last.error : null);
  const still = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  return (
    <div className="ms-root">
      <section className="hp-card ms-hero">
        {/* «Уменьшить движение» в системе: стоит постер, ролик не крутится */}
        <video className="ms-video" src={videoUrl} poster={posterUrl} autoPlay={!still} muted loop playsInline aria-hidden="true" />
        <div className="ms-shade" />
        <HeroScene overlay />
        <div className="ms-content">
          <div className="ms-kicker">Miha1ych x HardMine</div>
          <h1 className="ms-title">DraconicTechnoMagic</h1>
          <p className="ms-desc">
            Новый взгляд на техномагические сборки. Интеграции между ветками развития, автоматизации и QOL
            улучшения, персональный сумеречный лес с финальным боссом и многое другое.
          </p>
          <Online />
          <div className="ms-play">
            <button className="btn btn-primary hp-play-btn ms-play-btn" onClick={play} disabled={busy}>
              {shown === 'loading' ? 'Загрузка…' : shown === 'starting' ? 'Запуск…' : 'Играть'}
            </button>
            {shown === 'loading' && (
              <div className="hp-play-progress ms-progress">
                <div className={`progress-bar-track ${pct == null ? 'indeterminate' : ''}`}>
                  <div className="progress-bar-fill" style={pct == null ? undefined : { width: `${pct}%` }} />
                </div>
                <span>{pct == null ? 'Загрузка…' : `Загрузка… ${pct}%`}</span>
              </div>
            )}
            {started && <div className="ms-note">Открываем игру, это займёт несколько секунд…</div>}
            {!busy && error && <div className="ms-error" role="alert">{error}</div>}
          </div>
        </div>
      </section>
    </div>
  );
}
