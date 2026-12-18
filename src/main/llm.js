/**
 * 大模型 API 模块 - 用于句子级语法分析
 * 
 * 支持：
 * - Azure OpenAI (GPT-4.1)
 * - DeepSeek
 * - OpenAI (GPT-4o-mini)
 * - Ollama（本地模型）
 */

const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { setTimeout: sleep } = require('timers/promises');
const { getUserDataPath } = require('./paths');

// 配置文件路径
const CONFIG_PATH = getUserDataPath('llm-config.json');
const CACHE_PATH = getUserDataPath('llm-cache.json');

// LLM 结果缓存
const MAX_CACHE_SIZE = 500;
let llmCache = new Map();

// 默认配置 - 每个提供商独立保存自己的配置
const DEFAULT_CONFIG = {
  provider: 'azure',
  enabled: false,
  providers: {
    azure: {
      apiKey: '',
      model: '',
      baseUrl: '',
      azureDeployment: '',
      azureApiVersion: ''
    },
    deepseek: {
      apiKey: '',
      model: '',
      baseUrl: '',
      thinking: false
    },
    openai: {
      apiKey: '',
      model: '',
      baseUrl: ''
    },
    ollama: {
      apiKey: '',
      model: '',
      baseUrl: ''
    }
  },
  // 自定义提示词（null 表示使用默认）
  customPrompts: {
    short: null,  // 短文本提示词
    long: null    // 长文本提示词
  }
};

// 各提供商的默认设置
const PROVIDER_DEFAULTS = {
  azure: {
    baseUrl: 'https://openai-nec-as-ai-br-rag.openai.azure.com',
    model: 'gpt-4.1',
    deployment: 'gpt-4.1',
    apiVersion: '2025-01-01-preview'
  },
  deepseek: {
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-v4-flash'
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini'
  },
  ollama: {
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:7b'
  }
};

let config = null;
let openaiClient = null;

/**
 * 加载缓存
 */
function loadCache() {
  if (fs.existsSync(CACHE_PATH)) {
    try {
      const data = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf-8'));
      llmCache = new Map(data);
      console.log(`LLM cache loaded: ${llmCache.size} entries`);
    } catch (e) {
      llmCache = new Map();
    }
  }
}

/**
 * 保存缓存到文件
 */
function saveCache() {
  try {
    const dir = path.dirname(CACHE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    
    // 转换 Map 为数组存储
    const data = Array.from(llmCache.entries());
    fs.writeFileSync(CACHE_PATH, JSON.stringify(data), 'utf-8');
  } catch (e) {
    console.error('Failed to save cache:', e.message);
  }
}

/**
 * 获取缓存
 */
function cacheKey(text, options, prompt) {
  const { provider, providers } = config;
  const p = providers[provider] || {};
  return createHash('sha256').update(JSON.stringify([
    provider, p.baseUrl, p.azureApiVersion, p.model, getModel(config), p.thinking,
    options.mode === 'quick' ? 'quick' : 'deep', options.target || 'zh',
    prompt, text
  ])).digest('hex');
}

function getFromCache(text, options = {}) {
  if (options.cache === false || options.signal?.aborted) return null;
  if (!config) loadConfig();
  if (!Object.hasOwn(PROVIDER_DEFAULTS, config.provider)) return null;
  const result = llmCache.get(cacheKey(text, options, buildSystemPrompt(text, options)));
  return validateResult(result, options);
}

/**
 * 添加到缓存
 */
function addToCache(key, result) {
  // 超出上限时删除最旧的条目
  if (llmCache.size >= MAX_CACHE_SIZE) {
    const firstKey = llmCache.keys().next().value;
    llmCache.delete(firstKey);
  }
  
  llmCache.set(key, result);
  
  // 异步保存，不阻塞主流程
  setImmediate(saveCache);
}

/**
 * 清空缓存
 */
function clearCache() {
  llmCache.clear();
  if (fs.existsSync(CACHE_PATH)) {
    fs.unlinkSync(CACHE_PATH);
  }
  console.log('LLM cache cleared');
}

/**
 * 加载配置
 */
function loadConfig() {
  // 同时加载缓存
  loadCache();
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      const saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
      // 合并默认配置（确保新增的提供商不丢失）
      config = { ...DEFAULT_CONFIG, ...saved };
      config.providers = { ...DEFAULT_CONFIG.providers, ...saved.providers };
    } catch (e) {
      config = { ...DEFAULT_CONFIG };
    }
  } else {
    config = { ...DEFAULT_CONFIG };
  }
  openaiClient = null;
  return config;
}

