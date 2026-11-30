const fs = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { crc32 } = require('node:zlib');
const yauzl = require('yauzl');
const { MAX_ENTRY_BYTES } = require('./zipExtract');

// Only the manifest is buffered. Even a manifest with thousands of mods is far below this limit.
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_ZIP_INDEX_BYTES = 64 * 1024 * 1024;

function checkSize(entry, limit) {
  if (entry.uncompressedSize > limit) {
    throw new Error(`Файл в архиве слишком большой: ${entry.fileName}`);
  }
}

async function* checkedChunks(chunks, entry, control) {
  let checksum = 0;
  for await (const chunk of chunks) {
    await control?.gate();
    checksum = crc32(chunk, checksum);
    yield chunk;
  }
  if (checksum !== entry.crc32) throw new Error(`Архив повреждён: ${entry.fileName}`);
}

async function openLocalPackZip(filePath, control) {
  const zip = await yauzl.openPromise(filePath, { autoClose: false, decodeStrings: false });
  const entries = [];
  const byName = new Map();
  let indexBytes = 0;
  const options = { signal: control?.signal };

  // Yauzl emits close errors on the archive, including after iteration has removed its listeners.
  // A read error is still surfaced by eachEntry() or its entry stream.
  function close() {
    zip.on('error', () => {});
    zip.close();
  }

  try {
    for await (const entry of zip.eachEntry()) {
      await control?.gate();
      // Account for retained entry objects as well as their variable-length ZIP metadata.
      indexBytes += 512 + entry.fileNameLength + entry.extraFieldLength + entry.fileCommentLength;
      if (indexBytes > MAX_ZIP_INDEX_BYTES) throw new Error('В архиве слишком много данных о файлах');
      const name = yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, entry.fileNameRaw, entry.extraFields, false);
      if (yauzl.validateFileName(name)) continue;
      const item = {
        entryName: name,
        isDirectory: name.endsWith('/'),
        entry,
        async writeTo(dest) {
          checkSize(entry, MAX_ENTRY_BYTES);
          const source = await zip.openReadStreamPromise(entry);
          await pipeline(source, (chunks) => checkedChunks(chunks, entry, control), fs.createWriteStream(dest), options);
        },
      };
      entry.fileName = name;
      entries.push(item);
      byName.set(name, item);
    }
  } catch (err) {
    close();
    throw err;
  }

  return {
    getEntry: (name) => byName.get(name),
    getEntries: () => entries,
    close,
    async readAsText({ entry }) {
      checkSize(entry, MAX_MANIFEST_BYTES);
      const source = await zip.openReadStreamPromise(entry);
      return pipeline(source, async (chunks) => {
        const buffers = [];
        for await (const chunk of checkedChunks(chunks, entry, control)) buffers.push(chunk);
        return Buffer.concat(buffers).toString('utf8');
      }, options);
    },
  };
}

module.exports = { openLocalPackZip };
