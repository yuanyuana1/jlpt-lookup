const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { json } = require('node:stream/consumers');
const { pipeline } = require('node:stream/promises');
const { parse } = require('csv-parse');
const yauzl = require('yauzl');
const { katakanaToHiragana } = require('./tokenizer');

const MB = 1024 * 1024;

function text(value) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > 65536 || value.includes('\0')) throw new Error('Invalid dictionary field');
  return value.trim();
}

function structuredText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(structuredText).join('');
  if (value?.tag === 'br') return '\n';
  if (!value?.content) return '';
  return structuredText(value.content) + (['div', 'li', 'p'].includes(value.tag) ? '\n' : '');
}

async function importZip(file, add) {
  const zip = await yauzl.openPromise(file);
  let total = 0;
  let index = false;
  try {
    for await (const entry of zip.eachEntry()) {
      if (!/^(index|term_bank_\d+)\.json$/.test(entry.fileName)) continue;
      total += entry.uncompressedSize;
      if (entry.uncompressedSize > 100 * MB || total > 512 * MB) throw new Error('Yomitan ZIP too large');
      const stream = await zip.openReadStreamPromise(entry);
      const data = await json(stream);
      if (entry.fileName === 'index.json') {
        if (![2, 3].includes(data.format ?? data.version)) throw new Error('Unsupported Yomitan format');
        index = true;
        continue;
      }
      for (const [word, reading, tags, , , glosses] of data) {
        const meaning = glosses.map(structuredText).map(s => s.trim()).filter(Boolean).join('\n');
        if (meaning) add({ word, reading, meaning, pos: tags });
      }
    }
    if (!index) throw new Error('Missing Yomitan index.json');
  } finally {
    zip.close();
  }
}

async function install(database, file) {
  const kind = path.extname(file).slice(1).toLowerCase();
  const name = path.basename(file);
  const db = new DatabaseSync(database);
  try {
    db.exec('BEGIN IMMEDIATE');
    const { id } = db.prepare(`INSERT INTO sources(name,kind,priority)
      VALUES(?,?,(SELECT coalesce(max(priority),0)+1 FROM sources))
      ON CONFLICT(kind,name) DO UPDATE SET enabled=1 RETURNING id`).get(name, kind);
    db.prepare('DELETE FROM entries WHERE source=?').run(id);
    const insert = db.prepare('INSERT INTO entries VALUES(?,?,?,?,?,?)');
    let count = 0;
    function add(row) {
      const word = text(row.word ?? row.kanji);
      const meaning = text(row.meaning_zh || row.meaning);
      if (!word || !meaning) throw new Error(`Invalid word/meaning: #${count + 1}`);
      insert.run(id, word, katakanaToHiragana(text(row.reading)), meaning, text(row.pos), text(row.example));
      count++;
    }
    if (kind === 'zip') await importZip(file, add);
    else if (kind === 'csv') {
      await pipeline(fs.createReadStream(file), parse({ columns: true, bom: true, skip_empty_lines: true,
        max_record_size: 256 * 1024 }), async rows => {
        for await (const row of rows) add(row);
      });
    } else if (kind === 'json') {
      if (fs.statSync(file).size > 100 * MB) throw new Error('JSON > 100 MiB');
      const rows = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      if (!Array.isArray(rows)) throw new Error('Expected a JSON array');
      rows.forEach(add);
    } else throw new Error('Expected CSV, JSON or ZIP');
    if (!count) throw new Error('No dictionary entries');
    db.prepare('UPDATE sources SET count=? WHERE id=?').run(count, id);
    db.exec('COMMIT');
    return count;
  } finally {
    // Closing a failed transaction rolls back the entire replacement.
    db.close();
  }
}

if (process.parentPort) {
  process.parentPort.once('message', async ({ data }) => {
    const send = message => process.parentPort.postMessage(message);
    try {
      const count = await install(data.database, data.file);
      send({ count });
    } catch (error) {
      send({ error: error.message });
    }
  });
}

module.exports = { install };
