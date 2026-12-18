const { app, BrowserWindow, globalShortcut, clipboard, ipcMain, Tray, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { lookupWord: lookupBuiltin, lookupGrammar } = require('./dictionary');
const { openDictionaries } = require('./dictionaries');
const { tokenize } = require('./tokenizer');
const { loadConfig, saveConfig, getConfig, isLLMEnabled, analyzeSentence, clearCache, testConnection, getDefaultPrompt, getActivePrompt, saveCustomPrompt, resetPrompt } = require('./llm');
const { loadFavorites, getFavorites, addFavorite, removeFavorite, updateFavoriteNote, isFavorite, clearFavorites } = require('./favorites');
const { loadHistory, getHistory, addHistory, removeHistory, clearHistory } = require('./history');
const { getUserDataPath, getResourcePath } = require('./paths');
const { initUpdater } = require('./updater');
const { getLicenseStatus, importLicenseFile } = require('./license');

let mainWindow = null;
let dictionaries;
let importer;
let popupWindow = null;
let compactWindow = null;
let compactWindowState = null;
let preloadedCompactWindow = null;
let compactWindowReady = null;
let tray = null;
let opacityAnimationId = 0;

// 应用设置 - 使用用户数据目录（打包后可写）
const APP_CONFIG_PATH = getUserDataPath('app-config.json');
let appConfig = { hotkey: 'Ctrl+Shift+J', showFurigana: true };

function loadAppConfig() {
  try {
    if (fs.existsSync(APP_CONFIG_PATH)) {
      appConfig = JSON.parse(fs.readFileSync(APP_CONFIG_PATH, 'utf-8'));
    }
  } catch (e) { /* 使用默认值 */ }
  return appConfig;
}

function saveAppConfig(newConfig) {
  appConfig = { ...appConfig, ...newConfig };
  const dir = path.dirname(APP_CONFIG_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(APP_CONFIG_PATH, JSON.stringify(appConfig, null, 2), 'utf-8');
  return appConfig;
}

function registerHotkey(hotkey) {
  // 先注销所有快捷键
  globalShortcut.unregisterAll();
  
  try {
    const success = globalShortcut.register(hotkey, () => {
      handleLookup();
    });
    if (success) {
      console.log(`Hotkey registered: ${hotkey}`);
      return true;
    }
  } catch (e) {
    console.error(`Hotkey registration failed: ${hotkey}`, e.message);
  }
  
  // 注册失败时回退到默认
  if (hotkey !== 'Ctrl+Shift+J') {
    globalShortcut.register('Ctrl+Shift+J', () => handleLookup());
    console.log('Fallback to default hotkey: Ctrl+Shift+J');
  }
  return false;
}

// 防止多实例
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  console.log('JLPT Lookup is already running. Activating the existing window.');
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    restoreMainWindow();
  });
}

function ui(zh, en, ja) {
  return appConfig.lang === 'en' ? en : appConfig.lang === 'ja' ? ja : zh;
}

