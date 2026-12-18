const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const listeners = new Map();
const moves = [];
let restores = 0;
let snaps = 0;
const classes = new Set();
let enterCompactWindow;
const bubble = {
  addEventListener: (name, callback) => listeners.set(name, callback),
  setPointerCapture: () => {}
};
const html = fs.readFileSync(path.join(__dirname, '../src/renderer/compact.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
vm.runInNewContext(script, {
  document: {
    documentElement: {},
    getElementById: () => bubble,
    body: {
      classList: {
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name))
      }
    }
  },
  window: {
    screenX: 100,
    screenY: 200,
    api: {
      onCompactWindowEnter: callback => { enterCompactWindow = callback; },
      onCompactWindowReady: () => {},
      onCompactWindowLeave: () => {},
      moveCompactWindow: position => moves.push(position),
      snapCompactWindow: () => snaps++,
      restoreMainWindow: () => restores++
    }
  }
});

function emit(type, fields = {}) {
  listeners.get(type)({ type, button: 0, pointerId: 1, screenX: 120, screenY: 220, detail: 1, ...fields });
}

emit('pointerdown');
emit('pointermove', { screenX: 122 });
assert.equal(moves.length, 0);
emit('pointerup');
emit('click');
assert.equal(restores, 1);
assert.equal(snaps, 0);

emit('pointerdown');
emit('pointermove', { screenX: 150, screenY: 240 });
assert.equal(moves.at(-1).x, 130);
assert.equal(moves.at(-1).y, 220);
emit('pointermove', { screenX: 160, screenY: 245 });
assert.equal(moves.at(-1).x, 140);
assert.equal(moves.at(-1).y, 225);
assert.equal(snaps, 0);
emit('pointerup');
emit('lostpointercapture');
assert.equal(snaps, 1);
emit('click');
assert.equal(restores, 1);

emit('pointerdown');
emit('pointerup');
emit('click');
assert.equal(restores, 2);

emit('pointerdown');
emit('pointercancel');
assert.equal(snaps, 1);
emit('click');
assert.equal(restores, 2);
emit('click', { detail: 0 });
assert.equal(restores, 3);

classes.add('leaving');
classes.add('interactive');
enterCompactWindow('en');
assert.match(bubble.title, /right-click/);
assert.equal(classes.has('leaving'), false);
assert.equal(classes.has('interactive'), false);
assert.equal(classes.has('entering'), true);
emit('click');
assert.equal(restores, 4);

const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
const handler = main.match(/ipcMain\.on\('move-compact-window',[\s\S]*?\n\}\);/)[0];
let moveWindow;
const sender = {};
const positions = [];
let warnings = 0;
const window = { isDestroyed: () => false, setPosition: (...position) => positions.push(position) };
vm.runInNewContext(handler, {
  ipcMain: { on: (name, callback) => { moveWindow = callback; } },
  compactWindow: window,
  BrowserWindow: { fromWebContents: source => source === sender ? window : null },
  console: { warn: () => warnings++ }
});
moveWindow({ sender }, { x: -30.5, y: 99.7 });
assert.deepEqual(positions, [[-30, 100]]);
moveWindow({ sender: {} }, { x: 0, y: 0 });
moveWindow({ sender }, { x: NaN, y: 0 });
assert.equal(positions.length, 1);
assert.equal(warnings, 1);

