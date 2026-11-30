// Вход на страницу «Наш сервер» с классической главной (pages/Home.jsx). На «Игровой» главной вход - ярлык в левой колонке.
import { PlayIcon } from './Icons.jsx';
import serverPng from '../assets/pixel/server.png';
import posterUrl from '../assets/servers/dtm-background.webp';
import './MyServerBanner.css';

export default function MyServerBanner({ onOpen }) {
  return (
    <button className="hp-card ms-banner" onClick={onOpen}>
      <img className="ms-banner-bg" src={posterUrl} alt="" />
      <span className="ms-banner-shade" />
      <span className="hp-shortcut-icon"><img src={serverPng} alt="" /></span>
      <span className="ms-banner-text">
        <span className="ms-banner-kicker">Наш сервер</span>
        <span className="ms-banner-title">DraconicTechnoMagic</span>
        <span className="ms-banner-sub">Техно-магическая сборка проекта HardMine</span>
      </span>
      <span className="btn btn-primary ms-banner-go"><PlayIcon width={15} height={15} /> Открыть</span>
    </button>
  );
}
