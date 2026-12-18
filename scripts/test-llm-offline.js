// node --test scripts/test-llm-offline.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');
const { readFileSync } = require('node:fs');
const OpenAI = require('openai');

globalThis.fetch = () => { throw new Error('Unexpected fetch outside offline transport'); };

const source = readFileSync(require.resolve('../src/main/llm'), 'utf8');
const text = 'こんにちは。\n\n元気ですか？';
const translation = '你好。\n\n你好吗？';
const quick = { mode: 'quick' };
const analysis = { words: [], grammar: [], conjugation: [] };

function completion(content, finish_reason = 'stop') {
  const choice = { delta: { content }, finish_reason };
  return new Response(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'Content-Type': 'text/event-stream' } });
}

// 使用真实 SDK 的流式解析和取消机制，仅替换传输层和配置文件系统。
function setup(respond) {
  const files = new Map();
  const calls = [];
  async function fetch(url, init) {
    const request = { url, body: JSON.parse(init.body), signal: init.signal };
    calls.push(request);
    return respond(request);
  }
  const offline = Client => class extends Client {
    constructor(options) { super({ ...options, fetch }); }
  };
  const sdk = offline(OpenAI);
  Object.defineProperty(sdk, 'AzureOpenAI', { value: offline(OpenAI.AzureOpenAI) });
  const modules = {
    openai: sdk,
    './paths': { getUserDataPath: name => name },
    fs: {
      existsSync: name => files.has(name),
      readFileSync: name => files.get(name),
      writeFileSync: (name, value) => files.set(name, value),
      mkdirSync() {}
    }
  };
  const instance = {};
  compileFunction(source, ['module', 'require'])(instance, name => modules[name] || require(name));
  const llm = instance.exports;
  llm.saveConfig({ enabled: true, provider: 'ollama', providers: { ollama: { model: 'first' } } });
  return { llm, files, calls };
}

test('快速模式仅返回译文，保留空行，按模式、语言和模型隔离缓存', async () => {
  const { llm, calls } = setup(() => completion(JSON.stringify({
    translation: translation.replace('\n\n', '\n'), ...analysis
  })));
  const seen = [];
  const options = { ...quick, target: 'en' };
  assert.deepEqual(await llm.analyzeSentence(text, value => seen.push(value), options), { translation });
  await llm.analyzeSentence(text, value => seen.push(value), options);
  assert.deepEqual(seen, [translation, translation]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.messages[1].content, text);
  assert.match(calls[0].body.messages[0].content, /英语/);
  assert.doesNotMatch(calls[0].body.messages[0].content, /grammar/);
  assert.equal(llm.getFromCache(text, { target: 'en' }), null);
  assert.equal(llm.getFromCache(text, quick), null);
  llm.saveConfig({ providers: { ollama: { model: 'second' } } });
  assert.equal(llm.getFromCache(text, options), null);
  await llm.analyzeSentence(text, null, { ...quick, target: 'ja' });
  assert.match(calls[1].body.messages[0].content, /通俗易懂的日语/);
});

test('旧调用默认逐句深度分析；禁用缓存时既不读取也不写入', async () => {
  const result = { translation, sentences: text.split('\n\n').map((original, i) => ({
    original, translation: translation.split('\n\n')[i], ...analysis
  })) };
  const { llm, calls } = setup(() => completion(JSON.stringify(result)));
  assert.deepEqual(await llm.analyzeSentence(text), result);
  assert.match(calls[0].body.messages[0].content, /sentences/);
  await llm.analyzeSentence(text, null, { cache: false });
  await llm.analyzeSentence(text, null, { ...quick, cache: false });
  assert.equal(calls.length, 3);
  assert.equal(llm.getFromCache(text, quick), null);
  assert.deepEqual(llm.getFromCache(text), result);
});

test('截断、异常断流、解析失败和缺少分析字段均不缓存', async () => {
  for (const [content, finish, error] of [
    ['{"translation":"你好。","sentences":[', 'length', 'TRUNCATED'],
    ['{"translation":"你好。"}', null, 'TRUNCATED'],
    ['{"translation":"你好。",}', 'stop', 'PARSE'],
    ['{"translation":"你好。"}', 'stop', 'PARSE']
  ]) {
    const { llm } = setup(() => completion(content, finish));
    assert.deepEqual(await llm.analyzeSentence(text), { error, translation: '你好。' });
    assert.equal(llm.getFromCache(text), null);
  }
});

test('取消传播到 SDK 传输层，流结束时也不缓存已取消的结果', async () => {
  const controller = new AbortController();
  const { llm, calls } = setup(() => completion(JSON.stringify({ translation })));
  const options = { ...quick, signal: controller.signal };
  const cancelled = { error: 'CANCELLED' };
  assert.deepEqual(await llm.analyzeSentence(text, () => controller.abort(), options), cancelled);
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(llm.getFromCache(text, quick), null);
  assert.deepEqual(await llm.analyzeSentence(text, null, options), cancelled);
  assert.equal(calls.length, 1);
});

test('使用未保存配置测试连接，不泄露查询内容或覆盖正式客户端、配置', async () => {
  const { llm, calls, files } = setup(({ body }) => body.stream
    ? completion(JSON.stringify({ translation }))
    : Response.json({ choices: [{ message: { content: 'OK' } }] }));
  const before = new Map(files);
  await llm.analyzeSentence(text, null, { ...quick, cache: false });
  const candidate = { enabled: false, provider: 'azure', providers: { azure: {
    apiKey: 'offline', baseUrl: 'https://demo.invalid', azureDeployment: 'draft'
  } } };
  assert.deepEqual(await llm.testConnection(candidate), { success: true });
  assert.match(calls[1].url, /^https:\/\/demo\.invalid\/.*deployments\/draft/);
  assert.deepEqual(calls[1].body.messages, [{ role: 'user', content: 'Reply only with OK.' }]);
  await llm.analyzeSentence(text, null, { ...quick, cache: false });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0].url, calls[2].url);
  assert.deepEqual(files, before);
  assert.equal(llm.getConfig().provider, 'ollama');
});

test('禁用、未配置密钥时，不发起请求', async () => {
  const { llm, calls } = setup(() => assert.fail('unexpected request'));
  llm.saveConfig({ enabled: false });
  assert.deepEqual(await llm.analyzeSentence(text), { error: 'DISABLED' });
  llm.saveConfig({ provider: 'openai', enabled: true, providers: { openai: { apiKey: ' ' } } });
  assert.deepEqual(await llm.analyzeSentence(text), { error: 'AUTH' });
  assert.deepEqual(await llm.testConnection(llm.getConfig()), { error: 'AUTH' });
  assert.equal(calls.length, 0);
});

test('区分认证、额度、限流、模型、超时、网络等错误', async () => {
  for (const [status, code, error] of [
    [401, '', 'AUTH'], [402, '', 'QUOTA'], [429, 'insufficient_quota', 'QUOTA'],
    [429, '', 'RATE_LIMIT'], [404, '', 'MODEL'], [408, '', 'TIMEOUT'],
    [400, 'context_length_exceeded', 'TRUNCATED'], [400, '', 'UNKNOWN'], [0, '', 'NETWORK']
  ]) {
    const { llm } = setup(() => {
      if (!status) throw new TypeError('fetch failed');
      return Response.json({ error: { code } }, { status });
    });
    assert.deepEqual(await llm.analyzeSentence(text), { error });
    assert.deepEqual(await llm.testConnection(llm.getConfig()), { error });
  }
});