/**
 * 保存配置
 */
function saveConfig(newConfig) {
  config = { ...config, ...newConfig };
  if (newConfig.providers) {
    config.providers = { ...config.providers, ...newConfig.providers };
  }
  const dir = path.dirname(CONFIG_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8');
  openaiClient = null;
  return config;
}

/**
 * 获取当前配置（返回扁平化的当前提供商信息，方便 UI 使用）
 */
function getConfig() {
  if (!config) loadConfig();
  const p = config.providers[config.provider] || {};
  return {
    provider: config.provider,
    enabled: config.enabled,
    apiKey: p.apiKey || '',
    model: p.model || '',
    baseUrl: p.baseUrl || '',
    azureDeployment: p.azureDeployment || '',
    azureApiVersion: p.azureApiVersion || '',
    providers: config.providers
  };
}

/**
 * Azure 使用部署名，其他提供商使用模型名。
 */
function getModel({ provider, providers }) {
  const p = providers[provider] || {};
  const defaults = PROVIDER_DEFAULTS[provider];
  return provider === 'azure'
    ? p.azureDeployment || p.model || defaults.deployment
    : p.model || defaults.model;
}

/**
 * 检查 LLM 是否可用
 */
function isLLMEnabled() {
  if (!config) loadConfig();
  if (!config.enabled) return false;
  const p = config.providers[config.provider] || {};
  if (config.provider === 'ollama') return true;
  return !!p.apiKey?.trim();
}

/**
 * 连接测试使用独立客户端，不替换正式请求的客户端。
 */
function createClient({ provider, providers }) {
  const OpenAI = require('openai');
  const { AzureOpenAI } = require('openai');
  const p = providers[provider] || {};
  
  if (provider === 'azure') {
    const endpoint = p.baseUrl || PROVIDER_DEFAULTS.azure.baseUrl;
    const apiVersion = p.azureApiVersion || PROVIDER_DEFAULTS.azure.apiVersion;
    
    return new AzureOpenAI({
      endpoint: endpoint,
      apiKey: p.apiKey,
      apiVersion: apiVersion,
      timeout: 30000,
      maxRetries: 0
    });
  } else {
    const defaults = PROVIDER_DEFAULTS[provider];
    const baseURL = p.baseUrl || defaults.baseUrl;
    const apiKey = p.apiKey || 'ollama';

    return new OpenAI({
      baseURL: baseURL,
      apiKey: apiKey,
      timeout: 30000,
      maxRetries: 0
    });
  }
}

/**
 * 构建日语分析的 system prompt（根据文本长度动态调整）
 */
function buildSystemPrompt(text, options) {
  const target = options.target === 'ja' ? '通俗易懂的日语（やさしい日本語）'
    : options.target === 'en' ? '英语' : '中文';
  const format = '保留原文所有段落、空行、换行（JSON 中用 \\n 表示）和说话人标记。';
  if (options.mode === 'quick') {
    return `只将用户提供的日语文本翻译为${target}，不要解释或分析。${format}只返回 JSON：{"translation":"译文"}。`;
  }
  const type = text.length <= 10 && !/[。！？!?\n].*\S/s.test(text.trim()) ? 'short' : 'long';
  const prompt = getCustomPrompt(type) || getDefaultPrompt(type);
  return `${prompt}\n以下语言要求优先于上述模板：全文及每句 translation、释义、解释和例句译文均使用${target}，原文和 JSON 键名不变。${format}`;
}

/**
 * 获取默认提示词
 */
function getDefaultPrompt(type) {
  if (type === 'short') {
    return `你是日语语法专家。分析日语文本，返回JSON（不要其他文字）：
{"translation":"中文翻译","words":[{"word":"词典原形（辞书形）","surface":"句中形式","reading":"原形假名","meaning":"中文释义","jlpt":"N?","pos":"词性"}],"grammar":[{"pattern":"语法名","jlpt":"N?","explanation":"简短解释","usage":"本句中的用法"}],"conjugation":[{"surface":"表层形","base":"原形","form":"变形名称（如：ます形、て形、た形、ない形、意志形等）"}]}
要求：
1. words只列出有学习价值的词；word填写词典原形，surface填写句中形式，reading填写原形假名，jlpt不确定时填null。
2. grammar只列出实际存在且有学习价值的语法，不要把普通助词用法强行判定为高级语法。
3. conjugation只列出实际发生变形的词。
4. 只返回合法JSON，不要Markdown代码块或其他说明。`;
  }
  
  return `你是日语语法专家。仔细分析日语文本，返回JSON（不要其他文字）：
{
  "translation": "自然流畅的中文翻译",
  "sentences": [
    {
      "original": "按原文分出的单句，保留说话人标记",
      "words": [
        {"word":"词典原形（辞书形）","surface":"句中形式","reading":"原形假名","meaning":"简明中文释义","jlpt":"N?","pos":"词性"}
      ],
      "grammar": [
        {"pattern":"本句语法/句型","meaning":"语法的中文含义","jlpt":"N?","connection":"接续方式","explanation":"用中文详细解释","usage":"本句中的具体用法","examples":[{"ja":"简单日语例句","zh":"中文翻译"}]}
      ],
      "conjugation": [
        {"surface":"句中形式","base":"原形（辞书形）","form":"变形名称"}
      ],
      "translation": "本句自然中文翻译"
    }
  ],
  "words": [
    {"word":"词典原形（辞书形）","surface":"句中形式","reading":"原形假名","meaning":"中文释义","jlpt":"N?","pos":"词性"}
  ],
  "grammar": [
    {"pattern":"语法/句型名称","meaning":"语法的中文含义","jlpt":"N?","connection":"接续方式","explanation":"用中文详细解释","usage":"在文本中的具体用法","examples":[{"ja":"简单日语例句","zh":"中文翻译"}]}
  ],
  "conjugation": [
    {"surface":"句中出现的形式","base":"原形（辞书形）","form":"变形名称"}
  ]
}

分析要求（严格执行）：
0. 先按句号、问号、感叹号、换行和说话人标记分句；每句单独放入sentences，不能把多句合并。
1. sentences中每句必须严格按以下学习顺序提供字段：original、words、grammar、conjugation、translation。
2. original保留对应的日语原文和说话人标记，不要改写或遗漏。
3. words只列出本句中影响理解或具有学习价值的词，并给出词典原形（辞书形）、句中形式、原形假名、词性、自然中文释义和JLPT等级。动词、形容词和活用表达必须还原为原形，例如「消して」应写为word「消す」、surface「消して」，「おいて」应写为word「おく」、surface「おいて」。
4. grammar只列出本句实际存在且有学习价值的语法；每句最多列出5项，每项必须填写meaning、jlpt、connection、explanation、usage和至少一个简单例句。
5. grammar.explanation必须用中文详细说明“是什么意思、如何接续、为什么本句使用这个形式”，禁止只写“表示……”或“用于……”。
6. 必须识别口语缩略、委婉表达、句末省略、敬语和说话人的意图。例如「なきゃ」要说明是「なければ」的口语缩略，「んですけど」要说明其委婉提出请求的作用。
7. conjugation只列出实际发生活用的词，surface填句中形式，base填原形，form填写具体变形名称，并在适用时说明变形规则；没有变形时返回空数组。
8. translation按原句逐句翻译，使用自然中文；整段translation也要保留原文的换行或段落对应关系。
9. 顶层words、grammar、conjugation是兼容字段：汇总全文内容；sentences才是逐句分析的主要结果。
10. pos使用：动1（五段）/动2（一段）/动3（する・くる）/い形/な形/名/副/接/感；不确定填null。
11. jlpt填写有依据的N5-N1等级；不确定时填null，不要猜。
12. 只返回合法JSON，不要Markdown代码块、标题或其他说明文字。`;
}

/**
 * 获取自定义提示词（如果设置了的话）
 */
function getCustomPrompt(type) {
  if (!config || !config.customPrompts) return null;
  return config.customPrompts[type] || null;
}

/**
 * 获取当前使用的提示词（用于 UI 显示）
 */
function getActivePrompt(type) {
  const custom = getCustomPrompt(type);
  return {
    isCustom: !!custom,
    content: custom || getDefaultPrompt(type)
  };
}

/**
 * 保存自定义提示词
 */
function saveCustomPrompt(type, prompt) {
  if (!config) loadConfig();
  
  if (!config.customPrompts) {
    config.customPrompts = { short: null, long: null };
  }
  
  // 空字符串或与默认相同时，设为 null（使用默认）
  const trimmed = (prompt || '').trim();
  if (!trimmed || trimmed === getDefaultPrompt(type)) {
    config.customPrompts[type] = null;
  } else {
    config.customPrompts[type] = trimmed;
  }
  
  // 保存到文件
  const dir = path.dirname(CONFIG_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8');
  // 提示词变化后，旧结果可能仍使用旧字段结构，必须使缓存失效。
  clearCache();
  
  return config.customPrompts;
}

/**
 * 重置提示词为默认
 */
function resetPrompt(type) {
  return saveCustomPrompt(type, null);
}

function classifyError(err) {
  const status = Number(err.status || err.statusCode);
  const detail = [err.constructor?.name, err.name, err.code, err.type, err.error?.code,
    err.cause?.code, err.message].join(' ');
  if ([408, 504].includes(status) || /timeout|timed? ?out/i.test(detail)) return 'TIMEOUT';
  if (/AbortError|APIUserAbortError/i.test(detail)) return 'CANCELLED';
  if (status === 402 || /insufficient.quota|exceeded.*quota|quota.exceeded|billing|insufficient.balance|余额不足/i.test(detail)) return 'QUOTA';
  if ([401, 403].includes(status) || /invalid.api.key|authentication/i.test(detail)) return 'AUTH';
  if (status === 429 || /rate.limit/i.test(detail)) return 'RATE_LIMIT';
  if (status === 404 || /model.not.found|deploymentnotfound|invalid.model|model.*does not exist/i.test(detail)) return 'MODEL';
  if (/context.length|maximum context|too many tokens/i.test(detail)) return 'TRUNCATED';
  if (err instanceof SyntaxError) return 'PARSE';
  if (status >= 500 || /connection|network|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket|terminated/i.test(detail)) return 'NETWORK';
  return 'UNKNOWN';
}

async function testConnection(candidate) {
  const provider = candidate?.provider;
  if (!Object.hasOwn(PROVIDER_DEFAULTS, provider)) return { error: 'MODEL' };
  const p = candidate.providers?.[provider];
  if (!p || (provider !== 'ollama' && !p.apiKey?.trim())) return { error: 'AUTH' };
  try {
    const response = await createClient(candidate).chat.completions.create({
      model: getModel(candidate),
      messages: [{ role: 'user', content: 'Reply only with OK.' }],
      max_tokens: 16,
      ...(provider === 'deepseek' ? { thinking: { type: 'disabled' } } : {})
    });
    return response?.choices?.[0]?.message?.content?.trim()
      ? { success: true } : { error: 'PARSE' };
  } catch (err) {
    return { error: classifyError(err) };
  }
}

async function startStream(client, request, signal) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.chat.completions.create(request, { signal });
    } catch (err) {
      if (attempt >= 2 || ![500, 503].includes(err.status) || signal.aborted) throw err;
      await sleep(2000 * (attempt + 1), undefined, { signal });
    }
  }
}

