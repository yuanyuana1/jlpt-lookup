const electron = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jlpt-startup-'));
  try {
    const child = spawnSync(electron, [__filename, `--user-data-dir=${profile}`], { stdio: 'inherit' });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    fs.rmSync(profile, { recursive: true, maxRetries: 5 });
  }
  return;
}

const { app } = electron;
const profile = app.commandLine.getSwitchValue('user-data-dir');
if (!profile) throw new Error('Run with node scripts\\test-startup.js');
require('../src/main/paths').getUserDataPath = (...parts) => path.join(profile, ...parts);

function fail(error) {
  console.error(error);
  app.exit(1);
}

process.on('unhandledRejection', fail);
const pending = new Set(['index.html', 'popup.html', 'compact.html']);
setTimeout(() => fail(new Error(`Startup timeout: ${[...pending].join(', ')}`)), 30000);
function ready(page) {
  pending.delete(page);
  if (!pending.size) {
    const main = electron.BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/index.html'));
    main.hide();
    app.emit('second-instance', {}, [], process.cwd(), {});
    if (!main.isVisible()) return fail(new Error('Second launch did not restore the main window'));
    console.log('Main controls, popup, compact window and second launch ready');
    app.exit(0);
  }
}
app.on('browser-window-created', (_, win) => {
  if (win.isVisible()) win.hide();
  win.once('ready-to-show', () => {
    if (win.webContents.getURL().endsWith('/compact.html')) ready('compact.html');
  });
  win.webContents.on('did-fail-load', (_, code, reason) => fail(new Error(`${code}: ${reason}`)));
  win.webContents.once('did-finish-load', async () => {
    if (win.webContents.getURL().endsWith('/popup.html')) {
      await win.webContents.executeJavaScript(`(() => {
        applyPopupAppearance({theme: 'dark', fontSize: 18});
        displayLookup({mode: 'sentence', originalText: '確認する', tokens: [{surface_form:'確認', reading:'かくにん'}],
          results: [], llmAnalysis: {translation:'核实'}});
        const panel = document.querySelector('.translation-panel');
        if (!panel?.textContent.includes('核实') || panel.scrollWidth > panel.clientWidth ||
            document.body.getBoundingClientRect().height > innerHeight + 1) throw new Error('Popup layout failed');
      })()`);
      return ready('popup.html');
    }
    if (!win.webContents.getURL().endsWith('/index.html')) return;
    await win.webContents.executeJavaScript(`new Promise(resolve => {
      const check = () => {
        if (window.api && document.querySelector('#queryMode:enabled') &&
            document.querySelector('#searchBtn').textContent) resolve(true);
        else setTimeout(check, 50);
      };
      check();
    })`);
    const file = path.join(profile, 'sample.csv');
    fs.writeFileSync(file, 'word,reading,meaning\n確認,かくにん,"核实,检查"\n');
    electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    await win.webContents.executeJavaScript(`(async () => {
      const panel = document.querySelector('#dictPanel');
      if (!document.querySelector('#queryMode input[value="local"]:checked')) throw new Error('Local mode not selected');
      for (const tab of document.querySelectorAll('.settings-nav button')) {
        tab.click();
        const visible = document.querySelectorAll('.settings-pages > section:not([hidden])');
        if (visible.length !== 1 || visible[0].id !== tab.dataset.page) throw new Error('Settings navigation failed');
      }
      document.querySelector('[data-page="dictionaries"]').click();
      if (!panel.open) throw new Error('Dictionary settings not expanded');
      await new Promise(resolve => setTimeout(resolve, 50));
      const button = panel.querySelector('[data-dict="import"]');
      while (button.disabled) await new Promise(resolve => setTimeout(resolve, 30));
      if (!button.textContent) throw new Error('Missing dictionary controls');
      button.click();
      while (button.disabled) await new Promise(resolve => setTimeout(resolve, 30));
      const checkbox = panel.querySelector('[data-dict="toggle"]');
      if (!checkbox?.checked) throw new Error('Import failed: ' + document.querySelector('#dictStatus').textContent);
      checkbox.click();
      while (button.disabled) await new Promise(resolve => setTimeout(resolve, 30));
      const [row] = await window.api.dictionaries('list');
      if (row.count !== 1 || row.enabled) throw new Error('Dictionary toggle failed');
    })()`);
    ready('index.html');
  });
});
require('../src/main/main');
