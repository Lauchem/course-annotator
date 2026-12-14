const { app, BrowserWindow, ipcMain, screen, dialog, Tray, Menu, globalShortcut, nativeImage, desktopCapturer } = require('electron');
const path = require('path');
const fs = require('fs');

// 显示名称统一为“网课标注”，但内部名称保持不变，确保老用户的配置路径不丢失
app.setName('chaoge-annotator');
const TOOLBAR_H = 58;  // 锁定控制条高度，避免反复 setBounds 导致高度累积变大

let panelWindow = null;    // 透明画板（只负责书写）
let toolbarWindow = null;  // 控制条（层级永远最高）
let miniWindow = null;     // 悬浮小图标（最小化/隐藏后显示）
let settingsWindow = null; // 设置窗口
let tray = null;
let annotating = false;
let adjustMode = false;
let frozen = false;       // 是否已定格（画面被截取为静态背景）
let canAdjust = false;    // 派生状态：画板当前是否可调整大小/位置
let alwaysOnTop = true;
let fullscreen = false;
let panelHidden = false;   // 画板是否已收起（悬浮球/托盘态）
let taskbarMin = false;    // 是否最小化到任务栏（区别于隐藏）
let trayMode = false;      // 是否已驻留托盘（关闭按钮触发）
let savedBounds = null;    // 全屏前的画板尺寸
let suppressQuit = true;   // 关闭窗口默认不退出，改为托盘驻留
let lastInternalFocusAt = 0;   // 内部 showAll 引起的聚焦时间戳（避免误最小化）
let lastTaskbarRestoreAt = 0;  // 任务栏图标 restore 引起的聚焦时间戳
let lastCanvasPointerAt = 0;   // 画布上按下鼠标的时间戳（绘制时聚焦画板不应最小化）

/* ================= 配置记忆 ================= */
// 免安装绿色版：配置存到用户放置程序的目录，实现拷走即用、不写系统 AppData。
// - 单文件 portable：electron-builder 会设置 PORTABLE_EXECUTABLE_DIR = 用户双击 exe 的目录，
//   而 app.getPath('exe') 指向临时释放目录（退出即删），必须优先用该环境变量。
// - 解压绿色版：exe 同级有 .portable 标记，用 exe 所在目录。
// - 正式安装版：两者都没有，行为完全不变。
const PORTABLE_DIR = process.env.PORTABLE_EXECUTABLE_DIR;
const EXE_DIR = path.dirname(app.getPath('exe'));
const GREEN_DIR = PORTABLE_DIR || (fs.existsSync(path.join(EXE_DIR, '.portable')) ? EXE_DIR : null);
if (GREEN_DIR) app.setPath('userData', path.join(GREEN_DIR, 'user-data'));
const CONFIG_PATH = path.join(app.getPath('userData'), 'annotator-config.json');
const DEFAULT_SHORTCUTS = {
  toggleAnnotate: 'Alt+A',   // 开启/关闭标注
  exitFullscreen: 'Escape',  // 退出全屏
  showAll: 'Alt+S',          // 显示/恢复画板
  minimize: 'Alt+M',         // 最小化到悬浮球
  tray: 'Alt+T',             // 驻留托盘
  clear: 'Alt+C'             // 清空标注
};
const DEFAULT_CONFIG = {
  panelBounds: null,
  toolbarPos: null,
  miniPos: null,
  color: '#ff2d2d',
  size: 4,
  alwaysOnTop: true,
  toolbarSimple: false,
  toolbarFolded: false,
  shortcuts: { ...DEFAULT_SHORTCUTS }
};
let config = loadConfig();
let configTimer = null;

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      const merged = { ...DEFAULT_CONFIG, ...raw };
      merged.shortcuts = { ...DEFAULT_SHORTCUTS, ...(raw.shortcuts || {}) };
      return merged;
    }
  } catch (e) { /* 配置损坏则用默认 */ }
  return { ...DEFAULT_CONFIG, shortcuts: { ...DEFAULT_SHORTCUTS } };
}

function saveConfig(immediate = false) {
  clearTimeout(configTimer);
  const write = () => {
    try {
      fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(config), 'utf8');
    } catch (e) { /* 保存失败不影响运行 */ }
  };
  if (immediate) write();
  else configTimer = setTimeout(write, 400);
}

function num(v, fallback) {
  return (typeof v === 'number' && Number.isFinite(v)) ? v : fallback;
}

/* 光标是否在任务栏：点任务栏图标与点画板都会让面板获得焦点，
   只有前者光标落在 taskbar 区域，用它做最终判定，避免开始绘制时误最小化 */