function createAppMenu() {
  const { autoUpdater } = require('electron-updater');
  const { shell, dialog } = require('electron');

  const template = [
    {
      label: ui('文件', 'File', 'ファイル'),
      submenu: [
        {
          label: ui('显示主窗口', 'Show main window', 'メイン画面を表示'),
          click: () => restoreMainWindow()
        },
        { type: 'separator' },
        {
          label: ui('退出', 'Quit', '終了'),
          accelerator: 'Alt+F4',
          click: () => app.exit()
        }
      ]
    },
    {
      label: ui('编辑', 'Edit', '編集'),
      submenu: [
        { label: ui('撤销', 'Undo', '元に戻す'), accelerator: 'CmdOrCtrl+Z', role: 'undo' },
        { label: ui('重做', 'Redo', 'やり直す'), accelerator: 'CmdOrCtrl+Y', role: 'redo' },
        { type: 'separator' },
        { label: ui('剪切', 'Cut', '切り取り'), accelerator: 'CmdOrCtrl+X', role: 'cut' },
        { label: ui('复制', 'Copy', 'コピー'), accelerator: 'CmdOrCtrl+C', role: 'copy' },
        { label: ui('粘贴', 'Paste', '貼り付け'), accelerator: 'CmdOrCtrl+V', role: 'paste' },
        { label: ui('全选', 'Select all', 'すべて選択'), accelerator: 'CmdOrCtrl+A', role: 'selectAll' }
      ]
    },
    {
      label: ui('帮助', 'Help', 'ヘルプ'),
      submenu: [
        {
          label: ui('检查更新...', 'Check for updates…', '更新を確認…'),
          click: () => {
            if (!app.isPackaged) {
              dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: ui('检查更新', 'Updates', '更新'),
                message: ui('当前为开发版本，无法检查更新。', 'Updates unavailable in development.', '開発中は更新を確認できません。'),
                buttons: [ui('确定', 'OK', 'OK')]
              });
              return;
            }
            autoUpdater.checkForUpdates().catch(err => {
              dialog.showMessageBox(mainWindow, {
                type: 'error',
                title: ui('检查更新失败', 'Update check failed', '更新の確認に失敗しました'),
                message: err.message,
                buttons: [ui('确定', 'OK', 'OK')]
              });
            });
          }
        },
        { type: 'separator' },
        {
          label: ui('在 GitHub 上查看源码', 'View on GitHub', 'GitHub で表示'),
          click: () => shell.openExternal('https://github.com/yuanyuana1/jlpt-lookup')
        },
        {
          label: ui('反馈问题', 'Report issue', '問題を報告'),
          click: () => shell.openExternal('https://github.com/yuanyuana1/jlpt-lookup/issues')
        },
        { type: 'separator' },
        {
          label: ui('关于 JLPT Lookup', 'About JLPT Lookup', 'JLPT Lookup について'),
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: ui('关于 JLPT Lookup', 'About JLPT Lookup', 'JLPT Lookup について'),
              icon: path.join(__dirname, '../../assets/icon.png'),
              message: 'JLPT Lookup',
              detail: [
                `v${app.getVersion()}`,
                '',
                ui('日语划词查询工具', 'Japanese text lookup', '日本語検索ツール'),
                ui('支持 JLPT N5-N1 词汇查询、语法分析', 'JLPT N5–N1 vocabulary and grammar', 'JLPT N5～N1 の語彙・文法'),
                ui('AI 驱动的句子级深度解析', 'AI sentence analysis', 'AI による文の分析'),
                '',
                '© 2025 yuanyuana1'
              ].join('\n'),
              buttons: [ui('确定', 'OK', 'OK')]
            });
          }
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 520,
    height: 680,
    show: true,
    frame: true,
    resizable: true,
    alwaysOnTop: appConfig.mainAlwaysOnTop === true,
    title: 'JLPT Lookup',
    webPreferences: {
      preload: path.join(__dirname, '../renderer/preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.on('close', (event) => {
    // 点击关闭时隐藏到托盘而不是退出
    event.preventDefault();
    mainWindow.hide();
  });
  preloadCompactWindow().catch(error => {
    console.error('Failed to preload compact window:', error.message);
  });
}

function animateWindowOpacity(window, from, to, onComplete) {
  const animationId = ++opacityAnimationId;
  const duration = 130;
  const startTime = Date.now();
  window.setOpacity(from);

  function animate() {
    if (animationId !== opacityAnimationId || window.isDestroyed()) return;
    const progress = Math.min(1, (Date.now() - startTime) / duration);
    const easedProgress = progress * progress * (3 - 2 * progress);
    window.setOpacity(from + (to - from) * easedProgress);

    if (progress === 1) {
      if (onComplete) onComplete();
    } else {
      setTimeout(animate, 12);
    }
  }

  animate();
}

