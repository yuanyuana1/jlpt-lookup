// Run with node scripts/test-study.js. Never open the user's data files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test, after } = require('node:test');

const dir = path.resolve(`.study-tests-${process.pid}`);
fs.mkdirSync(dir);
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const getUserDataPath = name => path.join(dir, name);
const paths = require.resolve('../src/main/paths');
require.cache[paths] = { exports: { getUserDataPath }, loaded: true };
const favorites = require('../src/main/favorites');
const history = require('../src/main/history');

test('legacy notes, context backfill and independent review state survive reload', () => {
  const old = { id: 5, word: '猫', reading: 'ねこ', note: 'cat', jlpt_level: 5 };
  fs.writeFileSync(getUserDataPath('favorites.json'), JSON.stringify([old]));
  const [loaded] = favorites.loadFavorites();
  assert.equal(loaded.type, 'word');
  assert.equal(loaded.mastered, false);
  assert.equal(loaded.sentence, '');
  assert.equal(favorites.addFavorite({ word: '猫', sentence: '猫' }).message, 'already_exists');
  assert.ok(favorites.updateFavoriteNote(5, { mastered: true, word: '犬' }).success);
  assert.ok(favorites.addFavorite({ word: '猫', sentence: '猫がいる。' }).success);
  assert.equal(favorites.addFavorite({ word: '猫', sentence: '猫が寝た。' }).message, 'already_exists');
  assert.deepEqual(favorites.loadFavorites(), [{ ...old, type: 'word', mastered: true, sentence: '猫がいる。' }]);
  assert.ok(favorites.updateFavoriteNote(5, 'ペット').success);
  assert.ok(favorites.updateFavoriteNote(5, { mastered: false }).success);
  const [updated] = favorites.loadFavorites();
  assert.equal(updated.note, 'ペット');
  assert.equal(updated.mastered, false);
  assert.ok(favorites.removeFavorite(5).success);
  assert.deepEqual(favorites.loadFavorites(), []);
});

test('legacy multi-sentence history, full article bookmarks and deletion are independent', () => {
  const text = '猫です。\n犬もいます。';
  fs.writeFileSync(getUserDataPath('history.json'), JSON.stringify([
    { id: 2, text: '猫です。犬もいます。', mode: 'sentence' },
    { id: 1, text: '本当！？', mode: 'sentence' }
  ]));
  assert.deepEqual(history.loadHistory().map(row => row.mode), ['article', 'sentence']);
  history.addHistory(text, 'sentence');
  history.addHistory('猫', 'word');
  history.addHistory(text, 'sentence');
  const rows = history.loadHistory();
  assert.equal(rows.length, 4);
  assert.equal(rows[0].mode, 'article');
  assert.equal(rows[1].mode, 'word');
  assert.ok(favorites.addFavorite({ word: text, type: rows[0].mode, sentence: text }).success);
  assert.ok(history.removeHistory(rows[0].id).success);
  assert.equal(history.loadHistory()[0].text, '猫');
  assert.ok(history.clearHistory().success);
  assert.deepEqual(history.loadHistory(), []);
  const [article] = favorites.loadFavorites();
  assert.equal(article.type, 'article');
  assert.equal(article.word, text);
  assert.equal(article.sentence, text);
});