async function analyzeSentence(text, onTranslation, options = {}) {
  if (options.signal?.aborted) return { error: 'CANCELLED' };
  if (!config) loadConfig();
  if (!config.enabled) return { error: 'DISABLED' };
  const { provider, providers } = config;
  if (!Object.hasOwn(PROVIDER_DEFAULTS, provider)) return { error: 'MODEL' };
  if (!isLLMEnabled()) return { error: 'AUTH' };

  // 请求开始时固定缓存键，避免流式响应期间切换模型导致错存。
  const prompt = buildSystemPrompt(text, options);
  const key = options.cache === false ? null : cacheKey(text, options, prompt);
  const cached = key && validateResult(llmCache.get(key), options);
  if (cached) {
    onTranslation?.(cached.translation);
    return cached;
  }

  const timeout = AbortSignal.timeout(120000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    openaiClient ||= createClient(config);
    const stream = await startStream(openaiClient, {
      model: getModel(config),
      messages: [
        { role: 'system', content: prompt },
        { role: 'user', content: text }
      ],
      temperature: 0.2,
      max_tokens: text.length <= 10 ? 1000 : 4000,
      stream: true,
      ...(provider === 'deepseek' ? {
        thinking: { type: options.mode !== 'quick' && providers[provider]?.thinking ? 'enabled' : 'disabled' }
      } : {})
    }, signal);

    let responseText = '';
    let translation = null;
    let finishReason = null;
    for await (const chunk of stream) {
      signal.throwIfAborted();
      const choice = chunk.choices?.[0];
      responseText += choice?.delta?.content || '';
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (!translation && onTranslation) {
        translation = extractTranslation(responseText, text);
        if (translation) onTranslation(translation);
      }
    }
    // SDK 遇到取消可能正常结束迭代，而不是抛出异常。
    signal.throwIfAborted();
    const result = parseResponse(responseText);
    if (!responseText.trim()) return { error: finishReason === 'length' ? 'TRUNCATED' : 'PARSE' };
    if (!finishReason || finishReason === 'length' || result?._partial) {
      return failure('TRUNCATED', responseText, text);
    }
    const validated = validateResult(result, options);
    if (finishReason !== 'stop' || !validated) return failure('PARSE', responseText, text);
    validated.translation = preserveBreaks(validated.translation, text);
    if (validated.translation !== translation) onTranslation?.(validated.translation);
    signal.throwIfAborted();
    if (key) addToCache(key, validated);
    return validated;
  } catch (err) {
    return { error: options.signal?.aborted ? 'CANCELLED' : timeout.aborted ? 'TIMEOUT' : classifyError(err) };
  }
}

