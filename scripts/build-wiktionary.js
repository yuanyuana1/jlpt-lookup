const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { katakanaToHiragana } = require('../src/main/tokenizer');

const output = path.join(__dirname, '../data/wiktionary-ja-zh.db');
const lines = gunzipSync(fs.readFileSync(process.argv[2])).toString('utf8').split('\n');
const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE entries(word TEXT, reading TEXT, meaning TEXT, pos TEXT, example TEXT)');
const insert = db.prepare('INSERT INTO entries VALUES (?,?,?,?,?)');
for (const line of lines) {
  if (!line.trim()) continue;
  const entry = JSON.parse(line);
  if (entry.lang_code !== 'ja' || !entry.word) continue;
  const canonical = entry.forms?.find(form => form.tags?.includes('canonical'));
  let reading = entry.word;
  for (const [kanji, kana] of canonical?.ruby || []) reading = reading.replace(kanji, kana);
  reading = /^[ぁ-ヺー]+$/.test(reading) ? katakanaToHiragana(reading) : '';
  for (const sense of entry.senses || []) {
    const meaning = sense.glosses?.join('；').trim();
    if (!meaning) continue;
    const example = sense.examples?.find(item => !item.ref && item.text && item.translation);
    insert.run(entry.word, reading, meaning, entry.pos_title || '',
      example ? `${example.text}\n${example.translation}` : '');
  }
}
db.exec('CREATE INDEX by_word ON entries(word); CREATE INDEX by_reading ON entries(reading)');
const stats = db.prepare(`SELECT count(*) senses, count(DISTINCT word) words,
  sum(example != '') examples FROM entries`).get();
if (!stats.words) throw new Error('No Japanese entries');
console.log(stats);
db.prepare('VACUUM INTO ?').run(output + '.new');
db.close();
fs.renameSync(output + '.new', output);
