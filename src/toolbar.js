const bridge = window.annotatorApi;
const $ = (id) => document.getElementById(id);
const bar = $('bar');
const btnMode = $('btn-mode');
const btnToggle = $('btn-toggle');
const btnUndo = $('btn-undo');
const btnRedo = $('btn-redo');
const btnClear = $('btn-clear');
const btnSave = $('btn-save');
const btnTop = $('btn-top');
const btnHide = $('btn-hide');
const btnClose = $('btn-close');
const btnSettings = $('btn-settings');
const btnSettingsS = $('btn-settings-s');
const btnFull = $('btn-full');
const btnMin = $('btn-min');
const btnAdjust = $('btn-adjust');
const btnFreeze = $('btn-freeze');
const btnCollapse = $('btn-collapse');
const btnHideS = $('btn-hide-s');
const btnMinS = $('btn-min-s');
const btnCloseS = $('btn-close-s');
const status = $('status');
const sizeInput = $('size');
const sizeVal = $('size-val');

let annotating = false;
let adjustMode = false;
let fullscreen = false;
let panelHidden = false;
let trayMode = false;
let color = '#ff2d2d';
let size = 4;

/* ---------- 动态宽度：窗口贴合内容，透明区不拦截鼠标 ---------- */
let widthTimer = null;
function syncWidth() {
  clearTimeout(widthTimer);
  widthTimer = setTimeout(() => {
    // 等两帧，确保 class / display / margin 改动已经完成样式重算，
    // 避免用上一状态的 margin 算出偏大的宽度（反复折叠后背景越来越宽）。
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const inner = $('inner');
      const visible = [...inner.children].filter((el) => el.getBoundingClientRect().width > 0);
      const last = visible[visible.length - 1];
      if (!last) return;
      const r = last.getBoundingClientRect();
      const mr = parseFloat(getComputedStyle(last).marginRight) || 0;
      // 左侧 logo 距窗口边缘约 21px，右侧保持同样留白
      const w = Math.ceil(r.right + mr + 21);
      bridge.setToolbarWidth(w);
    }));
  }, 30);
}
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(syncWidth).observe($('inner'));
window.addEventListener('load', syncWidth);

/* ---------- 简易 / 完整 / 折叠 模式（状态持久化） ---------- */
function saveFoldState() {
  if (bridge.saveToolbarFoldState) {
    bridge.saveToolbarFoldState({
      simple: bar.classList.contains('simple'),
      folded: bar.classList.contains('folded')
    });
  }
}
function setSimple(v, save = true) {
  bar.classList.toggle('simple', v);
  if (v) bar.classList.remove('folded'); // 简易模式即最简折叠态
  btnMode.title = v ? '点击切换为完整控制条' : '点击切换为简易控制条';
  btnCollapse.textContent = v ? '»' : (bar.classList.contains('folded') ? '»' : '«');
  syncWidth();
  if (save) saveFoldState();
}
btnMode.addEventListener('click', () => setSimple(!bar.classList.contains('simple')));

btnCollapse.addEventListener('click', () => {
  if (bar.classList.contains('simple')) {
    setSimple(false); // 简易模式下作为展开按钮
  } else {
    const folded = bar.classList.toggle('folded');
    btnCollapse.textContent = folded ? '»' : '«';
    btnCollapse.title = folded ? '展开右侧按钮' : '收回右侧按钮';
    syncWidth();
    saveFoldState();
  }
});