function preloadCompactWindow() {
  if (preloadedCompactWindow && !preloadedCompactWindow.isDestroyed()) return compactWindowReady;
  const bubble = new BrowserWindow({
    width: 72,
    height: 72,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, '../renderer/preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  preloadedCompactWindow = bubble;
  bubble.webContents.on('context-menu', () => {
    if (compactWindow !== bubble) return;
    const [lookup, settings, quit] = appConfig.lang === 'ja'
      ? ['クリップボードの内容を検索', '設定', '終了']
      : appConfig.lang === 'en'
        ? ['Look up clipboard', 'Settings', 'Quit']
        : ['查询剪贴板', '设置', '退出'];
    Menu.buildFromTemplate([
      { label: lookup, click: () => handleLookup() },
      { label: settings, click: () => {
        if (restoreMainWindow()) mainWindow.webContents.send('open-settings');
      } },
      { type: 'separator' },
      { label: quit, click: () => app.exit() }
    ]).popup({ window: bubble });
  });
  const reposition = () => {
    if (compactWindow === bubble) positionCompactWindow(bubble, compactWindowState);
  };
  screen.on('display-removed', reposition);
  screen.on('display-metrics-changed', reposition);
  compactWindowReady = new Promise((resolve, reject) => {
    bubble.once('ready-to-show', () => resolve(bubble));
    bubble.once('closed', () => reject(new Error('Compact window closed before it was ready')));
    bubble.loadFile(path.join(__dirname, '../renderer/compact.html')).catch(error => {
      reject(error);
      if (!bubble.isDestroyed()) bubble.destroy();
    });
  });
  bubble.on('closed', () => {
    screen.removeListener('display-removed', reposition);
    screen.removeListener('display-metrics-changed', reposition);
    if (preloadedCompactWindow === bubble) {
      preloadedCompactWindow = null;
      compactWindowReady = null;
    }
    if (compactWindow !== bubble) return;
    compactWindow = null;
    restoreMainWindow();
  });
  return compactWindowReady;
}

function positionCompactWindow(bubble, state, snap = false) {
  const { x, y, width, height } = bubble.getBounds();
  const saved = !snap && appConfig.compactPosition;
  const display = saved && Number.isFinite(saved.offsetY) && ['left', 'right'].includes(saved.edge)
    && screen.getAllDisplays().find(item => item.id === saved.displayId);
  const center = snap
    ? { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
    : { x: Math.round(state.bounds.x + state.anchorOffset.x), y: Math.round(state.bounds.y + state.anchorOffset.y) };
  const { id, workArea } = display || screen.getDisplayNearestPoint(center);
  const maxX = Math.max(0, workArea.width - width);
  const maxY = Math.max(0, workArea.height - height);
  const offsetY = Math.max(0, Math.min(maxY, display ? saved.offsetY : center.y - workArea.y - height / 2));
  const nearestEdge = center.x < workArea.x + workArea.width / 2 ? 'left' : 'right';
  const edge = display ? saved.edge : nearestEdge;
  let offsetX = Math.max(0, Math.min(maxX, center.x - workArea.x - width / 2));
  if (snap || display) offsetX = edge === 'left' ? 0 : maxX;
  bubble.setPosition(Math.round(workArea.x + offsetX), Math.round(workArea.y + offsetY));
  if (snap) {
    try {
      saveAppConfig({ compactPosition: { displayId: id, edge, offsetY } });
    } catch (error) {
      console.warn('Failed to save compact window position:', error.message);
    }
  }
}

async function compactMainWindow(buttonRect) {
  if (!mainWindow || mainWindow.isDestroyed() || compactWindowState) return false;
  if (!buttonRect || ![buttonRect.x, buttonRect.y, buttonRect.width, buttonRect.height].every(Number.isFinite)
    || buttonRect.width <= 0 || buttonRect.height <= 0) {
    console.warn('Invalid compact button bounds received');
    return false;
  }

  const windowBounds = mainWindow.getBounds();
  const contentBounds = mainWindow.getContentBounds();
  const anchorOffset = {
    x: contentBounds.x - windowBounds.x + buttonRect.x + buttonRect.width / 2,
    y: contentBounds.y - windowBounds.y + buttonRect.y + buttonRect.height / 2
  };
  const state = {
    bounds: windowBounds,
    anchorOffset,
    isMaximized: mainWindow.isMaximized(),
    isFullScreen: mainWindow.isFullScreen()
  };
  compactWindowState = state;
  let bubble;
  try {
    bubble = await preloadCompactWindow();
  } catch (error) {
    if (compactWindowState === state) compactWindowState = null;
    console.error('Failed to prepare compact window:', error.message);
    throw error;
  }
  if (compactWindowState !== state || !mainWindow || mainWindow.isDestroyed()) return false;

  compactWindow = bubble;
  positionCompactWindow(bubble, state);
  bubble.showInactive();
  bubble.webContents.send('compact-window-enter', appConfig.lang || 'zh');
  animateWindowOpacity(mainWindow, 1, 0, () => {
    if (compactWindow !== bubble) return;
    mainWindow.hide();
    mainWindow.setOpacity(1);
    bubble.webContents.send('compact-window-ready');
  });
  return true;
}

function restoreMainWindow() {
  const bubble = compactWindow;
  compactWindow = null;

  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (bubble && !bubble.isDestroyed()) {
    const state = compactWindowState;
    if (state && !state.isMaximized && !state.isFullScreen) {
      const bubbleBounds = bubble.getBounds();
      const center = {
        x: bubbleBounds.x + bubbleBounds.width / 2,
        y: bubbleBounds.y + bubbleBounds.height / 2
      };
      const workArea = screen.getDisplayNearestPoint(center).workArea;
      const maxX = workArea.x + Math.max(0, workArea.width - state.bounds.width);
      const maxY = workArea.y + Math.max(0, workArea.height - state.bounds.height);
      const x = Math.max(workArea.x, Math.min(center.x - state.anchorOffset.x, maxX));
      const y = Math.max(workArea.y, Math.min(center.y - state.anchorOffset.y, maxY));
      mainWindow.setBounds({ ...state.bounds, x: Math.round(x), y: Math.round(y) });
    }

    mainWindow.setOpacity(0);
    mainWindow.show();
    mainWindow.focus();
    bubble.webContents.send('compact-window-leave');
    animateWindowOpacity(mainWindow, 0, 1, () => {
      mainWindow.setOpacity(1);
      if (!bubble.isDestroyed()) bubble.hide();
      compactWindowState = null;
    });
    return true;
  }

  ++opacityAnimationId;
  if (preloadedCompactWindow && !preloadedCompactWindow.isDestroyed()) preloadedCompactWindow.hide();
  compactWindowState = null;
  mainWindow.setOpacity(1);
  mainWindow.show();
  mainWindow.focus();
  return true;
}

// 弹窗管理：单例预加载模式
let popupReady = false;

function preloadPopup() {
  if (popupWindow && !popupWindow.isDestroyed()) return;
  popupWindow = new BrowserWindow({
    width: 480,
    height: 450,
    show: false,
    frame: false,
    alwaysOnTop: appConfig.popupAlwaysOnTop !== false,
    resizable: true,
    skipTaskbar: true,
    transparent: false,
    minWidth: 300,
    minHeight: 200,
    webPreferences: {
      preload: path.join(__dirname, '../renderer/preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  popupReady = false;
  popupWindow.loadFile(path.join(__dirname, '../renderer/popup.html'));
  popupWindow.webContents.once('did-finish-load', () => {
    popupReady = true;
  });
  popupWindow.on('closed', () => {
    popupWindow = null;
    popupReady = false;
    setTimeout(preloadPopup, 200);
  });
}

function hidePopup() {
  if (!popupWindow || popupWindow.isDestroyed()) return;
  ++popupSequence;
  cancelAnalysis(popupWindow.webContents);
  popupWindow.hide();
  popupReady = false;
  popupWindow.loadFile(path.join(__dirname, '../renderer/popup.html'));
  popupWindow.webContents.once('did-finish-load', () => {
    popupReady = true;
  });
}

function createTray() {
  // 使用简单的图标（后续可替换为自定义图标）
  tray = new Tray(path.join(__dirname, '../../assets/icon.png'));
  updateTrayMenu();
  tray.on('double-click', () => restoreMainWindow());
}

function updateTrayMenu() {
  const contextMenu = Menu.buildFromTemplate([
    { label: ui('显示主窗口', 'Show main window', 'メイン画面を表示'), click: () => restoreMainWindow() },
    { label: ui('退出', 'Quit', '終了'), click: () => { app.exit(); } }
  ]);

  tray.setToolTip(ui('JLPT Lookup - 日语划词查询', 'JLPT Lookup', 'JLPT Lookup - 日本語検索'));
  tray.setContextMenu(contextMenu);
}

let popupSequence = 0;

// 处理划词查询
async function handleLookup() {
  if (!getLicenseStatus().valid) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      restoreMainWindow();
      mainWindow.webContents.send('license-required');
    }
    return;
  }

  const text = clipboard.readText().trim();
  
  if (!text || text.length === 0) return;
  if (!isJapanese(text)) return;

  const sequence = ++popupSequence;
  if (popupWindow) cancelAnalysis(popupWindow.webContents);
  try {
    const data = await lookupText(text);
    if (sequence !== popupSequence) return;

    const showPopup = () => {
      if (sequence !== popupSequence || !popupWindow || popupWindow.isDestroyed()) return;

      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      const [winW, winH] = popupWindow.getSize();
      const x = area.x + Math.round((area.width - winW) / 2);
      const y = area.y + Math.round((area.height - winH) / 2);
      popupWindow.setPosition(x, y);

      popupWindow.removeAllListeners('blur');
      let canClose = false;
      setTimeout(() => { canClose = true; }, 500);
      popupWindow.on('blur', () => {
        if (canClose) hidePopup();
      });

      popupWindow.webContents.send('lookup-result', data);
      popupWindow.show();
    };

    if (popupReady) {
      showPopup();
    } else {
      if (!popupWindow || popupWindow.isDestroyed()) preloadPopup();
      popupWindow.webContents.once('did-finish-load', () => {
        popupReady = true;
        showPopup();
      });
    }
  } catch (err) {
    console.error('Lookup error:', err);
  }
}

// 检测是否包含日文
function isJapanese(text) {
  // 平假名、片假名、汉字范围
  return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FAF]/.test(text);
}

if (gotTheLock) app.whenReady().then(async () => {
  // 初始化分词器
  const { initTokenizer } = require('./tokenizer');
  await initTokenizer();

  // 初始化词典
  const { initDictionary } = require('./dictionary');
  await initDictionary();
  dictionaries = openDictionaries(getUserDataPath('dictionaries.sqlite'), getResourcePath('data', 'wiktionary-ja-zh.db'));

  // loadConfig 同时加载 AI 缓存。
  loadConfig();

  // 加载收藏
  loadFavorites();

  // 加载历史
  loadHistory();

  // 加载应用配置并注册快捷键
  loadAppConfig();

  createMainWindow();
  createTray();
  createAppMenu();

  registerHotkey(appConfig.hotkey);

  // 预加载弹窗，避免首次触发快捷键时等待页面加载
  preloadPopup();

  console.log(`JLPT Lookup started. Use ${appConfig.hotkey} to look up selected Japanese text.`);

  // 初始化自动更新
  initUpdater(mainWindow);
}).catch(error => {
  console.error('JLPT Lookup startup failed:', error);
  app.exit(1);
});

app.on('will-quit', () => {
  importer?.kill();
  dictionaries?.close();
  globalShortcut.unregisterAll();
});

ipcMain.handle('dictionaries', async (event, action, id) => {
  if (event.sender !== mainWindow?.webContents) throw new Error('Main window only');
  if (action === 'list') return dictionaries.list();
  if (action === 'cancel') {
    importer?.cancel();
    return;
  }
  if (importer) throw new Error('Dictionary import in progress');
  if (action !== 'import') {
    dictionaries.change(action, id);
    return dictionaries.list();
  }
  const { dialog, utilityProcess } = require('electron');
  const selection = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'], filters: [{ name: 'CSV / JSON / Yomitan', extensions: ['csv', 'json', 'zip'] }]
  });
  if (selection.canceled) return dictionaries.list();
  const file = selection.filePaths[0];
  if (importer) throw new Error('Dictionary import in progress');
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(path.join(__dirname, 'import-dictionary.js'));
    let cancelled = false;
    importer = {
      kill: () => child.kill(),
      cancel: () => { cancelled = true; child.kill(); }
    };
    let result;
    child.on('message', message => {
      result = message;
      child.kill();
    });
    child.once('exit', code => {
      importer = null;
      if (!result?.count && !cancelled) reject(new Error(result?.error || `Dictionary import stopped (${code})`));
      else resolve(dictionaries.list());
    });
    child.postMessage({ database: getUserDataPath('dictionaries.sqlite'), file });
  });
});