async function testWindowReuse() {
  let created = 0;
  let loads = 0;
  let hidden = false;
  let bounds = { x: 100, y: 100, width: 520, height: 680 };
  const animations = [];
  class CompactWindow extends EventEmitter {
    constructor() {
      super();
      created++;
      this.webContents = new EventEmitter();
      this.webContents.send = () => {};
      this.bounds = { width: 72, height: 72, x: 0, y: 0 };
    }
    isDestroyed() { return false; }
    loadFile() {
      loads++;
      return Promise.resolve().then(() => this.emit('ready-to-show'));
    }
    setPosition(x, y) { Object.assign(this.bounds, { x, y }); }
    getBounds() { return this.bounds; }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
    static fromWebContents(sender) { return sender === prepared.webContents ? prepared : null; }
  }
  const primary = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
  const secondary = { id: 2, workArea: { x: -1280, y: -120, width: 1280, height: 960 } };
  const displays = [primary, secondary];
  const screen = Object.assign(new EventEmitter(), {
    getDisplayNearestPoint: point => point.x < 0 && displays.length > 1 ? secondary : primary,
    getAllDisplays: () => displays
  });
  let snap, menu, opened, saved;
  let lookups = 0;
  let exits = 0;
  const appConfig = { lang: 'ja' };
  const context = vm.createContext({
    screen,
    appConfig,
    saveAppConfig: update => { saved = Object.assign(appConfig, update).compactPosition; },
    ipcMain: { on: (_, callback) => { snap = callback; } },
    Menu: { buildFromTemplate: items => ({ popup: () => { menu = items; } }) },
    handleLookup: () => lookups++,
    app: { exit: () => exits++ },
    BrowserWindow: CompactWindow,
    mainWindow: {
      webContents: { send: name => { opened = name; } },
      isDestroyed: () => false,
      getBounds: () => bounds,
      getContentBounds: () => ({ ...bounds, y: bounds.y + 50 }),
      isMaximized: () => false,
      isFullScreen: () => false,
      hide: () => { hidden = true; },
      show: () => { hidden = false; },
      focus: () => {},
      setOpacity: () => {},
      setBounds: updated => { bounds = updated; }
    },
    compactWindow: null,
    compactWindowState: null,
    preloadedCompactWindow: null,
    compactWindowReady: null,
    opacityAnimationId: 0,
    animateWindowOpacity: (target, from, to, done) => animations.push(done),
    path,
    __dirname: path.join(__dirname, '../src/main'),
    console
  });
  const lifecycle = main.slice(main.indexOf('function preloadCompactWindow()'), main.indexOf('// 弹窗管理'));
  vm.runInContext(lifecycle, context);
  vm.runInContext(main.match(/ipcMain\.on\('snap-compact-window',[\s\S]*?\n\}\);/)[0], context);
  const prepared = await context.preloadCompactWindow();
  const event = { sender: prepared.webContents };
  const rect = { x: 430, y: 10, width: 24, height: 24 };
  assert.equal(await context.compactMainWindow(rect), true);
  assert.equal(created, 1);
  assert.equal(loads, 1);
  assert.equal(prepared.visible, true);
  assert.deepEqual([prepared.bounds.x, prepared.bounds.y], [506, 136]);
  animations.shift()();
  assert.equal(hidden, true);

  prepared.setPosition(prepared.bounds.x + 100, prepared.bounds.y + 20);
  context.restoreMainWindow();
  animations.shift()();
  assert.equal(hidden, false);
  assert.equal(prepared.visible, false);
  assert.equal(bounds.x, 200);
  assert.equal(bounds.y, 120);

  assert.equal(await context.compactMainWindow(rect), true);
  assert.equal(created, 1, 'Repeated collapse must reuse the preloaded window');
  assert.equal(loads, 1, 'Repeated collapse must not reload the page');
  animations.shift()();
  prepared.setPosition(-1100, -140);
  snap({ sender: {} });
  assert.equal(saved, undefined);
  snap(event);
  assert.deepEqual([prepared.bounds.x, prepared.bounds.y], [-1280, -120]);
  prepared.setPosition(-220, 790);
  snap(event);
  assert.deepEqual([prepared.bounds.x, prepared.bounds.y], [-72, 768]);
  assert.deepEqual({ ...saved }, { displayId: 2, edge: 'right', offsetY: 888 });
  prepared.webContents.emit('context-menu');
  assert.equal(menu[1].label, '設定');
  menu[0].click();
  assert.equal(lookups, 1);
  menu[1].click();
  assert.equal(opened, 'open-settings');
  assert.equal(hidden, false);
  animations.shift()();
  assert.equal(bounds.x, -520);
  assert.equal(bounds.y, 160);
  prepared.setPosition(0, 0);
  await context.compactMainWindow(rect);
  animations.shift()();
  assert.deepEqual([prepared.bounds.x, prepared.bounds.y], [-72, 768]);
  secondary.workArea.height = 800;
  screen.emit('display-metrics-changed');
  assert.equal(prepared.bounds.y, 608);
  displays.pop();
  screen.emit('display-removed');
  assert.equal(prepared.bounds.x, 0);
  appConfig.lang = 'en';
  prepared.webContents.emit('context-menu');
  assert.equal(menu[3].label, 'Quit');
  menu[3].click();
  assert.equal(exits, 1);
  context.restoreMainWindow();
  animations.shift()();

  const pending = context.compactMainWindow(rect);
  context.restoreMainWindow();
  assert.equal(await pending, false);
  assert.equal(hidden, false);
  assert.equal(prepared.visible, false);
}

testWindowReuse().then(() => {
  console.log('Compact drag, click, IPC, docking, display changes, menu and preload checks passed.');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