/* ---------- 启动状态恢复 ---------- */
bridge.onInitState((s) => {
  if (!s) return;
  if (typeof s.color === 'string') {
    color = s.color;
    const target = document.querySelector(`.color[data-color="${color}"]`);
    if (target) document.querySelectorAll('.color').forEach((b) => b.classList.toggle('active', b === target));
  }
  if (Number.isFinite(s.size)) {
    size = Math.max(1, Math.min(24, s.size));
    sizeInput.value = size;
    sizeVal.textContent = size;
  }
  if (typeof s.alwaysOnTop === 'boolean') btnTop.classList.toggle('active', s.alwaysOnTop);
  // 同步交互状态，兜底早于监听器注册而丢失的消息
  if (typeof s.annotating === 'boolean') {
    annotating = s.annotating;
    btnToggle.textContent = annotating ? '关闭标注' : '开启标注';
    btnToggle.classList.toggle('on', annotating);
    status.textContent = annotating ? '绘制中' : '已关闭';
    status.classList.toggle('on', annotating);
  }
  if (typeof s.adjustMode === 'boolean') {
    adjustMode = s.adjustMode;
    btnAdjust.textContent = adjustMode ? '完成调整' : '调整画板';
    btnAdjust.classList.toggle('on', adjustMode);
  }
  // 恢复上次的控制条折叠状态（简易 / 完整 / 折叠）
  if (typeof s.toolbarSimple === 'boolean' || typeof s.toolbarFolded === 'boolean') {
    setSimple(!!s.toolbarSimple, false);
    if (!s.toolbarSimple && s.toolbarFolded) {
      bar.classList.add('folded');
      btnCollapse.textContent = '»';
      btnCollapse.title = '展开右侧按钮';
    }
    syncWidth();
  }
});

/* ---------- 状态同步 ---------- */
bridge.onAnnotatingChanged((v) => {
  annotating = v;
  btnToggle.textContent = v ? '关闭标注' : '开启标注';
  btnToggle.classList.toggle('on', v);
  status.textContent = v ? '绘制中' : '已关闭';
  status.classList.toggle('on', v);
});

bridge.onFullscreenChanged((v) => {
  fullscreen = v;
  btnFull.textContent = v ? '退出全屏' : '全屏';
  btnFull.classList.toggle('on', v);
});

bridge.onAdjustModeChanged((v) => {
  adjustMode = v;
  btnAdjust.textContent = v ? '完成调整' : '调整画板';
  btnAdjust.classList.toggle('on', v);
});

bridge.onPanelHiddenChanged((v) => {
  panelHidden = v;
  // 最小化（任务栏）时控制条已隐藏，此状态仅在悬浮球/托盘态用到；隐藏态下最小化按钮无意义
  btnMin.title = '最小化到任务栏（点任务栏图标恢复）';
});

bridge.onTrayModeChanged((v) => {
  trayMode = v;
  btnClose.title = v ? '已驻留托盘，右键托盘图标退出' : '关闭：驻留任务栏托盘（右键托盘可退出）';
});

/* ---------- 操作 ---------- */
btnToggle.addEventListener('click', () => bridge.setAnnotating(!annotating));
btnAdjust.addEventListener('click', () => bridge.setAdjustMode(!adjustMode));
btnUndo.addEventListener('click', () => bridge.boardCommand('undo'));
btnRedo.addEventListener('click', () => bridge.boardCommand('redo'));
btnClear.addEventListener('click', () => bridge.boardCommand('clear'));

$('colors').addEventListener('click', (e) => {
  const b = e.target.closest('.color');
  if (!b) return;
  color = b.dataset.color;
  document.querySelectorAll('.color').forEach((x) => x.classList.toggle('active', x === b));
  bridge.boardCommand('color', color);
});

/* ---------- 绘制工具：画笔/直线/矩形/椭圆/箭头/文字/小手选择/橡皮擦 ---------- */
$('tools').addEventListener('click', (e) => {
  const b = e.target.closest('.tool');
  if (!b) return;
  const tool = b.dataset.tool;
  document.querySelectorAll('.tool').forEach((x) => x.classList.toggle('active', x === b));
  bridge.boardCommand('tool', tool);
  // 选择工具只切换绘制类型，不自动改变“开启标注 / 关闭标注”状态
});

sizeInput.addEventListener('input', () => {
  size = Number(sizeInput.value);
  sizeVal.textContent = size;
  bridge.boardCommand('size', size);
});

