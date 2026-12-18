const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createView(id) {
  const requests = [];
  const area = {
    id, innerHTML: '', querySelectorAll: () => [],
    addEventListener: (type, callback) => { area[type] = callback; },
    replaceChildren: () => { area.innerHTML = ''; }
  };
  const api = {
    onLLMTranslation: callback => { api.translate = callback; },
    llmAnalyze: (text, requestId) => new Promise(resolve => requests.push({ requestId, resolve })),
    cancelAnalysis: () => { api.cancelled = true; }
  };
  const context = vm.createContext({
    document: { getElementById: name => name === id ? area : null },
    window: { api }, crypto: { randomUUID }, console
  });
  for (const name of ['i18n.js', 'results.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer', name), 'utf8'), context);
  }
  const lookup = text => {
    context.resetQuery();
    context.displayLookup({
      originalText: text, mode: 'sentence', results: [], llmPending: true,
      paragraphs: text.split('\n').map(surface_form => ({ tokens: [{ surface_form }] }))
    });
  };
  return { api, area, requests, lookup, renderWordEntry: context.renderWordEntry };
}

test('dictionary cards expand multiple sources and treat imported content as text', () => {
  const { renderWordEntry } = createView('content');
  const item = { kanji: '確認', meaning: '核实', definitions: [
    { name: '<test>', meaning: '核实', example: '<img src=x>' },
    { name: 'JMdict', meaning: 'confirmation' }
  ] };
  const html = renderWordEntry(item, true);
  assert.match(html, /dictionary-senses" open/);
  assert.match(html, /&lt;test&gt;[\s\S]*&lt;img src=x&gt;[\s\S]*confirmation/);
  assert.doesNotMatch(renderWordEntry(item), /dictionary-senses" open/);
});

for (const id of ['content', 'resultArea']) {
  test(`${id}: late results for identical text cannot replace the latest translation`, async () => {
    const { api, area, requests, lookup } = createView(id);
    lookup('日本語\n勉強');
    lookup('日本語\n勉強');
    assert.ok(api.cancelled);
    api.translate({ requestId: requests[1].requestId, translation: '当前' });
    api.translate({ requestId: requests[0].requestId, translation: '过期' });
    requests[0].resolve({ translation: '过期' });
    await new Promise(setImmediate);
    assert.match(area.innerHTML, /当前/);
    assert.doesNotMatch(area.innerHTML, /过期/);
    requests[1].resolve({ translation: '全文内容', sentences: [{ original: '勉強', translation: '学习' }] });
    await new Promise(setImmediate);
    assert.equal(area.innerHTML.match(/class="token-row"/g).length, 2);
    assert.match(area.innerHTML, /全文内容[\s\S]*<details class="sentence">[\s\S]*学习/);
  });
}

test('cancel ignores late completion and retry presents a provider error', async () => {
  const { api, area, requests, lookup } = createView('content');
  const click = action => area.click({ target: { closest: s => s === '[data-action]' ? { dataset: { action } } : null } });
  lookup('こんにちは。');
  await click('cancel');
  assert.ok(api.cancelled);
  requests[0].resolve({ translation: '迟到' });
  await new Promise(setImmediate);
  assert.match(area.innerHTML, /已取消分析/);
  assert.doesNotMatch(area.innerHTML, /迟到/);
  const retry = click('retry');
  requests[1].resolve({ error: 'AUTH' });
  await retry;
  assert.match(area.innerHTML, /认证失败/);
  assert.doesNotMatch(area.innerHTML, /分析中/);
});
