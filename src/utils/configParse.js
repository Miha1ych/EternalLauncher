// Line-based reader for "key = value" style config files (.toml, .cfg, .conf,
// .properties, .ini). It doesn't try to understand every dialect; it finds
// simple `key = value` / `key: value` lines, remembers the comment lines just
// above each one as its description, and lets a single value be rewritten
// without touching anything else in the file (comments, spacing, order).

export const FORM_EXTENSIONS = ['toml', 'cfg', 'conf', 'config', 'properties', 'ini'];

const KEY_RE = /^(\s*)((?:[A-Za-z]:)?(?:"[^"]+"|'[^']+'|[A-Za-z0-9_.\-$]+))(\s*[=:]\s*)(.*)$/;

// Splits "value  # comment" into the value part and the trailing comment,
// keeping '#' inside quoted strings intact. `plain` (.properties): there are no inline comments and no quoted
// strings there — `a=b #c` is the value "b #c" — so only trailing blanks are split off.
function splitValue(rest, plain) {
  const trimmedStart = rest.replace(/^\s+/, '');
  const lead = rest.slice(0, rest.length - trimmedStart.length);
  const quote = trimmedStart[0];
  if (!plain && (quote === '"' || quote === "'")) {
    let i = 1;
    while (i < trimmedStart.length) {
      if (trimmedStart[i] === '\\') { i += 2; continue; }
      if (trimmedStart[i] === quote) break;
      i += 1;
    }
    const value = trimmedStart.slice(0, i + 1);
    return { lead, value, suffix: trimmedStart.slice(i + 1) };
  }
  const hash = plain ? -1 : trimmedStart.search(/\s+#/);
  if (hash >= 0) return { lead, value: trimmedStart.slice(0, hash), suffix: trimmedStart.slice(hash) };
  return { lead, value: trimmedStart.replace(/\s+$/, ''), suffix: trimmedStart.slice(trimmedStart.replace(/\s+$/, '').length) };
}

// A "string" is editable as plain text only when we can turn it back without guessing: a '...' literal has no escapes at all,
// a "..." one may only contain \\ and \" — anything else (\n, \uXXXX…) is shown raw, with its quotes, as 'text'.
function isSimpleString(value) {
  if (/^'.*'$/.test(value)) return true;
  if (!/^".*"$/.test(value)) return false;
  return !/\\[^\\"]/.test(value.slice(1, -1).replace(/\\\\/g, ''));
}

function classify(value, plain) {
  if (value === 'true' || value === 'false') return 'bool';
  if (/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(value)) return 'number';
  if (!plain && isSimpleString(value)) return 'string';
  return 'text';
}

// What the form field shows for a 'string' item (quotes off, \\ and \" turned into the real characters).
export function decodeString(value) {
  const inner = value.slice(1, -1);
  return value[0] === '"' ? inner.replace(/\\(["\\])/g, '$1') : inner;
}

// The reverse: the file text of a string typed into the form field.
export function encodeString(text, quote) {
  return `${quote}${quote === '"' ? text.replace(/["\\]/g, '\\$&') : text}${quote}`;
}

// -> [{ line, prefix, key, value, suffix, type, section, comment }]
// opts.ext: file extension; 'properties' has no inline comments / quoted strings.
export function parseConfig(text, opts = {}) {
  const plain = opts.ext === 'properties';
  const lines = text.split('\n');
  const items = [];
  let section = '';
  let comment = [];
  let inList = false; // Forge .cfg list: `S:key <`, then one value per line, then `>` — those lines are not settings
  lines.forEach((raw, i) => {
    const line = raw.replace(/\r$/, '');
    const t = line.trim();
    if (inList) {
      if (t === '>') inList = false;
      comment = [];
      return;
    }
    if (!t) { comment = []; return; }
    if (/^(#|\/\/|;)/.test(t)) { comment.push(t.replace(/^(#+|\/\/+|;+)\s?/, '')); return; }
    const sec = /^\[+\s*([^\]]+?)\s*\]+\s*$/.exec(t);
    if (sec) { section = sec[1]; comment = []; return; }
    // `S:key <` has no '=' - KEY_RE would otherwise read it as key "S" with the value "key <"
    if (/^\s*[A-Za-z]:(?:"[^"]+"|\S+)\s*<\s*$/.test(line)) { inList = true; comment = []; return; }
    const m = KEY_RE.exec(line);
    if (m && !t.startsWith('{') && !t.startsWith('}')) {
      const { lead, value, suffix } = splitValue(m[4], plain);
      items.push({
        line: i,
        prefix: `${m[1]}${m[2]}${m[3]}${lead}`,
        key: m[2].replace(/^[A-Za-z]:/, '').replace(/^["']|["']$/g, ''),
        value,
        suffix,
        type: classify(value, plain),
        section,
        comment: comment.join(' '),
      });
    }
    comment = [];
  });
  return items;
}

// Rewrites one item's value in the file text.
export function setConfigValue(text, item, newValue) {
  const lines = text.split('\n');
  const cr = lines[item.line].endsWith('\r') ? '\r' : '';
  lines[item.line] = `${item.prefix}${newValue}${item.suffix}${cr}`;
  return lines.join('\n');
}

export function extensionOf(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}
