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
function getFromCache(text) {
  return llmCache.get(text) || null;
}

/**
 * 添加到缓存
 */
function addToCache(text, result) {
  // 超出上限时删除最旧的条目
  if (llmCache.size >= MAX_CACHE_SIZE) {
    const firstKey = llmCache.keys().next().value;
    llmCache.delete(firstKey);
  }
  
  llmCache.set(text, result);
  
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
 * 获取当前活跃提供商的配置
 */
function getActiveProviderConfig() {
  if (!config) loadConfig();
  return config.providers[config.provider] || {};
}

/**
 * 检查 LLM 是否可用
 */
function isLLMEnabled() {
  if (!config) loadConfig();
  if (!config.enabled) return false;
  const p = config.providers[config.provider] || {};
  if (config.provider === 'ollama') return true;
  return !!p.apiKey;
}

/**
 * 获取或创建 OpenAI client
 */
function getClient() {
  if (openaiClient) return openaiClient;
  
  if (!config) loadConfig();
  
  const OpenAI = require('openai');
  const { AzureOpenAI } = require('openai');
  const p = getActiveProviderConfig();
  
  if (config.provider === 'azure') {
    const endpoint = p.baseUrl || PROVIDER_DEFAULTS.azure.baseUrl;
    const apiVersion = p.azureApiVersion || PROVIDER_DEFAULTS.azure.apiVersion;
    
    openaiClient = new AzureOpenAI({
      endpoint: endpoint,
      apiKey: p.apiKey,
      apiVersion: apiVersion,
      timeout: 30000,
      maxRetries: 0
    });
  } else {
    const defaults = PROVIDER_DEFAULTS[config.provider] || PROVIDER_DEFAULTS.deepseek;
    const baseURL = p.baseUrl || defaults.baseUrl;
    const apiKey = p.apiKey || 'ollama';

    openaiClient = new OpenAI({
      baseURL: baseURL,
      apiKey: apiKey,
      timeout: 30000,
      maxRetries: 0
    });
  }

  return openaiClient;
}

/**
 * 构建日语分析的 system prompt（根据文本长度动态调整）
 */
function buildSystemPrompt(text) {
  return getCustomPrompt(text.length <= 10 ? 'short' : 'long')
    || getDefaultPrompt(text.length <= 10 ? 'short' : 'long');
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

/**
 * 调用 LLM API 分析日语文本
 */
async function analyzeSentence(text, onTranslation) {
  if (!isLLMEnabled()) {
    return null;
  }

  // 检查缓存
  const cached = getFromCache(text);
  if (cached) {
    console.log(`LLM cache hit: "${text.substring(0, 20)}..."`);
    if (cached.translation && onTranslation) onTranslation(cached.translation);
    return cached;
  }

  const defaults = PROVIDER_DEFAULTS[config.provider] || PROVIDER_DEFAULTS.deepseek;
  const p = getActiveProviderConfig();
  
  // Azure 使用 deployment name，其他使用 model
  let model;
  if (config.provider === 'azure') {
    model = p.azureDeployment || p.model || defaults.deployment || defaults.model;
  } else {
    model = p.model || defaults.model;
  }

  try {
    const client = getClient();
    
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const stream = await client.chat.completions.create({
          model: model,
          messages: [
            { role: 'system', content: buildSystemPrompt(text) },
            { role: 'user', content: text }
          ],
          temperature: 0.2,
          max_tokens: text.length <= 10 ? 1000 : 4000,
          stream: true,
          // DeepSeek thinking 模式控制
          ...(config.provider === 'deepseek' ? {
            thinking: { type: p.thinking ? 'enabled' : 'disabled' }
          } : {})
        });

        let responseText = '';
        let translationSent = false;
        let finishReason = null;
        for await (const chunk of stream) {
          responseText += chunk.choices[0]?.delta?.content || '';
          if (chunk.choices[0]?.finish_reason) {
            finishReason = chunk.choices[0].finish_reason;
          }
          if (!translationSent && onTranslation && responseText.includes('"translation"')) {
            const translation = extractTranslation(responseText);
            if (translation) {
              translationSent = true;
              onTranslation(translation);
            }
          }
        }

        // 检查是否因 token 不足被截断
        if (finishReason === 'length') {
          console.warn(`LLM response truncated (finish_reason=length), text: "${text.substring(0, 30)}"`);
        }

        const result = parseResponse(responseText);
        
        // 成功则存入缓存
        if (result) {
          addToCache(text, result);
        }
        
        return result;
      } catch (err) {
        lastError = err;
        const status = err.status || err.statusCode;
        
        if (status === 500 || status === 503 || status === 429) {
          console.log(`API busy, ${attempt < 2 ? 'retrying...' : 'giving up'} (${status})`);
          if (attempt < 2) {
            await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
            continue;
          }
        }
        break;
      }
    }
    
    const errMsg = lastError?.message || '未知错误';
    const status = lastError?.status || lastError?.statusCode || '';
    console.error(`LLM API failed (${config.provider}): ${status} ${errMsg}`);
    return null;
  } catch (err) {
    console.error(`LLM API failed (${config.provider}):`, err.message);
    return null;
  }
}

function extractTranslation(responseText) {
  const match = responseText.match(/"translation"\s*:\s*"((?:\\.|[^"\\])*)"/);
  if (!match) return null;
  try {
    return JSON.parse(`"${match[1]}"`);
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
  } catch (e) {
    console.error('JSON parse failed:', e.message);
    console.error('Raw response:', responseText.substring(0, 500));

    // 降级：JSON 被截断时，尝试只提取 translation 字段
    const translationMatch = responseText.match(/"translation"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (translationMatch) {
      console.log('Partial parse: extracted translation only');
      return { translation: translationMatch[1], _partial: true };
    }

    return null;
  }
}

module.exports = {
  loadConfig,
  saveConfig,
  getConfig,
  isLLMEnabled,
  analyzeSentence,
  clearCache,
  getFromCache,
  getDefaultPrompt,
  getActivePrompt,
  saveCustomPrompt,
  resetPrompt,
  PROVIDER_DEFAULTS
};