function lookupWord(surface, base, lang) {
  return dictionaries.lookup(surface, base, lookupBuiltin(surface, base, lang), lang);
}

// IPC 处理
ipcMain.handle('lookup', async (event, text) => {
  if (!getLicenseStatus().valid) return { error: 'LICENSE_REQUIRED' };
  if (!text || !isJapanese(text)) return null;
  return lookupText(text);
});

function queryMode() {
  return isLLMEnabled() ? appConfig.queryMode || 'deep' : 'local';
}

async function lookupText(text) {
  const lang = appConfig.lang || 'zh';
  const paragraphTexts = text.split(/\r?\n/).map(paragraph => paragraph.trim()).filter(Boolean);
  const paragraphs = await Promise.all(paragraphTexts.map(async paragraph => ({
    tokens: await tokenize(paragraph)
  })));
  const tokens = paragraphs.flatMap(paragraph => paragraph.tokens);
  
  // 判断是单词模式还是句子模式
  const contentTokens = tokens.filter(t => 
    t.pos !== '助詞' && t.pos !== '記号' && t.surface_form.trim()
  );
  const exact = paragraphs.length === 1 && tokens.length > 1 && queryMode() !== 'quick'
    && dictionaries.hasWord(text.trim());
  const isSentence = !exact && (paragraphs.length > 1 || contentTokens.length >= 3 || text.length >= 6
    || (queryMode() === 'quick' && contentTokens.length > 0));
  if (appConfig.saveHistory !== false) addHistory(text, isSentence ? 'sentence' : 'word');

  if (!isSentence) {
    // === 单词模式：纯本地查询，毫秒级 ===
    const results = exact ? [lookupWord(text.trim(), text.trim(), lang)] : [];
    for (const token of exact ? [] : tokens) {
      const entry = lookupWord(token.surface_form, token.basic_form, lang);
      if (entry) {
        results.push({
          ...entry,
          surface: token.surface_form,
          reading: entry.reading || token.reading,
          pos: entry.pos || token.pos
        });
      }
    }
    const grammarResults = lookupGrammar(text);
    return { mode: 'word', originalText: text, tokens, results, grammarResults, llmAnalysis: null };
  } else {
    // === 句子模式：先返回本地结果，不等 LLM ===
    const results = [];
    for (const token of tokens) {
      if (token.pos === '助詞' || token.pos === '記号' || token.pos === '助動詞') continue;
      const entry = lookupWord(token.surface_form, token.basic_form, lang);
      if (entry) {
        results.push({
          ...entry,
          surface: token.surface_form,
          reading: entry.reading || token.reading,
          pos: entry.pos || token.pos
        });
      }
    }
    return { mode: 'sentence', originalText: text, paragraphs, tokens, results, llmAnalysis: null, llmPending: queryMode() !== 'local' };
  }
}

