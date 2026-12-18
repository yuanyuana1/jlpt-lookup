/**
 * 查询历史记录模块
 */

const path = require('path');
const fs = require('fs');
const { getUserDataPath } = require('./paths');

const HISTORY_PATH = getUserDataPath('history.json');
const MAX_HISTORY = 100;

let history = [];

function classify(text, mode) {
  if (mode === 'article') return mode;
  const content = text.trim();
  if (/\n|[。！？!?]+[」』）”]*\s*[^。！？!?」』）”\s]/u.test(content)) return 'article';
  if (mode === 'sentence' || /[。！？!?]/u.test(content)) return 'sentence';
  return 'word';
}

/**
 * 加载历史
 */
function loadHistory() {
  if (fs.existsSync(HISTORY_PATH)) {
    try {
      const rows = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
      history = rows.filter(row => typeof row?.text === 'string').map(row => ({
        ...row, mode: classify(row.text, row.mode)
      }));
      console.log(`History loaded: ${history.length} items`);
    } catch (e) {
      history = [];
    }
  }
  return history;
}

/**
 * 保存历史
 */
function saveHistory(next) {
  try {
    const dir = path.dirname(HISTORY_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const staged = `${HISTORY_PATH}.new`;
    fs.writeFileSync(staged, JSON.stringify(next), 'utf-8');
    fs.renameSync(staged, HISTORY_PATH);
    history = next;
    return { success: true };
  } catch (e) {
    console.error('Failed to save history:', e.message);
    return { success: false, message: 'save_failed' };
  }
}

/**
 * 获取历史
 */
function getHistory() {
  return history;
}

/**
 * 添加历史记录
 */
function addHistory(text, mode) {
  if (typeof text !== 'string' || !text.trim()) return { success: false };
  const entry = {
    id: Math.max(Date.now(), (Number(history[0]?.id) || 0) + 1),
    text,
    mode: classify(text, mode),
    createdAt: new Date().toISOString()
  };
  return saveHistory([entry, ...history.filter(h => h.text !== text)].slice(0, MAX_HISTORY));
}

/**
 * 删除单条历史
 */
function removeHistory(id) {
  const index = history.findIndex(h => h.id === id);
  if (index !== -1) {
    return saveHistory(history.filter(h => h.id !== id));
  }
  return { success: false };
}

/**
 * 清空历史
 */
function clearHistory() {
  return saveHistory([]);
}

module.exports = {
  loadHistory,
  getHistory,
  addHistory,
  removeHistory,
  clearHistory
};
