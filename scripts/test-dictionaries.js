const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.versions.electron) {
  const result = require('node:child_process').spawnSync(require('electron'), [__filename], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit'
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  return;
}

const { openDictionaries } = require('../src/main/dictionaries');
const { install } = require('../src/main/import-dictionary');

async function test() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jlpt-dicts-'));
  const database = path.join(dir, 'test.sqlite');
  const wiki = path.join(__dirname, '../data/wiktionary-ja-zh.db');
  let db = openDictionaries(database, wiki);
  const csv = path.join(dir, 'work.csv');
  const json = path.join(dir, 'custom.json');
  const builtin = { kanji: '確認', meaning: '确认', meaning_en: 'confirmation' };
  const lookup = () => db.lookup('確認', '確認', builtin);
  try {
    const initial = lookup();
    assert.deepEqual(db.list(), []);
    const english = db.lookup('英語', '英語', { kanji: '英語', meaning: 'English' }, 'en');
    assert.equal(english.meaning, 'English');
    assert.ok(english.definitions.some(row => row.kind === 'wiki' && row.example && row.reading === 'えいご'));
    assert.ok(db.lookup('えいご', null, null).definitions.some(row => row.word === '英語'));
    fs.writeFileSync(csv, '\uFEFFword,reading,meaning\n確認,カクニン,"核实,检查"\n');
    fs.writeFileSync(json, JSON.stringify([{ word: '確認', meaning: '复核' }]));
    await install(database, csv);
    await install(database, json);
    const [a, b] = db.list();
    assert.equal(db.lookup('かくにん', null, null).meaning, '核实,检查');
    assert.deepEqual(lookup().definitions.slice(0, 2).map(row => row.meaning), ['核实,检查', '复核']);
    assert.ok(lookup().definitions.some(row => row.meaning === 'confirmation'));
    db.change('up', b.id);
    db.close();
    db = openDictionaries(database, wiki);
    assert.equal(lookup().meaning, '复核');
    fs.writeFileSync(json, '[{"word":"確認","meaning":"坏数据"},{}]');
    await assert.rejects(install(database, json), /Invalid word/);
    assert.equal(lookup().meaning, '复核');
    db.change('toggle', b.id);
    db.change('remove', a.id);
    assert.deepEqual(lookup(), initial);
    console.log('Dictionary priority, persistence, rollback and offline Wiktionary passed');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true });
  }
}

test().catch(error => { console.error(error); process.exitCode = 1; });
