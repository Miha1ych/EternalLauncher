// Буфер живого журнала игры. Строки приходят из главного процесса по одной (на каждую — IPC-событие), поэтому окно
// копит их тут, а в состояние React сбрасывает пачкой (см. Instance.jsx). Буфер - обычный объект в ref, не состояние.
//
// base - сколько строк текста (по '\n') уже выпало из начала буфера. Номер строки на экране = base + индекс в тексте,
// поэтому ключ строки в списке не меняется, когда буфер переполнился и сдвинулся (с ключом-индексом после заполнения
// перерисовывалась бы каждая из тысяч строк на каждое новое сообщение).

export const MAX_ENTRIES = 2000;

export function createLogBuffer() {
  return { entries: [], base: 0 };
}

function countNewlines(list) {
  let n = 0;
  for (const s of list) for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) n += 1;
  return n;
}

function trim(buf, max) {
  const extra = buf.entries.length - max;
  if (extra <= 0) return;
  buf.base += countNewlines(buf.entries.slice(0, extra));
  buf.entries = buf.entries.slice(extra);
}

export function pushLog(buf, lines, max = MAX_ENTRIES) {
  buf.entries.push(...lines);
  trim(buf, max);
}

// Начальный журнал (getLiveLog) приходит асинхронно, а живые строки уже могли прийти и лечь в буфер. Склеиваем:
// прочитанное + то, чего в нем еще нет. Живые строки, уже вошедшие в снимок, находим по совпадению конца снимка с началом буфера.
export function mergeInitialLog(buf, initial, max = MAX_ENTRIES) {
  const live = buf.entries;
  let overlap = 0;
  for (let k = Math.min(initial.length, live.length); k > 0; k--) {
    let same = true;
    for (let i = 0; i < k; i++) {
      if (initial[initial.length - k + i] !== live[i]) { same = false; break; }
    }
    if (same) { overlap = k; break; }
  }
  buf.entries = initial.concat(live.slice(overlap));
  buf.base = 0;
  trim(buf, max);
}

export function resetLog(buf) {
  buf.entries = [];
  buf.base = 0;
}

export function logSnapshot(buf) {
  return { text: buf.entries.join(''), base: buf.base };
}
