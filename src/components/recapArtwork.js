// The cover and the exported postcard use the same low-resolution landscape.
export function drawRecapLandscape(canvas) {
  canvas.width = 144;
  canvas.height = 88;
  const c = canvas.getContext('2d');
  const sky = c.createLinearGradient(0, 0, 0, 66);
  sky.addColorStop(0, '#15283a');
  sky.addColorStop(1, '#c78864');
  c.fillStyle = sky;
  c.fillRect(0, 0, 144, 88);

  c.fillStyle = '#fff1c6';
  c.fillRect(104, 14, 14, 14);
  for (const [x, y] of [[8, 14], [23, 25], [38, 9], [52, 18], [70, 6], [92, 21], [132, 10]]) {
    c.fillRect(x, y, 1, 1);
  }

  const layers = [
    { color: '#677977', base: 48, step: 4, phase: 3 },
    { color: '#345d55', base: 58, step: 4, phase: 12 },
    { color: '#203e40', base: 70, step: 3, phase: 30 },
  ];
  for (const { color, base, step, phase } of layers) {
    c.fillStyle = color;
    for (let x = 0; x < 144; x += step) {
      const y = Math.round((base + 8 * Math.sin((x + phase) / 13) + 5 * Math.sin(x / 7)) / step) * step;
      c.fillRect(x, y, step, 88 - y);
    }
  }
  c.fillStyle = '#142b2d';
  for (const [x, y, h] of [[8, 73, 21], [22, 78, 18], [34, 76, 26], [124, 73, 21], [137, 76, 28]]) {
    c.fillRect(x, y - h, 2, h + 12);
    for (let n = 0; n < 3; n += 1) {
      const width = 4 + n * 2;
      c.fillRect(x + 1 - width / 2, y - h + 3 + n * 4, width, 5);
    }
  }
}

export function paintRecapCover(c, image, width, height) {
  const w = image.naturalWidth || image.width;
  const h = image.naturalHeight || image.height;
  const scale = Math.max(width / w, height / h);
  const scaledWidth = w * scale;
  const scaledHeight = h * scale;
  c.drawImage(image, (width - scaledWidth) / 2, (height - scaledHeight) / 2, scaledWidth, scaledHeight);
}
