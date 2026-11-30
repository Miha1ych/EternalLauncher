import { useEffect, useRef, useState } from 'react';
import { IdleAnimation, SkinViewer } from 'skinview3d';
import { loadImage } from 'skinview-utils';
import { useAccountSkinUrl } from './AccountFace.jsx';
import HeartParticles from './HeartParticles.jsx';
import PremiumSwatches from './PremiumSwatches.jsx';
import SkinFace from './SkinFace.jsx';
import { disposeViewer } from '../utils/disposeViewer.js';
import { nickStyle } from '../utils/usePremium.js';
import defaultSkin from '../../electron/assets/default-skins/steve.png';
import heart from '../assets/hearts/heart_2.png';

const DEMO_COLORS = [
  { id: 'aurora', name: 'Аврора', stops: ['#5EFCE8', '#B06CFF', '#FF7AC8'] },
  { id: 'preview-gold', name: 'Золото', stops: ['#FFF19A', '#FFAA52'] },
  { id: 'preview-rose', name: 'Рассвет', stops: ['#FFB7AA', '#F270AC'] },
  { id: 'preview-ice', name: 'Лёд', stops: ['#A5F5FF', '#7C9AFF'] },
  { id: 'preview-mint', name: 'Мята', stops: ['#C4F79A', '#4BE2B4'] },
];

function PlayerModel({ skinUrl }) {
  const canvas = useRef(null);
  const viewer = useRef(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!canvas.current) return undefined;
    try {
      viewer.current = new SkinViewer({ canvas: canvas.current, width: 216, height: 240, fov: 40, zoom: 1.04 });
      viewer.current.controls.enabled = false;
      viewer.current.playerObject.rotation.y = -0.4;
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        viewer.current.animation = new IdleAnimation();
      }
    } catch {
      setUnavailable(true);
    }
    return () => {
      disposeViewer(viewer.current);
      viewer.current = null;
    };
  }, [unavailable]);

  useEffect(() => {
    const model = viewer.current;
    if (!model) return undefined;
    let current = true;
    loadImage(skinUrl)
      .catch(() => loadImage(defaultSkin))
      .then((image) => { if (current) model.loadSkin(image); })
      .catch(() => { if (current) setUnavailable(true); });
    return () => { current = false; };
  }, [skinUrl]);

  return unavailable
    ? <div className="premium-player-fallback"><SkinFace src={skinUrl} size={80} /></div>
    : <canvas ref={canvas} className="premium-player-model" />;
}

export default function PremiumGamePreview({ account, nickname, colors }) {
  const skinUrl = useAccountSkinUrl(account) || defaultSkin;
  const [previewId, setPreviewId] = useState(null);
  const palette = colors.length > 1 ? colors : [...colors, ...DEMO_COLORS.filter((demo) => demo.id !== colors[0]?.id)];
  const selected = palette.find((color) => color.id === previewId)
    || palette.find((color) => color.id === 'aurora') || palette[0];
  const nicknameStyle = nickStyle(palette, selected.id);

  return (
    <section className="premium-section" aria-labelledby="premium-game-title">
      <h2 id="premium-game-title">Как это выглядит в игре</h2>
      <div className="premium-game-grid">
        <article className="premium-card premium-demo">
          <h3>Частицы «Сердечки»</h3>
          <div className="premium-world">
            <div className="premium-nametag">
              <span className="premium-demo-nick" style={nicknameStyle}>{nickname}</span>
            </div>
            <div className="premium-player" aria-hidden="true">
              <PlayerModel skinUrl={skinUrl} />
              <img className="premium-heart-left" src={heart} alt="" />
              <img className="premium-heart-right" src={heart} alt="" />
              <HeartParticles className="premium-particles" sizeScale={0.4} />
            </div>
          </div>
          <p>Сердечки появляются вокруг твоего персонажа.</p>
        </article>
        <article className="premium-card premium-demo">
          <h3>Цвет ника</h3>
          <div className="premium-tab-stage">
            <div className="premium-tab-demo">
              <div className="premium-tab">
                <div className="premium-tab-title"><span>Список игроков</span><kbd>Tab</kbd></div>
                <div className="premium-tab-row">
                  <SkinFace src={skinUrl} size={22} />
                  <span className="premium-demo-nick" style={nicknameStyle}>{nickname}</span>
                  <span className="premium-tab-signal" aria-hidden="true"><i /><i /><i /><i /></span>
                </div>
              </div>
              <div className="premium-preview-picker">
                <div className="premium-preview-label"><strong>Примерить цвет</strong><span>{selected.name}</span></div>
                <PremiumSwatches colors={palette} selectedId={selected.id} onSelect={setPreviewId} />
              </div>
            </div>
          </div>
          <p>Градиент виден над головой и в списке игроков по Tab. Такой же цвет будет на сайте и в лаунчере.</p>
        </article>
      </div>
      <p className="premium-note">В игре сердечки и цвет ника видят игроки Eternal на Minecraft 26.1+ и NeoForge 1.20.5+.</p>
    </section>
  );
}