function failure(error, responseText, text) {
  const translation = extractTranslation(responseText, text);
  return translation ? { error, translation } : { error };
}

function validateResult(result, options) {
  if (result?.error || result?._partial || typeof result?.translation !== 'string' || !result.translation.trim()) return null;
  if (options.mode === 'quick') return { translation: result.translation };
  const fields = ['words', 'grammar', 'conjugation'];
  const hasAnalysis = item => fields.every(field => Array.isArray(item?.[field]) &&
    item[field].every(entry => entry && typeof entry === 'object' && !Array.isArray(entry)));
  if (result.sentences !== undefined) {
    if (!Array.isArray(result.sentences) || !result.sentences.length ||
        !result.sentences.every(item => hasAnalysis(item) && typeof item.original === 'string' &&
          typeof item.translation === 'string')) return null;
  } else if (!hasAnalysis(result)) return null;
  return result;
}

// 模型可能压缩空行；仅在非空行一一对应时还原原文分段。
function preserveBreaks(translation, text) {
  const lines = translation.split(/\r?\n/).filter(line => line.trim());
  if (lines.length !== text.split(/\r?\n/).filter(line => line.trim()).length) return translation;
  let index = 0;
  return text.replace(/[^\r\n]+/g, line => line.trim() ? lines[index++] : line);
}