ipcMain.handle('token-lookup', (event, surface, base) => {
  if (!getLicenseStatus().valid) return { error: 'LICENSE_REQUIRED' };
  return lookupWord(surface, base && base !== '*' ? base : surface, appConfig.lang);
});

ipcMain.on('open-lookup', (event, data, settings) => {
  if (event.sender !== popupWindow?.webContents) return;
  popupWindow.removeAllListeners('blur');
  hidePopup();
  restoreMainWindow();
  if (settings) mainWindow.webContents.send('open-settings');
  else mainWindow.webContents.send('lookup-result', data);
});

ipcMain.handle('close-popup', () => {
  hidePopup();
});

// LLM 相关 IPC
const analyses = new Map();
function cancelAnalysis(sender) {
  analyses.get(sender)?.abort();
  analyses.delete(sender);
}

ipcMain.on('cancel-analysis', event => cancelAnalysis(event.sender));
ipcMain.handle('llm-test', (event, config) => {
  if (!getLicenseStatus().valid) return { error: 'LICENSE_REQUIRED' };
  return testConnection(config);
});
ipcMain.handle('llm-analyze', async ({ sender }, text, requestId) => {
  cancelAnalysis(sender);
  if (!getLicenseStatus().valid) return { error: 'LICENSE_REQUIRED' };
  const mode = queryMode();
  if (mode === 'local' || !text || !isJapanese(text)) return { error: 'DISABLED' };
  const controller = new AbortController();
  analyses.set(sender, controller);
  const options = {
    mode, target: appConfig.translationTarget || 'zh',
    cache: appConfig.saveCache !== false, signal: controller.signal
  };
  try {
    const result = await analyzeSentence(text, translation => {
      if (!sender.isDestroyed() && analyses.get(sender) === controller) {
        sender.send('llm-translation', { requestId, translation });
      }
    }, options);
    return controller.signal.aborted ? { error: 'CANCELLED' } : result;
  } finally {
    if (analyses.get(sender) === controller) analyses.delete(sender);
  }
});

