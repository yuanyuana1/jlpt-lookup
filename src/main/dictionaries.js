const { DatabaseSync } = require('node:sqlite');
const { katakanaToHiragana } = require('./tokenizer');

function openDictionaries(file, wikiFile) {
  const wiki = new DatabaseSync(wikiFile, { readOnly: true });
  const wikiFind = wiki.prepare(`
    SELECT *, 'Wiktionary · 日本語 → 中文' AS name, 'wiki' AS kind
    FROM entries WHERE word=? OR reading=? ORDER BY (word=?) DESC, rowid LIMIT 50
  `);
  const wikiHas = wiki.prepare('SELECT 1 FROM entries WHERE word=? LIMIT 1');
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS sources (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
      enabled INTEGER DEFAULT 1, priority INTEGER NOT NULL, count INTEGER DEFAULT 0,
      UNIQUE(kind, name)
    );
    CREATE TABLE IF NOT EXISTS entries (
      source INTEGER REFERENCES sources(id) ON DELETE CASCADE,
      word TEXT NOT NULL, reading TEXT NOT NULL, meaning TEXT NOT NULL,
      pos TEXT NOT NULL, example TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_word ON entries(word);
    CREATE INDEX IF NOT EXISTS by_reading ON entries(reading);
    CREATE INDEX IF NOT EXISTS by_source ON entries(source);
  `);
  const list = db.prepare('SELECT * FROM sources ORDER BY priority, id');
  const hasWord = db.prepare(`SELECT 1 FROM entries e JOIN sources s ON s.id=e.source
    WHERE s.enabled=1 AND word=? LIMIT 1`);
  const find = db.prepare(`
    SELECT e.*, s.name, s.kind FROM entries e JOIN sources s ON s.id=e.source
    WHERE s.enabled=1 AND (word=? OR reading=?)
    ORDER BY (word=?) DESC, s.priority, e.rowid LIMIT 50
  `);

  function lookup(surface, base, builtin, lang) {
    const keys = [...new Set([base, surface].filter(key => key && key !== '*'))];
    let matches = [];
    for (const key of keys) {
      const args = [key, katakanaToHiragana(key), key];
      const custom = find.all(...args);
      const builtIn = wikiFind.all(...args);
      // Prefer exact spellings over homophones, then user dictionaries.
      matches = [...custom, ...builtIn].sort((a, b) => Number(b.word === key) - Number(a.word === key)).slice(0, 50);
      if (matches.length) break;
    }
    if (!matches.length) return builtin;
    const first = matches[0];
    const compatible = builtin && (!builtin.kanji || builtin.kanji === first.word)
      && (!first.reading || !builtin.reading || builtin.reading === first.reading);
    const seen = new Set();
    const definitions = [];
    for (const row of matches) {
      const key = JSON.stringify([row.word, row.reading, row.meaning, row.pos, row.example]);
      if (seen.has(key)) continue;
      seen.add(key);
      definitions.push(row);
    }
    if (builtin) {
      definitions.push({ name: 'JMdict', word: builtin.kanji, reading: builtin.reading,
        pos: builtin.pos, meaning: builtin.meaning_en || builtin.meaning });
      if (builtin.meaning_zh && !matches.some(row => row.word === builtin.kanji && row.meaning === builtin.meaning_zh)) {
        definitions.push({ name: 'JLPT Lookup', word: builtin.kanji, reading: builtin.reading, meaning: builtin.meaning_zh });
      }
      if (builtin && first.kind === 'wiki' && (lang === 'en' || (!compatible && !keys.includes(first.word)))) {
        return { ...builtin, definitions };
      }
    }
    return {
      ...(compatible ? builtin : {}), kanji: first.word,
      reading: first.reading || (compatible ? builtin.reading : ''),
      pos: first.pos || (compatible ? builtin.pos : ''), meaning: first.meaning, definitions
    };
  }

  function change(action, id) {
    const rows = list.all();
    const index = rows.findIndex(row => row.id === id);
    if (index < 0) throw new Error('Unknown dictionary');
    if (action === 'toggle') db.prepare('UPDATE sources SET enabled=1-enabled WHERE id=?').run(id);
    else if (action === 'remove') db.prepare('DELETE FROM sources WHERE id=?').run(id);
    else if (action === 'up' && index > 0) {
      const previous = rows[index - 1];
      db.prepare(`UPDATE sources SET priority=CASE WHEN id=? THEN ? ELSE ? END WHERE id IN (?,?)`)
        .run(id, previous.priority, rows[index].priority, id, previous.id);
    } else throw new Error('Invalid dictionary operation');
  }
  return {
    list: () => list.all(),
    hasWord: word => !!(hasWord.get(word) || wikiHas.get(word)),
    lookup, change,
    close() { db.close(); wiki.close(); }
  };
}

module.exports = { openDictionaries };
