const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // 查词
  lookup: (text) => ipcRenderer.invoke('lookup', text),
  tokenLookup: (surface, base) => ipcRenderer.invoke('token-lookup', surface, base),
  dictionaries: (action, id) => ipcRenderer.invoke('dictionaries', action, id),
  openLookup: (data, settings) => ipcRenderer.send('open-lookup', data, settings),
  closePopup: () => ipcRenderer.invoke('close-popup'),
  onLookupResult: (callback) => {
    ipcRenderer.on('lookup-result', (event, data) => callback(data));
  },
  onLLMTranslation: (callback) => {
    ipcRenderer.on('llm-translation', (event, data) => callback(data));
  },
  onLicenseRequired: (callback) => {
    ipcRenderer.on('license-required', () => callback());
  },

  // LLM 相关
  llmAnalyze: (text, requestId) => ipcRenderer.invoke('llm-analyze', text, requestId),
  cancelAnalysis: () => ipcRenderer.send('cancel-analysis'),
  testConnection: config => ipcRenderer.invoke('llm-test', config),
  llmGetConfig: () => ipcRenderer.invoke('llm-get-config'),
  llmSaveConfig: (config) => ipcRenderer.invoke('llm-save-config', config),
  llmIsEnabled: () => ipcRenderer.invoke('llm-is-enabled'),
  llmClearCache: () => ipcRenderer.invoke('llm-clear-cache'),

  // 提示词相关
  promptGetDefault: (type) => ipcRenderer.invoke('prompt-get-default', type),
  promptGetActive: (type) => ipcRenderer.invoke('prompt-get-active', type),
  promptSave: (type, prompt) => ipcRenderer.invoke('prompt-save', type, prompt),
  promptReset: (type) => ipcRenderer.invoke('prompt-reset', type),

  // 应用设置
  getAppConfig: () => ipcRenderer.invoke('get-app-config'),
  compactMainWindow: (buttonRect) => ipcRenderer.invoke('compact-main-window', buttonRect),
  moveCompactWindow: (position) => ipcRenderer.send('move-compact-window', position),
  snapCompactWindow: () => ipcRenderer.send('snap-compact-window'),
  restoreMainWindow: () => ipcRenderer.invoke('restore-main-window'),
  onOpenSettings: (callback) => {
    ipcRenderer.on('open-settings', () => callback());
  },
  onCompactWindowEnter: (callback) => {
    ipcRenderer.on('compact-window-enter', (_, lang) => callback(lang));
  },
  onCompactWindowReady: (callback) => {
    ipcRenderer.on('compact-window-ready', () => callback());
  },
  onCompactWindowLeave: (callback) => {
    ipcRenderer.on('compact-window-leave', () => callback());
  },
  toggleAlwaysOnTop: () => ipcRenderer.invoke('toggle-always-on-top'),
  onAppConfigUpdated: (callback) => {
    ipcRenderer.on('app-config-updated', (event, config) => callback(config));
  },
  setHotkey: (hotkey) => ipcRenderer.invoke('set-hotkey', hotkey),
  saveAppConfig: (config) => ipcRenderer.invoke('save-app-config', config),

  // 授权
  licenseGetStatus: () => ipcRenderer.invoke('license-get-status'),
  licenseImport: () => ipcRenderer.invoke('license-import'),

  // 收藏/生词本
  favoritesGet: () => ipcRenderer.invoke('favorites-get'),
  favoritesAdd: (item) => ipcRenderer.invoke('favorites-add', item),
  favoritesRemove: (id) => ipcRenderer.invoke('favorites-remove', id),
  favoritesUpdateNote: (id, note) => ipcRenderer.invoke('favorites-update-note', id, note),
  favoritesCheck: (word) => ipcRenderer.invoke('favorites-check', word),
  favoritesClear: () => ipcRenderer.invoke('favorites-clear'),

  // 历史记录
  historyGet: () => ipcRenderer.invoke('history-get'),
  historyAdd: (text, mode) => ipcRenderer.invoke('history-add', text, mode),
  historyRemove: (id) => ipcRenderer.invoke('history-remove', id),
  historyClear: () => ipcRenderer.invoke('history-clear'),

  // 自动更新
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  onUpdateAvailable: (cb) => ipcRenderer.on('update-available', (_, info) => cb(info)),
  onUpdateNotAvailable: (cb) => ipcRenderer.on('update-not-available', () => cb()),
  onUpdateDownloadProgress: (cb) => ipcRenderer.on('update-download-progress', (_, p) => cb(p)),
  onUpdateDownloaded: (cb) => ipcRenderer.on('update-downloaded', (_, info) => cb(info)),
  onUpdateError: (cb) => ipcRenderer.on('update-error', (_, msg) => cb(msg)),

  // 应用信息
  getAppVersion: () => ipcRenderer.invoke('get-app-version')
});