function isCursorOnTaskbar() {
  try {
    if (!panelWindow || panelWindow.isDestroyed()) return false;
    const display = screen.getDisplayMatching(panelWindow.getBounds()) || screen.getPrimaryDisplay();
    const db = display.bounds, wa = display.workArea;
    const p = screen.getCursorScreenPoint();
    const m = 4;
    if (db.y + db.height - (wa.y + wa.height) > 10 && p.y >= wa.y + wa.height - m) return true; // 下
    if (db.y - wa.y > 10 && p.y <= wa.y + m) return true;                                        // 上
    if (db.x - wa.x > 10 && p.x <= wa.x + m) return true;                                        // 左
    if (db.x + db.width - (wa.x + wa.width) > 10 && p.x >= wa.x + wa.width - m) return true;     // 右
  } catch (e) { /* 取不到显示器信息时按非任务栏处理，宁可不最小化 */ }
  return false;
}

/* ---------- 层级：控制条永远高于画板 ---------- */
function applyTopLevels() {
  for (const [w, level] of [
    [panelWindow, 'floating'],
    [toolbarWindow, 'screen-saver'],
    [miniWindow, 'screen-saver']
  ]) {
    if (w && !w.isDestroyed()) {
      if (!alwaysOnTop) w.setAlwaysOnTop(false);
      else w.setAlwaysOnTop(true, level);
    }
  }
}

function raiseToolbar() {
  if (!toolbarWindow || toolbarWindow.isDestroyed()) return;
  toolbarWindow.show();
  toolbarWindow.setAlwaysOnTop(true, 'screen-saver');
  toolbarWindow.moveTop();
}

