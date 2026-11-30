const MAX_RECORD_CHARS = 256 * 1024;
const EVENT_START = /^[ \t]*<log4j:Event(?=[\s>])/;
const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(text) {
  return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|&(amp|lt|gt|quot|apos|#\d{1,7}|#x[\da-fA-F]{1,6});/g,
    (match, cdata, entity) => {
      if (cdata !== undefined) return cdata;
      if (entity[0] !== '#') return XML_ENTITIES[entity];
      const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    });
}

function formatEvent(event) {
  const header = event.match(/<log4j:Event\b([^>]*)>/)?.[1] ?? '';
  const message = event.match(/<log4j:Message>((?:<!\[CDATA\[[\s\S]*?\]\]>|[^<])*)<\/log4j:Message>/)?.[1];
  if (message === undefined) return event;

  const attributes = Object.fromEntries([...header.matchAll(/\b(thread|level|timestamp)="([^"]*)"/g)]
    .map(([, name, value]) => [name, decodeXml(value)]));
  const date = new Date(Number(attributes.timestamp));
  const time = Number.isNaN(date.getTime()) ? '' : `[${date.toTimeString().slice(0, 8)}] `;
  const source = [attributes.thread, attributes.level].filter(Boolean).join('/');
  const throwable = event.match(/<log4j:Throwable>((?:<!\[CDATA\[[\s\S]*?\]\]>|[^<])*)<\/log4j:Throwable>/)?.[1];
  return `${time}${source ? `[${source}]: ` : ''}${decodeXml(message)}${throwable ? `\n${decodeXml(throwable)}` : ''}\n`;
}

// Mojang sends multiline XML events mixed with plain Java output. File reads can split either format anywhere.
function createGameLogFormatter() {
  let remainder = '';
  let event = '';
  let inCdata = false;
  let continuedPlainLine = false;

  function readLine(line) {
    let output = '';
    if (continuedPlainLine) return line;
    if (!inCdata && EVENT_START.test(line)) {
      output = event;
      event = '';
    } else if (!event) return line;

    event += line;
    if (event.length <= MAX_RECORD_CHARS) {
      for (const [token] of line.matchAll(/<!\[CDATA\[|\]\]>|<\/log4j:Event>[ \t]*(?=\r?\n?$)/g)) {
        if (inCdata) {
          if (token === ']]>') inCdata = false;
        } else if (token === '<![CDATA[') inCdata = true;
        else if (token.startsWith('</')) {
          output += formatEvent(event);
          event = '';
          break;
        }
      }
      return output;
    }
    output += event;
    event = '';
    inCdata = false;
    return output;
  }

  return {
    write(chunk) {
      remainder += chunk;
      const lines = remainder.split('\n');
      remainder = lines.pop();
      let output = '';
      for (const line of lines) {
        output += readLine(`${line}\n`);
        continuedPlainLine = false;
      }
      if (remainder.length > MAX_RECORD_CHARS) {
        output += event + remainder;
        event = remainder = '';
        inCdata = false;
        continuedPlainLine = true;
      }
      return output;
    },
    end() {
      const output = remainder ? readLine(remainder) : '';
      const unfinished = event;
      event = remainder = '';
      inCdata = continuedPlainLine = false;
      return output + unfinished;
    },
  };
}

module.exports = { createGameLogFormatter };
