/**
 * 收藏/生词本模块
 */

const path = require('path');
const fs = require('fs');
const { getUserDataPath } = require('./paths');

const FAVORITES_PATH = getUserDataPath('favorites.json');

// 内存中的收藏列表
let favorites = [];

/**
 * 加载收藏
 */
function loadFavorites() {
  if (fs.existsSync(FAVORITES_PATH)) {
    try {
      const rows = JSON.parse(fs.readFileSync(FAVORITES_PATH, 'utf-8'));
      favorites = rows.filter(row => typeof row?.word === 'string').map(row => ({
        ...row,
        type: ['sentence', 'article'].includes(row.type) ? row.type : 'word',
        sentence: row.sentence || '',
        note: row.note || '',
        mastered: row.mastered === true
      }));
      console.log(`Favorites loaded: ${favorites.length} items`);
    } catch (e) {
      favorites = [];
    }
  }
  return favorites;
}

/**
 * 保存收藏
 */
function saveFavorites(next) {
  try {
    const dir = path.dirname(FAVORITES_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const staged = `${FAVORITES_PATH}.new`;
    fs.writeFileSync(staged, JSON.stringify(next, null, 2), 'utf-8');
    fs.renameSync(staged, FAVORITES_PATH);
    favorites = next;
    return { success: true };
  } catch (e) {
    console.error('Failed to save favorites:', e.message);
    return { success: false, message: 'save_failed' };
  }
}

/**
 * 获取所有收藏
 */
function getFavorites() {
  return favorites;
}

/**
 * 添加收藏
 * @param {Object} item - { word, reading, meaning, jlpt_level, pos, sentence, note, type }
 */
function addFavorite(item) {
  if (typeof item?.word !== 'string' || !item.word.trim()) {
    return { success: false, message: 'invalid_word' };
  }
  const exists = favorites.find(f => f.word === item.word);
  if (exists) {
    // 给旧收藏补充首次遇到的原句，保留备注和复习进度。
    if ((!exists.sentence || exists.sentence === exists.word) &&
        item.sentence && item.sentence !== item.word && exists.type === 'word') {
      return replaceFavorite(exists, { sentence: item.sentence });
    }
    return { success: false, message: 'already_exists' };
  }

  const newItem = {
    id: Math.max(Date.now(), (Number(favorites[0]?.id) || 0) + 1),
    word: item.word,
    type: ['sentence', 'article'].includes(item.type) ? item.type : 'word',
    sentence: item.sentence || '',
    mastered: false,
    reading: item.reading || '',
    meaning: item.meaning || '',
    jlpt_level: item.jlpt_level || null,
    pos: item.pos || '',
    note: item.note || '',
    createdAt: new Date().toISOString()
  };

  const result = saveFavorites([newItem, ...favorites]);
  return result.success ? { ...result, item: newItem } : result;
}

/**
 * 删除收藏
 */
function removeFavorite(id) {
  const index = favorites.findIndex(f => f.id === id);
  if (index === -1) {
    return { success: false, message: 'not_found' };
  }
  
  return saveFavorites(favorites.filter(f => f.id !== id));
}

function replaceFavorite(item, changes) {
  const updated = { ...item, ...changes };
  const result = saveFavorites(favorites.map(f => f === item ? updated : f));
  return result.success ? { ...result, item: updated } : result;
}

/**
 * 兼容旧版字符串备注；对象只允许修改备注和掌握状态。
 */
function updateFavoriteNote(id, note) {
  const item = favorites.find(f => f.id === id);
  if (!item) {
    return { success: false, message: 'not_found' };
  }
  
  if (typeof note === 'string') return replaceFavorite(item, { note });
  const changes = {};
  if (typeof note?.note === 'string') changes.note = note.note;
  if (typeof note?.mastered === 'boolean') changes.mastered = note.mastered;
  if (!Object.keys(changes).length) return { success: false, message: 'invalid_update' };
  return replaceFavorite(item, changes);
}

/**
 * 检查是否已收藏
 */
function isFavorite(word) {
  return favorites.some(f => f.word === word);
}

/**
 * 清空所有收藏
 */
function clearFavorites() {
  return saveFavorites([]);
}

module.exports = {
  loadFavorites,
  getFavorites,
  addFavorite,
  removeFavorite,
  updateFavoriteNote,
  isFavorite,
  clearFavorites
};
