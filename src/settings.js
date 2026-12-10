const api = window.settingsApi;
const $ = (id) => document.getElementById(id);
const hint = $('hint');

let shortcuts = {};
let original = {};
let recordingKey = null;

/* Electron accelerator 显示格式化：Ctrl -> Ctrl, 保持顺序统一 */
function display(accel) {
  if (!accel) return '—';
  return accel
    .replace(/CommandOrControl/gi, 'Ctrl')
    .replace(/Control/gi, 'Ctrl')
    .replace(/Super/gi, 'Win')
    .replace(/Command/gi, 'Cmd');
}

function render() {
  document.querySelectorAll('.rec').forEach((b) => {
    b.textContent = display(shortcuts[b.dataset.key]);
  });
}

function say(msg, isError = false) {
  hint.textContent = msg;
  hint.classList.toggle('error', isError);
}

/* 从键盘事件生成 Electron accelerator */
function accelFromEvent(e) {
  const key = e.key;
  // 忽略纯修饰键
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return null;

  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');

  let main;
  if (/^F\d{1,2}$/.test(key)) main = key;
  else if (key === ' ') main = 'Space';
  else if (key === 'Escape') main = 'Escape';
  else if (key.length === 1) main = key.toUpperCase();
  else main = key;

  // 单个 Esc / F 键允许；其他无修饰键的功能键也允许
  if (!mods.length && !['Escape', 'Space'].includes(main) && !/^F\d{1,2}$/.test(main)) {
    // 普通字母/数字无修饰键容易误触，仍允许（用户可自定义）
  }
  return [...mods, main].join('+');
}

/* 点击按钮进入录制 */
document.querySelectorAll('.rec').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (recordingKey) stopRecording();
    recordingKey = btn.dataset.key;
    btn.closest('.row').classList.add('recording');
    btn.textContent = '请按键…';
    say(`正在录制「${btn.closest('.row').querySelector('.name').textContent}」，请按下组合键（点其它项或按 Esc 取消）`);
  });
});

function stopRecording() {
  if (!recordingKey) return;
  const row = document.querySelector(`.row[data-key="${recordingKey}"]`);
  if (row) row.classList.remove('recording');
  recordingKey = null;
}

window.addEventListener('keydown', (e) => {
  if (!recordingKey) {
    if (e.key === 'Escape') api.close(); // 非录制状态按 Esc 关闭设置窗口
    return;
  }
  e.preventDefault();

  if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
    // 退出全屏项允许录制纯 Esc，其余项 Esc 视为取消
    if (recordingKey !== 'exitFullscreen') {
      stopRecording();
      render();
      say('已取消录制');
      return;
    }
  }

  const accel = accelFromEvent(e);
  if (!accel) return;
  shortcuts[recordingKey] = accel;
  const key = recordingKey;
  stopRecording();
  render();
  say(`已录制「${document.querySelector(`.row[data-key="${key}"] .name`).textContent}」 = ${display(accel)}`);
});

/* 初始化 */
(async () => {
  const s = await api.getSettings();
  shortcuts = { ...s.shortcuts };
  original = { ...s.shortcuts };
  render();
})();

$('btn-reset').addEventListener('click', async () => {
  const r = await api.resetSettings();
  if (r.ok) {
    shortcuts = { ...r.shortcuts };
    render();
    say('已恢复默认快捷键（点击「保存并应用」生效）');
  }
});

$('btn-cancel').addEventListener('click', () => api.close());

$('btn-save').addEventListener('click', async () => {
  const r = await api.saveSettings({ shortcuts });
  if (r.ok) {
    say('已保存并生效，可关闭窗口');
    setTimeout(() => api.close(), 500);
  } else {
    say(r.error || '保存失败', true);
  }
});
