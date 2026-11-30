import { drawRecapLandscape, paintRecapCover } from './recapArtwork.js';

function text(c, content, x, y, size, width, color = '#fff4db') {
  c.fillStyle = color;
  c.font = `800 ${size}px Manrope, sans-serif`;
  const chars = Array.from(content);
  while (chars.length > 1 && c.measureText(chars.join('')).width > width) {
    chars.splice(chars.length - 2, 2, '…');
  }
  c.fillText(chars.join(''), x, y, width);
}

export function drawRecapPostcard(canvas, recap, nick, shot, duration) {
  const width = 1080;
  const height = 1350;
  const margin = 68;
  const innerWidth = width - 2 * margin;
  const heroHeight = 700;
  canvas.width = width;
  canvas.height = height;
  const c = canvas.getContext('2d');
  let image = shot;
  if (!image) {
    image = document.createElement('canvas');
    drawRecapLandscape(image);
  }
  c.save();
  c.beginPath();
  c.rect(0, 0, width, heroHeight);
  c.clip();
  c.imageSmoothingEnabled = Boolean(shot);
  paintRecapCover(c, image, width, heroHeight);
  const scrim = c.createLinearGradient(0, 0, 0, heroHeight);
  scrim.addColorStop(0, '#0b1e20a0');
  scrim.addColorStop(0.41, '#0b1e2000');
  scrim.addColorStop(1, '#0b1e20');
  c.fillStyle = scrim;
  c.fillRect(0, 0, width, heroHeight);
  c.restore();

  c.fillStyle = '#0b1e20';
  c.fillRect(0, heroHeight, width, height - heroHeight);
  text(c, 'МОЙ ГОД В MINECRAFT', margin, 108, 31, innerWidth, '#cbeab0');
  text(c, String(recap.year), margin - 5, 594, 148, innerWidth);
  text(c, nick || 'Игрок', margin, 653, 42, innerWidth);
  c.strokeStyle = '#42625a';
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(margin, 714);
  c.lineTo(width - margin, 714);
  c.stroke();

  const halfWidth = innerWidth / 2 - 30;
  text(c, 'ВРЕМЯ В ИГРЕ', margin, 793, 28, halfWidth, '#a0c1ae');
  text(c, duration(recap.total), margin, 902, 86, halfWidth);
  text(c, 'ЗАПУСКИ', width / 2 + 30, 793, 28, halfWidth, '#a0c1ae');
  text(c, recap.count.toLocaleString('ru-RU'), width / 2 + 30, 902, 86, halfWidth);

  c.fillStyle = '#183a35';
  c.beginPath();
  c.roundRect(margin, 969, innerWidth, 205, 24);
  c.fill();
  const favorite = recap.top[0];
  text(c, 'ЛЮБИМАЯ СБОРКА', margin + 34, 1025, 27, innerWidth - 68, '#cbeab0');
  text(c, favorite?.name || '—', margin + 34, 1094, 55, innerWidth - 68);
  if (favorite) {
    text(c, `${duration(favorite.ms)}  ·  ${Math.round(favorite.share * 100)}% времени`, margin + 34, 1143, 28, innerWidth - 68, '#a0c1ae');
  }
  text(c, 'ETERNAL LAUNCHER', margin, 1285, 31, innerWidth, '#a0c1ae');
}
