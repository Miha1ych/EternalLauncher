const ORIGIN = 'https://horizonmc.info';
const SECTIONS = ['mods', 'shaders', 'resource-packs'];
const MAX_PAGES = 20;
const MAX_PAGE_BYTES = 512 * 1024;
const CACHE_TTL = 10 * 60 * 1000;

let cache;
let pending;

async function fetchPage(signal, section, page = 1) {
  const route = `/en/${section}/`;
  try {
    const response = await fetch(`${ORIGIN}${route}${page === 1 ? '' : `?page=${page}`}`, {
      signal,
      redirect: 'error',
    });
    if (!response.ok || !response.body) return null;
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_PAGE_BYTES) return null;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch {
    return null;
  }
}

function addIcons(icons, html) {
  // The site keys its WebP icon filenames by the registry ID and adds a content hash.
  for (const [, file, id] of html.matchAll(/<img\b[^<>]*\ssrc="(\/media\/icons\/([a-z0-9_]{1,64})-[a-f0-9]{8}-128\.webp)"/g)) {
    icons.set(id, `${ORIGIN}${file}`);
  }
}

async function collectIcons() {
  const signal = AbortSignal.timeout(3000); // Optional icons must not hold up the catalog on a slow mirror.
  const icons = new Map();
  const pages = [];
  const first = await Promise.all(SECTIONS.map((section) => fetchPage(signal, section)));
  first.forEach((html, i) => {
    if (!html) return;
    addIcons(icons, html);
    const section = SECTIONS[i];
    const links = new RegExp(`href="/en/${section}/\\?page=(\\d+)"`, 'g');
    const last = Math.min(MAX_PAGES, Math.max(1, ...Array.from(html.matchAll(links), (m) => Number(m[1]))));
    for (let page = 2; page <= last; page += 1) pages.push({ section, page });
  });
  for (let start = 0; start < pages.length; start += 4) {
    if (signal.aborted) break;
    const batch = pages.slice(start, start + 4);
    const results = await Promise.all(batch.map(({ section, page }) => fetchPage(signal, section, page)));
    for (const html of results) if (html) addIcons(icons, html);
    if (results.every((html) => !html)) break;
  }
  return icons;
}

async function mirrorIcons(force = false) {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL) return cache.icons;
  if (!pending) {
    pending = collectIcons().then((icons) => {
      if (icons.size) cache = { at: Date.now(), icons };
      return icons.size ? icons : cache?.icons || icons;
    }).finally(() => { pending = null; });
  }
  return pending;
}

module.exports = { mirrorIcons };