function extractTranslation(responseText, text) {
  const match = responseText.match(/^[^{]*\{\s*"translation"\s*:\s*"((?:\\.|[^"\\])*)"/);
  if (!match) return null;
  try {
    return preserveBreaks(JSON.parse(`"${match[1]}"`), text);
  } catch {
    return null;
  }
}

/**
 * 解析 LLM 返回的 JSON
 */
function parseResponse(responseText) {
  let jsonStr = responseText.trim();

  if (jsonStr.startsWith('```json')) {
    jsonStr = jsonStr.slice(7);
  } else if (jsonStr.startsWith('```')) {
    jsonStr = jsonStr.slice(3);
  }
  if (jsonStr.endsWith('```')) {
    jsonStr = jsonStr.slice(0, -3);
  }
  jsonStr = jsonStr.trim();

  const startIdx = jsonStr.indexOf('{');
  const endIdx = jsonStr.lastIndexOf('}');
  if (startIdx !== -1 && endIdx !== -1) {
    jsonStr = jsonStr.substring(startIdx, endIdx + 1);
  }

  try {
    return JSON.parse(jsonStr);
  } catch {
    return null;
  }
}

module.exports = {
  loadConfig,
  saveConfig,
  getConfig,
  isLLMEnabled,
  analyzeSentence,
  testConnection,
  clearCache,
  getFromCache,
  getDefaultPrompt,
  getActivePrompt,
  saveCustomPrompt,
  resetPrompt,
  PROVIDER_DEFAULTS
};