function createWindows() {
  const d = screen.getPrimaryDisplay().workAreaSize;

  let pw = Math.min(1000, d.width - 80);
  let ph = Math.min(640, d.height - 180);
  let px = Math.round((d.width - pw) / 2);
  let py = Math.max(80, Math.round((d.height - ph) / 2));
  const pb = config.panelBounds;
  if (pb && Number.isFinite(pb.x) && Number.isFinite(pb.y) &&
      pb.width >= 200 && pb.height >= 120) {
    px = num(pb.x, px); py = num(pb.y, py);
    pw = num(pb.width, pw); ph = num(pb.height, ph);
  }
  savedBounds = { x: px, y: py, width: pw, height: ph };

  panelWindow = new BrowserWindow({
    ...savedBounds,
    transparent: true, frame: false, alwaysOnTop: true,
    resizable: true, hasShadow: false, fullscreenable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload-panel.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  panelWindow.setAlwaysOnTop(true, 'floating');
  panelWindow.setIgnoreMouseEvents(true);
  panelWindow.loadFile(path.join(__dirname, 'panel.html'));

  // 全展开控制条实际内容宽度约 1627px（CSS px @125% DPI），初始给足避免首帧裁切；
  // 后续由 syncWidth 按真实内容精确贴合。上限同步放宽到 1840。
  const tw = Math.min(1680, Math.max(1200, Math.round(d.width - 40))), th = TOOLBAR_H;
  let tX = Math.round((d.width - tw) / 2), tY = 16;
  if (config.toolbarPos && Number.isFinite(config.toolbarPos.x) && Number.isFinite(config.toolbarPos.y)) {
    tX = Math.min(Math.max(0, config.toolbarPos.x), d.width - 80);
    tY = Math.min(Math.max(0, config.toolbarPos.y), d.height - th);
  }
  toolbarWindow = new BrowserWindow({
    width: tw, height: th,
    minHeight: TOOLBAR_H, maxHeight: TOOLBAR_H,
    x: tX, y: tY,
    transparent: true, frame: false, alwaysOnTop: true,
    resizable: false, hasShadow: false, skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload-toolbar.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  toolbarWindow.setAlwaysOnTop(true, 'screen-saver');
  // 双保险：即使系统 DPI 变化，高度也始终锁定，杜绝折叠/移动后越变越高
  toolbarWindow.setMinimumSize(80, TOOLBAR_H);
  toolbarWindow.setMaximumSize(1840, TOOLBAR_H);
  toolbarWindow.loadFile(path.join(__dirname, 'toolbar.html'));

  // 控制条位置记忆：拖动后保存 x/y（宽度变化不改 x，不受影响）
  toolbarWindow.on('move', () => {
    if (!toolbarWindow || toolbarWindow.isDestroyed()) return;
    const b = toolbarWindow.getBounds();
    if (Number.isFinite(b.x) && Number.isFinite(b.y)) {
      config.toolbarPos = { x: b.x, y: b.y };
      saveConfig();
    }
  });

  let mx = d.width - 74, my = 80;
  if (config.miniPos && Number.isFinite(config.miniPos.x) && Number.isFinite(config.miniPos.y)) {
    mx = Math.min(Math.max(0, config.miniPos.x), d.width - 52);
    my = Math.min(Math.max(0, config.miniPos.y), d.height - 52);
  }
  miniWindow = new BrowserWindow({
    width: 52, height: 52,
    x: mx, y: my,
    transparent: true, frame: false, alwaysOnTop: true,
    resizable: false, hasShadow: false, skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload-mini.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  miniWindow.setAlwaysOnTop(true, 'screen-saver');
  miniWindow.loadFile(path.join(__dirname, 'mini.html'));
  miniWindow.hide();

  // 窗口"关闭"不退出：由托盘接管
  panelWindow.on('close', (e) => { if (suppressQuit) { e.preventDefault(); enterTrayMode(); } });
  toolbarWindow.on('close', (e) => { if (suppressQuit) { e.preventDefault(); enterTrayMode(); } });
  miniWindow.on('close', (e) => { if (suppressQuit) { e.preventDefault(); miniWindow.hide(); } });

  // 从任务栏还原（最小化态）：restore 与 show 都兜底，确保点任务栏图标一定能唤回控制条
  const onTaskbarRestore = () => {
    if (!taskbarMin) return;
    lastTaskbarRestoreAt = Date.now(); // 接下来的 focus 不做“再次点击任务栏→最小化”处理
    taskbarMin = false;
    panelHidden = false;
    if (miniWindow) miniWindow.hide();
    raiseToolbar();
    notifyPanelHidden();
    notifyTrayMode();
    applyTopLevels();
  };
  panelWindow.on('restore', onTaskbarRestore);
  panelWindow.on('show', onTaskbarRestore);

  // 任务栏图标切换：面板获得焦点时视为点击了任务栏图标；
  // 但画布上按下鼠标（开始绘制）会先发 canvas-pointer-down，必须忽略，避免误最小化
  panelWindow.on('focus', () => {
    const now = Date.now();
    if (now - lastInternalFocusAt < 800) return;    // 内部 showAll 引起
    if (now - lastTaskbarRestoreAt < 800) return;   // 任务栏 restore 引起
    if (now - lastCanvasPointerAt < 800) return;    // 画布/文字浮层/手柄按下引起
    if (taskbarMin || trayMode || panelHidden || !panelWindow.isVisible()) return;
    if (!isCursorOnTaskbar()) return;               // 光标不在任务栏 → 是点画板/其它窗口，不最小化
    minimizePanel();
  });
  // 系统原生最小化（点任务栏/Win+D）兜底同步状态
  panelWindow.on('minimize', () => {
    if (trayMode || panelHidden) return;
    taskbarMin = true;
    if (toolbarWindow) toolbarWindow.hide();
    if (miniWindow) miniWindow.hide();
    notifyPanelHidden();
    notifyTrayMode();
  });

  panelWindow.on('resize', () => {
    if (panelWindow && !panelWindow.isDestroyed() && !fullscreen) {
      const b = panelWindow.getBounds();
      if (Number.isFinite(b.width) && Number.isFinite(b.height)) {
        config.panelBounds = b; saveConfig();
      }
    }
  });
  panelWindow.on('move', () => {
    if (panelWindow && !panelWindow.isDestroyed() && !fullscreen) {
      const b = panelWindow.getBounds();
      if (Number.isFinite(b.x) && Number.isFinite(b.y)) {
        config.panelBounds = b; saveConfig();
      }
    }
  });
}

/* ---------- 托盘 ---------- */
function panelVisible() {
  return !!toolbarWindow && !toolbarWindow.isDestroyed() && toolbarWindow.isVisible() &&
    !panelHidden && !taskbarMin && !trayMode;
}

function buildTrayMenu() {
  // 控制条显示时：提供“隐藏到托盘”；收起/隐藏/最小化/驻留时：提供“显示”
  const primary = panelVisible()
    ? { label: '隐藏面板和控制条到托盘', click: enterTrayMode }
    : { label: '显示面板和控制条', click: () => { trayMode = false; showAll(); } };
  return Menu.buildFromTemplate([
    primary,
    { label: '设置…', click: openSettings },
    { type: 'separator' },
    { label: '退出程序', click: quitApp }
  ]);
}

function refreshTrayMenu() {
  if (!tray) return;
  try { tray.setContextMenu(buildTrayMenu()); } catch (e) { /* 托盘不可用时忽略 */ }
}

function createTray() {
  try {
    let icon = nativeImage.createFromPath(path.join(__dirname, 'tray-icon.png'));
    if (icon.isEmpty()) icon = nativeImage.createEmpty();
    tray = new Tray(icon);
    tray.setToolTip('网课标注（右键：显示/隐藏 / 设置 / 退出）');
    refreshTrayMenu();
    tray.on('right-click', refreshTrayMenu); // 右键前刷新，保证菜单文字与当前状态一致
    tray.on('click', () => { trayMode = false; showAll(); });
    tray.on('double-click', () => { trayMode = false; showAll(); });
  } catch (e) { /* 托盘图标缺失时跳过 */ }
}

function quitApp() {
  suppressQuit = false;
  saveConfig(true);
  app.quit();
}

/* ---------- 窗口显隐 ---------- */
function showAll() {
  lastInternalFocusAt = Date.now(); // 内部恢复引起的聚焦不应触发自动最小化
  trayMode = false;
  taskbarMin = false;
  panelHidden = false;
  if (miniWindow) miniWindow.hide();
  if (panelWindow) {
    if (panelWindow.isMinimized()) panelWindow.restore();
    panelWindow.show();
    panelWindow.setSkipTaskbar(false);
  }
  raiseToolbar();
  applyTopLevels();
  notifyPanelHidden();
  notifyTrayMode();
}

// 最小化（像普通软件）：画板 minimize 到任务栏，控制条与悬浮球都隐藏
// 点任务栏图标 → 触发 restore 事件 → 恢复控制条
function minimizePanel() {
  trayMode = false;
  taskbarMin = true;
  panelHidden = false;
  if (miniWindow) miniWindow.hide();
  if (toolbarWindow) toolbarWindow.hide();
  if (panelWindow && !panelWindow.isDestroyed()) {
    // 置顶窗口在 Windows 上最小化行为异常（点任务栏图标唤不回），最小化时临时取消置顶
    panelWindow.setAlwaysOnTop(false);
    panelWindow.setSkipTaskbar(false);
    if (!panelWindow.isMinimized()) panelWindow.minimize();
  }
  notifyPanelHidden();
  notifyTrayMode();
}

// 隐藏：仅收起控制条并显示悬浮球；画板保持可见，标注中仍可继续书写
function enterMiniMode() {
  trayMode = false;
  taskbarMin = false;
  panelHidden = true;
  if (panelWindow) {
    if (panelWindow.isMinimized()) panelWindow.restore();
    // 不再连带隐藏画板：隐藏控制条 ≠ 最小化，标注状态与书写都不受影响
    if (!panelWindow.isVisible()) panelWindow.show();
    applyTopLevels();
  }
  if (toolbarWindow) toolbarWindow.hide();
  if (miniWindow) {
    miniWindow.show();
    miniWindow.setAlwaysOnTop(true, 'screen-saver');
    miniWindow.moveTop();
  }
  notifyPanelHidden();
  notifyTrayMode();
}

// 关闭 ✕：全部窗口隐藏，驻留托盘
function enterTrayMode() {
  trayMode = true;
  taskbarMin = false;
  if (panelWindow && panelWindow.isMinimized()) panelWindow.restore();
  if (annotating) setAnnotating(false);
  if (panelWindow) panelWindow.hide();
  if (toolbarWindow) toolbarWindow.hide();
  if (miniWindow) miniWindow.hide();
  notifyTrayMode();
}

function notifyPanelHidden() {
  if (toolbarWindow && !toolbarWindow.isDestroyed()) {
    toolbarWindow.webContents.send('panel-hidden-changed', panelHidden);
  }
}

function notifyTrayMode() {
  if (toolbarWindow && !toolbarWindow.isDestroyed()) {
    toolbarWindow.webContents.send('tray-mode-changed', trayMode);
  }
  refreshTrayMenu();
}

/* ---------- 设置窗口 ---------- */
function openSettings() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  const d = screen.getPrimaryDisplay().workAreaSize;
  const w = 520, h = 620;
  settingsWindow = new BrowserWindow({
    width: w, height: h,
    x: Math.round((d.width - w) / 2), y: Math.round((d.height - h) / 2),
    frame: true, resizable: false, minimizable: false, maximizable: false,
    alwaysOnTop: true, hasShadow: true,
    title: '网课标注 · 设置',
    webPreferences: {
      preload: path.join(__dirname, 'preload-settings.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  // 去掉 Windows 下 Electron 默认的 File/Edit/View/Window/Help 菜单栏
  settingsWindow.setMenu(null);
  settingsWindow.setAlwaysOnTop(true, 'floating');
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
  settingsWindow.on('closed', () => {
    lastInternalFocusAt = Date.now(); // 关闭设置窗口后焦点回到画板，不触发任务栏切换最小化
    settingsWindow = null;
  });
}

/* ---------- 全局快捷键 ---------- */
function registerShortcuts() {
  globalShortcut.unregisterAll();
  const s = config.shortcuts || {};
  const actions = {
    toggleAnnotate: () => setAnnotating(!annotating),
    exitFullscreen: () => { if (fullscreen) toggleFullscreen(); },
    showAll: () => showAll(),
    minimize: () => minimizePanel(),
    tray: () => enterTrayMode(),
    clear: () => { if (panelWindow) panelWindow.webContents.send('board-command', 'clear'); }
  };
  for (const key of Object.keys(actions)) {
    const accel = s[key];
    if (!accel || typeof accel !== 'string') continue;
    // 退出全屏仅在全屏时注册，避免 Esc 常驻占用
    if (key === 'exitFullscreen') continue;
    try { globalShortcut.register(accel, actions[key]); } catch (e) {}
  }
}

function updateFullscreenShortcut() {
  const accel = (config.shortcuts || {}).exitFullscreen;
  if (!accel) return;
  if (fullscreen) {
    try {
      globalShortcut.register(accel, () => { if (fullscreen) toggleFullscreen(); });
    } catch (e) {}
  } else {
    try { globalShortcut.unregister(accel); } catch (e) {}
  }
}

/* ---------- 全屏：画板铺满、控制条浮上方 ---------- */
function toggleFullscreen() {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  const d = screen.getPrimaryDisplay().workAreaSize;
  fullscreen = !fullscreen;
  if (fullscreen) {
    savedBounds = panelWindow.getBounds();
    panelWindow.setBounds({ x: 0, y: 0, width: d.width, height: d.height });
    raiseToolbar();
  } else {
    panelWindow.setBounds(savedBounds || {
      x: Math.round((d.width - 1000) / 2),
      y: Math.max(80, Math.round((d.height - 640) / 2)),
      width: 1000, height: 640
    });
    raiseToolbar();
  }
  updateFullscreenShortcut();
  for (const w of [toolbarWindow, panelWindow]) {
    if (w && !w.isDestroyed()) w.webContents.send('fullscreen-changed', fullscreen);
  }
}

/* ---------- 标注切换 ---------- */
// 统一计算：标注开启时锁定画板（不能调大小/位置）；否则定格态下可调整画板。
// 鼠标捕获规则：标注中 或 可调整 → 接收鼠标；否则穿透给底层网课。
function recalcCapture() {
  canAdjust = !annotating && (frozen || adjustMode);
  const capture = annotating || canAdjust;
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.setIgnoreMouseEvents(!capture);
    panelWindow.webContents.send('adjustable-changed', canAdjust);
  }
  if (toolbarWindow && !toolbarWindow.isDestroyed()) {
    toolbarWindow.webContents.send('adjustable-changed', canAdjust);
  }
}

function setAnnotating(value) {
  annotating = !!value;
  // 标注开启即锁定画板：强制退出调整模式（打开标注后不能调整大小/位置）
  if (annotating) adjustMode = false;
  recalcCapture();
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.webContents.send('annotating-changed', annotating);
    panelWindow.webContents.send('adjust-mode-changed', adjustMode);
  }
  if (annotating) {
    if (panelHidden || taskbarMin || trayMode) showAll(); // 收起状态下开启标注自动恢复
    raiseToolbar();
  }
  if (toolbarWindow && !toolbarWindow.isDestroyed()) {
    toolbarWindow.webContents.send('annotating-changed', annotating);
    toolbarWindow.webContents.send('adjust-mode-changed', adjustMode);
  }
}

app.whenReady().then(() => {
  // Windows 任务栏图标独立分组，确保最小化后点任务栏图标能正确唤回窗口
  try { app.setAppUserModelId('com.chaoge.annotator'); } catch (e) {}
  // 全局移除默认应用菜单（托盘右键菜单不受影响），设置窗口不再出现 File/Edit/View/Window/Help
  try { Menu.setApplicationMenu(null); } catch (e) {}
  lastInternalFocusAt = Date.now(); // 启动时的首次聚焦忽略，避免误最小化
  createWindows();
  createTray();
  applyTopLevels();
  registerShortcuts();

  // 动态读取当前状态：页面加载完成时同步一次，兜底早于监听器注册而丢失的 adjustable/annotating 消息
  const buildInitState = () => ({
    color: config.color,
    size: config.size,
    alwaysOnTop: config.alwaysOnTop,
    toolbarSimple: !!config.toolbarSimple,
    toolbarFolded: !!config.toolbarFolded,
    panelHidden: false,
    trayMode: false,
    annotating,
    adjustMode,
    frozen,
    canAdjust
  });
  if (toolbarWindow) toolbarWindow.webContents.on('did-finish-load', () => {
    toolbarWindow.webContents.send('init-state', buildInitState());
  });
  if (panelWindow) panelWindow.webContents.on('did-finish-load', () => {
    panelWindow.webContents.send('init-state', buildInitState());
  });
});
app.on('window-all-closed', () => { /* 托盘驻留：不自动退出 */ });
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  clearTimeout(configTimer);
  saveConfig(true);
});

/* ---------- 标注 / 调整模式 ---------- */
ipcMain.on('canvas-pointer-down', () => { lastCanvasPointerAt = Date.now(); });

ipcMain.on('set-annotating', (_, value) => setAnnotating(value));
ipcMain.on('quick-close-annotate', () => { if (annotating) setAnnotating(false); });

ipcMain.on('set-adjust-mode', (_, value) => {
  // 调整画板与标注互斥：进入调整先关闭标注，锁定才会解除
  if (value && annotating) setAnnotating(false);
  adjustMode = !!value;
  recalcCapture();
  if (adjustMode) raiseToolbar();
  if (panelWindow && !panelWindow.isDestroyed()) panelWindow.webContents.send('adjust-mode-changed', adjustMode);
  if (toolbarWindow && !toolbarWindow.isDestroyed()) toolbarWindow.webContents.send('adjust-mode-changed', adjustMode);
});

// 定格状态同步：定格后未开标注即可调整画板范围；取消定格则回到穿透态
ipcMain.on('set-frozen', (_, value) => {
  frozen = !!value;
  recalcCapture();
});

/* ---------- 指令转发 ---------- */
ipcMain.on('board-command', (_, cmd, payload) => {
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.webContents.send('board-command', cmd, payload);
  }
  if (cmd === 'color' && typeof payload === 'string') {
    config.color = payload; saveConfig();
  } else if (cmd === 'size' && Number.isFinite(payload)) {
    config.size = payload; saveConfig();
  }
});

/* ---------- 定格：截取屏幕并裁剪出画板区域 ---------- */
let freezing = false;
ipcMain.handle('freeze-frame', async () => {
  if (freezing) return { ok: false, error: '正在定格中' };
  if (!panelWindow || panelWindow.isDestroyed()) return { ok: false, error: '画板不可用' };
  freezing = true;
  const b = panelWindow.getBounds();
  // 临时隐藏三个窗口：截到的是干净的底层画面（视频/课件），不含控制条与已有标注
  const tbWasVisible = toolbarWindow && !toolbarWindow.isDestroyed() && toolbarWindow.isVisible();
  const miniWasVisible = miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible();
  const panelWasVisible = panelWindow.isVisible();
  if (tbWasVisible) toolbarWindow.hide();
  if (miniWasVisible) miniWindow.hide();
  if (panelWasVisible) panelWindow.hide();
  try {
    const display = screen.getDisplayMatching(b) || screen.getPrimaryDisplay();
    const scale = display.scaleFactor || 1;
    await new Promise(r => setTimeout(r, 200));
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(display.size.width * scale),
        height: Math.round(display.size.height * scale)
      }
    });
    if (!sources.length) return { ok: false, error: '无法获取屏幕画面（可能被系统限制）' };
    let src = sources.find(s => String(s.displayId) === String(display.id)) || sources[0];
    const thumb = src.thumbnail;
    if (thumb.isEmpty()) return { ok: false, error: '屏幕截图为空' };
    const ts = thumb.getSize();
    // 缩略图尺寸与 display 尺寸可能不一致，按比例换算
    const rx = ts.width / Math.max(1, Math.round(display.size.width * scale));
    const ry = ts.height / Math.max(1, Math.round(display.size.height * scale));
    const crop = {
      x: Math.round((b.x - display.bounds.x) * scale * rx),
      y: Math.round((b.y - display.bounds.y) * scale * ry),
      width: Math.round(b.width * scale * rx),
      height: Math.round(b.height * scale * ry)
    };
    crop.x = Math.max(0, crop.x);
    crop.y = Math.max(0, crop.y);
    crop.width = Math.max(1, Math.min(crop.width, ts.width - crop.x));
    crop.height = Math.max(1, Math.min(crop.height, ts.height - crop.y));
    const cropped = thumb.crop(crop);
    return { ok: true, dataUrl: cropped.toDataURL(), panelWidth: b.width, panelHeight: b.height };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  } finally {
    if (panelWasVisible) panelWindow.show();
    if (tbWasVisible) raiseToolbar();
    if (miniWasVisible && miniWindow && !miniWindow.isDestroyed()) miniWindow.moveTop();
    freezing = false;
  }
});

/* ---------- 保存 ---------- */
ipcMain.handle('save-image', async (_, dataUrl) => {
  if (dataUrl === '__FROM_PANEL__' && panelWindow && !panelWindow.isDestroyed()) {
    dataUrl = await panelWindow.webContents.executeJavaScript('window.getBoardDataURL()');
  }
  if (!dataUrl || typeof dataUrl !== 'string') return { ok: false, error: '画布数据获取失败' };
  lastInternalFocusAt = Date.now();
  const { canceled, filePath } = await dialog.showSaveDialog(toolbarWindow || undefined, {
    title: '保存网课标注图片',
    defaultPath: `网课标注_${Date.now()}.png`,
    filters: [{ name: 'PNG 图片', extensions: ['png'] }]
  });
  lastInternalFocusAt = Date.now(); // 原生保存对话框关闭后焦点可能回到画板，忽略该次 focus
  if (canceled || !filePath) return { ok: false };
  try {
    fs.writeFileSync(filePath, Buffer.from(dataUrl.split(',')[1], 'base64'));
    return { ok: true, filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

/* ---------- 窗口操作 ---------- */
ipcMain.on('window-hide', enterMiniMode);
ipcMain.on('window-minimize', minimizePanel);
ipcMain.on('window-restore', showAll);
ipcMain.on('window-close', enterTrayMode);
ipcMain.on('app-quit', quitApp);
ipcMain.on('settings-close', () => {
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
});
ipcMain.on('open-settings', openSettings);

ipcMain.on('set-always-on-top', (_, value) => {
  alwaysOnTop = !!value;
  config.alwaysOnTop = alwaysOnTop;
  saveConfig();
  applyTopLevels();
  if (alwaysOnTop) raiseToolbar();
});

ipcMain.on('nudge-panel', (_, dx, dy) => {
  if (!panelWindow || fullscreen || panelHidden) return;
  if (annotating) return; // 标注开启时锁定位置
  dx = num(dx, 0); dy = num(dy, 0);
  const b = panelWindow.getBounds();
  const nb = { x: b.x + dx, y: b.y + dy, width: b.width, height: b.height };
  panelWindow.setBounds(nb);
  savedBounds = nb;
  config.panelBounds = nb; saveConfig();
});

ipcMain.on('resize-panel', (_, mode) => {
  if (mode === 'toggle-full') { toggleFullscreen(); return; }
  if (!panelWindow || panelWindow.isDestroyed()) return;
  const d = screen.getPrimaryDisplay().workAreaSize;
  if (mode === 'restore') {
    if (fullscreen) toggleFullscreen();
    savedBounds = {
      x: Math.round((d.width - 1000) / 2),
      y: Math.max(80, Math.round((d.height - 640) / 2)),
      width: 1000, height: 640
    };
    panelWindow.setBounds(savedBounds);
    config.panelBounds = savedBounds; saveConfig();
  }
});

/* ---------- 控制条折叠状态持久化 ---------- */
ipcMain.on('save-toolbar-fold-state', (_, state) => {
  if (!state || typeof state !== 'object') return;
  config.toolbarSimple = !!state.simple;
  config.toolbarFolded = !!state.folded;
  saveConfig();
});

/* ---------- 动态宽度 ---------- */
ipcMain.on('set-toolbar-width', (_, width) => {
  if (!toolbarWindow || toolbarWindow.isDestroyed()) return;
  width = num(width, 1200);
  width = Math.max(80, Math.min(1840, Math.round(width)));
  const b = toolbarWindow.getBounds();
  if (Math.abs(b.width - width) < 2 && Math.abs(b.height - TOOLBAR_H) < 2) return;
  // 宽度增大时以原中心为锚点左移，避免向右扩展把尾部按钮顶出屏幕右缘
  const work = screen.getPrimaryDisplay().workArea;
  let nx = Math.round(b.x + (b.width - width) / 2);
  nx = Math.max(work.x, Math.min(nx, work.x + work.width - width));
  // 高度必须写死：用 b.height 会在 DPI 换算下每次 setBounds 累积增高
  toolbarWindow.setBounds({ x: nx, y: b.y, width, height: TOOLBAR_H });
  raiseToolbar();
});

/* ---------- 悬浮球 / 画板 位置 ---------- */
ipcMain.on('set-mini-bounds', (_, bounds) => {
  if (!miniWindow || miniWindow.isDestroyed()) return;
  if (!bounds) return;
  const x = num(bounds.x, NaN), y = num(bounds.y, NaN);
  const w = num(bounds.width, 52), h = num(bounds.height, 52);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  miniWindow.setBounds({ x: Math.round(x), y: Math.round(y), width: w, height: h }, false);
  config.miniPos = { x: Math.round(x), y: Math.round(y) };
});
ipcMain.on('commit-mini-pos', () => saveConfig(true));
ipcMain.handle('get-mini-bounds', () => miniWindow && !miniWindow.isDestroyed() ? miniWindow.getBounds() : null);
// 同步取位（pointerdown 用，避免异步竞态）
ipcMain.on('get-mini-bounds-sync', (e) => {
  e.returnValue = (miniWindow && !miniWindow.isDestroyed()) ? miniWindow.getBounds() : null;
});
// 拖动每帧只设位置，不传尺寸，开销最小
ipcMain.on('set-mini-position', (_, x, y) => {
  if (!miniWindow || miniWindow.isDestroyed()) return;
  x = num(x, NaN); y = num(y, NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  x = Math.round(x); y = Math.round(y);
  miniWindow.setPosition(x, y, false);
  config.miniPos = { x, y };
});

ipcMain.on('set-panel-bounds', (_, bounds) => {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  if (annotating) return; // 标注开启时锁定尺寸
  if (!bounds) return;
  const x = num(bounds.x, NaN), y = num(bounds.y, NaN);
  const w = num(bounds.width, NaN), h = num(bounds.height, NaN);
  if (![x, y, w, h].every(Number.isFinite)) return;
  if (w < 200 || h < 120) return;
  panelWindow.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) }, false);
});
ipcMain.handle('get-panel-bounds', () => panelWindow && !panelWindow.isDestroyed() ? panelWindow.getBounds() : null);
// 同步取位（拖动画板位置的 pointerdown 用，避免异步竞态）
ipcMain.on('get-panel-bounds-sync', (e) => {
  e.returnValue = (panelWindow && !panelWindow.isDestroyed()) ? panelWindow.getBounds() : null;
});
// 拖动每帧只设位置，不传尺寸，开销最小；move 事件已有 config 记忆
ipcMain.on('move-panel-to', (_, x, y, w, h) => {
  if (!panelWindow || panelWindow.isDestroyed() || fullscreen || panelHidden) return;
  if (annotating) return; // 标注开启时锁定位置
  x = num(x, NaN); y = num(y, NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  x = Math.round(x); y = Math.round(y);
  // 关键：不能用 setPosition——Windows DPI 缩放下它会使无边框透明窗口尺寸逐帧漂移（虚框越拖越大）。
  // 改为 setBounds 并把拖动开始时锁定的尺寸写死，只让 x/y 变化，尺寸恒定。
  const cur = panelWindow.getBounds();
  const bw = num(w, NaN), bh = num(h, NaN);
  const width = (Number.isFinite(bw) && bw >= 200) ? Math.round(bw) : cur.width;
  const height = (Number.isFinite(bh) && bh >= 120) ? Math.round(bh) : cur.height;
  panelWindow.setBounds({ x, y, width, height }, false);
  savedBounds = { x, y, width, height };
});

/* ---------- 设置：读取 / 保存 / 恢复默认 / 校验快捷键 ---------- */
ipcMain.handle('get-settings', () => JSON.parse(JSON.stringify({
  shortcuts: config.shortcuts || { ...DEFAULT_SHORTCUTS },
  defaults: DEFAULT_SHORTCUTS
})));

ipcMain.handle('save-settings', (_, data) => {
  if (!data || typeof data !== 'object' || !data.shortcuts) return { ok: false, error: '数据无效' };
  const next = {};
  for (const key of Object.keys(DEFAULT_SHORTCUTS)) {
    const v = data.shortcuts[key];
    if (typeof v === 'string' && v.trim()) next[key] = v.trim();
    else next[key] = DEFAULT_SHORTCUTS[key];
  }
  // 检查冲突
  const seen = new Map();
  for (const key of Object.keys(next)) {
    const accel = next[key].toLowerCase();
    if (seen.has(accel)) return { ok: false, error: `快捷键冲突：${key} 与 ${seen.get(accel)}` };
    seen.set(accel, key);
  }
  config.shortcuts = next;
  saveConfig(true);
  registerShortcuts();
  updateFullscreenShortcut();
  return { ok: true };
});

ipcMain.handle('reset-settings', () => {
  config.shortcuts = { ...DEFAULT_SHORTCUTS };
  saveConfig(true);
  registerShortcuts();
  return { ok: true, shortcuts: { ...DEFAULT_SHORTCUTS } };
});

// 校验加速器是否合法 / 是否被占用（排除自身）
ipcMain.handle('check-shortcut', (_, accel) => {
  if (!accel || typeof accel !== 'string') return { valid: false, reason: '无效' };
  const ok = globalShortcut.isRegistered(accel);
  return { valid: true, registered: ok };
});