ipcMain.handle('license-get-status', () => {
  return getLicenseStatus();
});

ipcMain.handle('license-import', async () => {
  const { dialog } = require('electron');
  const result = await dialog.showOpenDialog(mainWindow, {
    title: ui('导入授权文件', 'Import license', 'ライセンスを読み込む'),
    properties: ['openFile'],
    filters: [{ name: 'JLPT Lookup 授权文件', extensions: ['jlptlicense'] }]
  });
  if (result.canceled || result.filePaths.length === 0) return getLicenseStatus();
  return importLicenseFile(result.filePaths[0]);
});

ipcMain.handle('llm-get-config', () => {
  return getConfig();
});

ipcMain.handle('llm-save-config', (event, newConfig) => {
  for (const sender of analyses.keys()) cancelAnalysis(sender);
  return saveConfig(newConfig);
});

ipcMain.handle('llm-is-enabled', () => {
  return isLLMEnabled();
});

// 快捷键相关 IPC
ipcMain.handle('get-app-config', () => {
  return appConfig;
});

ipcMain.handle('compact-main-window', (event, buttonRect) => {
  if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) return false;
  return compactMainWindow(buttonRect);
});

ipcMain.on('move-compact-window', (event, position) => {
  if (!compactWindow || compactWindow.isDestroyed()
    || BrowserWindow.fromWebContents(event.sender) !== compactWindow) return;
  if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
    console.warn('Invalid compact window position received');
    return;
  }
  compactWindow.setPosition(Math.round(position.x), Math.round(position.y));
});