btnFull.addEventListener('click', () => bridge.resizePanel('toggle-full'));

/* ---------- 定格：截取当前画面，在其上稳定标注 ---------- */
let frozen = false;
async function toggleFreeze() {
  if (frozen) {
    bridge.boardCommand('unfreeze');
    bridge.setFrozen(false);
    frozen = false;
    btnFreeze.textContent = '⧉ 定格';
    btnFreeze.classList.remove('on');
    btnFreeze.title = '定格当前画面：截取画板区域，在其上稳定标注';
    return;
  }
  btnFreeze.textContent = '截取中…';
  btnFreeze.disabled = true;
  try {
    const r = await bridge.freezeFrame();
    if (!r || !r.ok) {
      btnFreeze.textContent = '⧉ 定格';
      alert(r && r.error ? ('定格失败：' + r.error) : '定格失败，请重试');
      return;
    }
    bridge.boardCommand('freeze', r.dataUrl);
    bridge.setFrozen(true);
    frozen = true;
    btnFreeze.textContent = '✓ 取消定格';
    btnFreeze.classList.add('on');
    btnFreeze.title = '取消定格，恢复透明画板';
    // 定格后先关闭标注，进入可调整态：可先拖动画面/右下角把画板范围对齐，
    // 需要书写时再点“开启标注”（开启后画板锁定，不能再调大小/位置）
    if (annotating) bridge.setAnnotating(false);
  } finally {
    btnFreeze.disabled = false;
    if (!frozen) btnFreeze.textContent = '⧉ 定格';
  }
}
btnFreeze.addEventListener('click', toggleFreeze);

btnSave.addEventListener('click', async () => {
  const r = await bridge.saveImage('__FROM_PANEL__');
  if (!r.ok && r.error) console.error(r.error);
});

btnTop.addEventListener('click', () => {
  const on = !btnTop.classList.contains('active');
  btnTop.classList.toggle('active', on);
  bridge.setAlwaysOnTop(on);
});
btnHide.addEventListener('click', () => bridge.hideWindow());
btnHideS.addEventListener('click', () => bridge.hideWindow());
btnSettings.addEventListener('click', () => bridge.openSettings());
btnSettingsS.addEventListener('click', () => bridge.openSettings());
btnClose.addEventListener('click', () => bridge.closeWindow());
btnCloseS.addEventListener('click', () => bridge.closeWindow());
function doMinimize() { bridge[panelHidden ? 'restoreWindow' : 'minimizeWindow'](); }
btnMin.addEventListener('click', doMinimize);
btnMinS.addEventListener('click', doMinimize);

/* ---------- 快捷键 ---------- */
window.addEventListener('keydown', (e) => {
  const key = e.key.toLowerCase();
  if (e.key === 'Escape' && fullscreen) {
    e.preventDefault();
    bridge.resizePanel('toggle-full');
    return;
  }
  if ((e.ctrlKey || e.metaKey) && key === 'y') {
    e.preventDefault();
    bridge.boardCommand('redo');
  } else if ((e.ctrlKey || e.metaKey) && key === 'z' && e.shiftKey) {
    e.preventDefault();
    bridge.boardCommand('redo');
  } else if ((e.ctrlKey || e.metaKey) && key === 'z') {
    e.preventDefault();
    bridge.boardCommand('undo');
  } else if ((e.ctrlKey || e.metaKey) && key === 'e') {
    e.preventDefault();
    bridge.boardCommand('clear');
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    bridge.boardCommand('delete-selected');
  } else if ((e.ctrlKey || e.metaKey) && key === 's') {
    e.preventDefault();
    btnSave.click();
  } else if (e.key.startsWith('Arrow')) {
    e.preventDefault();
    const step = e.shiftKey ? 40 : 10;
    const delta = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0],
      ArrowUp: [0, -step], ArrowDown: [0, step]
    }[e.key];
    if (delta) bridge.nudgePanel(delta[0], delta[1]);
  }
});
