import { useEffect, useRef, useState } from 'react';
import musicUrl from '../assets/recap-evening.wav';

const MUSIC_KEY = 'eternal.recap.music';
// Keep the album background well below the level of normal game audio.
const MUSIC_VOLUME = 0.18;

function musicEnabled() {
  try { return localStorage.getItem(MUSIC_KEY) !== 'off'; } catch { return true; }
}

function play(audio) {
  if (!document.hidden) void audio.play().catch(() => {}); // Autoplay can require a click.
}

export default function RecapMusic() {
  const audioRef = useRef(null);
  const enabled = useRef(true);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const audio = audioRef.current;
    enabled.current = musicEnabled();
    audio.volume = MUSIC_VOLUME;
    const syncPlayback = () => {
      if (enabled.current && !document.hidden) play(audio);
      else audio.pause();
    };
    syncPlayback();
    document.addEventListener('visibilitychange', syncPlayback);
    return () => {
      document.removeEventListener('visibilitychange', syncPlayback);
      audio.pause();
    };
  }, []);

  function toggle() {
    const audio = audioRef.current;
    enabled.current = !playing;
    try { localStorage.setItem(MUSIC_KEY, playing ? 'off' : 'on'); } catch { /* unavailable storage */ }
    if (playing) audio.pause();
    else play(audio);
  }

  return (
    <>
      <audio ref={audioRef} src={musicUrl} loop preload="none"
        onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)} onError={() => setPlaying(false)} />
      <button type="button" className="yr-icon-button yr-music-button" aria-label="Музыка" aria-pressed={playing}
        title={playing ? 'Выключить музыку' : 'Включить музыку'} onClick={toggle}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 9h4l5-4v14l-5-4H3z" />
          {playing ? <path d="M16 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12" />
            : <path d="m16 10 5 5m0-5-5 5" />}
        </svg>
      </button>
    </>
  );
}