ipcMain.on('snap-compact-window', event => {
  if (!compactWindow || compactWindow.isDestroyed()
    || BrowserWindow.fromWebContents(event.sender) !== compactWindow) return;
  positionCompactWindow(compactWindow, compactWindowState, true);
});

ipcMain.handle('restore-main-window', event => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (senderWindow !== compactWindow && senderWindow !== mainWindow) return false;
  return restoreMainWindow();
});

ipcMain.handle('toggle-always-on-top', (event) => {
  const targetWindow = BrowserWindow.fromWebContents(event.sender);
  if (!targetWindow || targetWindow.isDestroyed()) return false;

  const alwaysOnTop = !targetWindow.isAlwaysOnTop();
  targetWindow.setAlwaysOnTop(alwaysOnTop);
  const key = targetWindow === popupWindow ? 'popupAlwaysOnTop' : 'mainAlwaysOnTop';
  saveAppConfig({ [key]: alwaysOnTop });
  return alwaysOnTop;
});

ipcMain.handle('set-hotkey', (event, hotkey) => {
  const success = registerHotkey(hotkey);
  if (success) {
    saveAppConfig({ hotkey });
    return { success: true, hotkey };
  }
  return { success: false, hotkey: appConfig.hotkey, error: '快捷键注册失败，可能与其他程序冲突' };
});

ipcMain.handle('save-app-config', (event, config) => {
  if (['queryMode', 'translationTarget', 'saveCache'].some(key => key in config && config[key] !== appConfig[key])) {
    for (const sender of analyses.keys()) cancelAnalysis(sender);
  }
  const languageChanged = config.lang && config.lang !== appConfig.lang;
  const updatedConfig = saveAppConfig(config);
  if (languageChanged) {
    createAppMenu();
    updateTrayMenu();
  }
  for (const targetWindow of [mainWindow, popupWindow]) {
    if (targetWindow && !targetWindow.isDestroyed()) {
      targetWindow.webContents.send('app-config-updated', updatedConfig);
    }
  }
  return updatedConfig;
});

ipcMain.handle('llm-clear-cache', () => {
  clearCache();
  return { success: true };
});

// 提示词相关 IPC
ipcMain.handle('prompt-get-default', (event, type) => {
  return getDefaultPrompt(type);
});

ipcMain.handle('prompt-get-active', (event, type) => {
  return getActivePrompt(type);
});

ipcMain.handle('prompt-save', (event, type, prompt) => {
  return saveCustomPrompt(type, prompt);
});

ipcMain.handle('prompt-reset', (event, type) => {
  return resetPrompt(type);
});

ipcMain.handle('get-app-version', () => {
  return app.getVersion();
});

// 收藏相关 IPC
ipcMain.handle('favorites-get', () => {
  return getFavorites();
});

ipcMain.handle('favorites-add', (event, item) => {
  return addFavorite(item);
});

ipcMain.handle('favorites-remove', (event, id) => {
  return removeFavorite(id);
});

ipcMain.handle('favorites-update-note', (event, id, note) => {
  return updateFavoriteNote(id, note);
});

ipcMain.handle('favorites-check', (event, word) => {
  return isFavorite(word);
});

ipcMain.handle('favorites-clear', () => {
  return clearFavorites();
});

// 历史记录相关 IPC
ipcMain.handle('history-get', () => {
  return getHistory();
});

ipcMain.handle('history-add', (event, text, mode) => {
  if (appConfig.saveHistory === false) return { success: false, reason: 'disabled' };
  return addHistory(text, mode);
});

ipcMain.handle('history-remove', (event, id) => {
  return removeHistory(id);
});

ipcMain.handle('history-clear', () => {
  return clearHistory();
});
