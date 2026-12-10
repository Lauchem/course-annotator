const bridge = window.annotatorApi;
const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const handle = document.getElementById('resize-handle');
const frozenBg = document.getElementById('frozen-bg');

let frozenImg = null; // 定格背景 Image（仅用于保存合成）
let annotating = false;
let adjustMode = false;
let adjustable = false;    // 画板可调整大小/位置（标注关闭 + 定格或调整模式）
let panelDrag = null;      // 画布拖动移位状态 { sx, sy, bx, by, cx, cy, raf, lastX, lastY }
let color = '#ff2d2d';
let size = 4;
let tool = 'pen';          // pen | line | rect | ellipse | arrow | text | select
let strokes = [];
let current = null;
let rafId = null;
let resizeState = null;    // { sx, sy, bounds, cx, cy, raf, lastW, lastH }
let textEditor = null;     // 当前文字输入浮层
let selectedIndex = -1;    // 小手工具选中的标注索引
let selectDrag = null;     // { mode:'move'|'resize', start, orig, bbox, corner, origIndex }

/* 启动时恢复记忆的画笔设置 + 交互状态（兜底早于监听器注册而丢失的状态消息） */
bridge.onInitState((s) => {
  if (!s) return;
  if (typeof s.color === 'string') color = s.color;
  if (Number.isFinite(s.size)) size = s.size;
  if (typeof s.annotating === 'boolean') {
    annotating = s.annotating;
    document.body.classList.toggle('annotating', annotating);
  }
  if (typeof s.adjustMode === 'boolean') {
    adjustMode = s.adjustMode;
    document.body.classList.toggle('adjusting', adjustMode);
  }
  if (typeof s.canAdjust === 'boolean') {
    adjustable = s.canAdjust;
    document.body.classList.toggle('adjustable', adjustable);
  }
});

/* 面板内任何按下（画布/文字浮层/缩放手柄）都先标记，主进程据此忽略随后 focus，
   避免“开始绘制时画板自动最小化” */
window.addEventListener('pointerdown', () => {
  if (bridge.markCanvasPointer) bridge.markCanvasPointer();
}, true);

/* ==================== 画布 ==================== */

function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  requestRedraw();
}

/* 统一的形状绘制分派 */
function drawStroke(stroke) {
  const pts = stroke.points || [];
  if (stroke.tool === 'text') {
    drawText(stroke);
    return;
  }
  if (!pts.length) return;
  ctx.save();
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = stroke.size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (stroke.tool === 'pen' || !stroke.tool) {
    ctx.beginPath();
    if (pts.length === 1) {
      ctx.arc(pts[0].x, pts[0].y, stroke.size / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) {
        const xc = (pts[i].x + pts[i + 1].x) / 2;
        const yc = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, xc, yc);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }
  } else if (stroke.tool === 'line') {
    const a = pts[0], b = pts[pts.length - 1];
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  } else if (stroke.tool === 'rect') {
    const a = pts[0], b = pts[pts.length - 1];
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    ctx.strokeRect(x, y, w, h);
  } else if (stroke.tool === 'ellipse') {
    const a = pts[0], b = pts[pts.length - 1];
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    const rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(rx, 0.5), Math.max(ry, 0.5), 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (stroke.tool === 'arrow') {
    const a = pts[0], b = pts[pts.length - 1];
    drawArrow(a, b, stroke.size);
  }
  ctx.restore();
}

/* 箭头：主线 + 固定展开角的实心三角箭头 */
function drawArrow(a, b, w) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const ang = Math.atan2(dy, dx);
  const head = Math.max(12, w * 3.6);      // 箭头边长
  const spread = Math.PI / 7;              // 两翼展开半角（≈25.7°）
  // 主线画到箭头根部，避免线头穿出三角
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x - Math.cos(ang) * head * 0.8, b.y - Math.sin(ang) * head * 0.8);
  ctx.stroke();
  // 实心三角箭头
  ctx.beginPath();
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(b.x - Math.cos(ang - spread) * head, b.y - Math.sin(ang - spread) * head);
  ctx.lineTo(b.x - Math.cos(ang + spread) * head, b.y - Math.sin(ang + spread) * head);
  ctx.closePath();
  ctx.fill();
}

function drawText(stroke) {
  const fontSize = Math.max(14, stroke.size * 4.5);
  ctx.save();
  ctx.fillStyle = stroke.color;
  ctx.font = `700 ${fontSize}px "Microsoft YaHei", sans-serif`;
  ctx.textBaseline = 'top';
  const lines = String(stroke.text).split('\n');
  lines.forEach((line, i) => ctx.fillText(line, stroke.x, stroke.y + i * (fontSize * 1.25)));
  ctx.restore();
}

function redraw() {
  ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  for (const s of strokes) drawStroke(s);
  if (current) drawStroke(current);
  drawSelection();
}

function requestRedraw() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => { rafId = null; redraw(); });
}

new ResizeObserver(resizeCanvas).observe(canvas);
resizeCanvas();

/* ==================== 小手工具：命中 / 包围盒 / 变换 ==================== */

function textFont(sizeV) { return `700 ${Math.max(14, sizeV * 4.5)}px "Microsoft YaHei", sans-serif`; }

function getStrokeBBox(s) {
  if (!s) return null;
  if (s.tool === 'text') {
    ctx.save();
    ctx.font = textFont(s.size);
    const lines = String(s.text).split('\n');
    let maxW = 20;
    for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l).width);
    ctx.restore();
    const fs = Math.max(14, s.size * 4.5);
    return { x: s.x - 4, y: s.y - 4, w: maxW + 8, h: lines.length * fs * 1.25 + 8 };
  }
  const pts = s.points || [];
  if (!pts.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  }
  const pad = (s.size || 2) + 6;
  return { x: minX - pad / 2, y: minY - pad / 2, w: Math.max(maxX - minX, 1) + pad, h: Math.max(maxY - minY, 1) + pad };
}

function hitStroke(s, p) {
  const b = getStrokeBBox(s);
  if (!b) return false;
  return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
}

function hitTest(p) {
  for (let i = strokes.length - 1; i >= 0; i--) {
    if (hitStroke(strokes[i], p)) return i; // 最上层优先
  }
  return -1;
}

function handleCorners(b) {
  return [
    { k: 'nw', x: b.x, y: b.y },
    { k: 'ne', x: b.x + b.w, y: b.y },
    { k: 'sw', x: b.x, y: b.y + b.h },
    { k: 'se', x: b.x + b.w, y: b.y + b.h }
  ];
}

function hitHandle(p, b) {
  const r = 10;
  for (const c of handleCorners(b)) {
    if (Math.abs(p.x - c.x) <= r && Math.abs(p.y - c.y) <= r) return c.k;
  }
  return null;
}

function cloneStroke(s) { return JSON.parse(JSON.stringify(s)); }

function translateStroke(s, dx, dy) {
  if (s.tool === 'text') { s.x += dx; s.y += dy; }
  else if (s.points) s.points = s.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

function mapStrokeBBox(s, oldB, newB) {
  const sx = newB.w / oldB.w, sy = newB.h / oldB.h;
  const mapPt = (p) => ({
    x: newB.x + (p.x - oldB.x) * sx,
    y: newB.y + (p.y - oldB.y) * sy
  });
  if (s.tool === 'text') {
    const np = mapPt({ x: s.x + 4, y: s.y + 4 });
    s.x = np.x - 4; s.y = np.y - 4;
    s.size = Math.max(0.5, s.size * Math.min(sx, sy));
  } else if (s.points) {
    s.points = s.points.map(mapPt);
    s.size = Math.max(0.5, s.size * Math.min(sx, sy));
  }
}

function drawSelection() {
  if (selectedIndex < 0 || !strokes[selectedIndex]) return;
  if (tool !== 'select') return;
  const b = getStrokeBBox(strokes[selectedIndex]);
  if (!b) return;
  ctx.save();
  ctx.strokeStyle = '#0a84ff';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 4]);
  ctx.strokeRect(b.x, b.y, b.w, b.h);
  ctx.setLineDash([]);
  ctx.fillStyle = '#fff';
  for (const c of handleCorners(b)) {
    ctx.beginPath(); ctx.arc(c.x, c.y, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

function deleteSelected() {
  if (selectedIndex < 0) return;
  strokes.splice(selectedIndex, 1);
  selectedIndex = -1;
  requestRedraw();
}

/* ==================== 绘制交互 ==================== */

function getPoint(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

canvas.addEventListener('pointerdown', (e) => {
  if (bridge.markCanvasPointer) bridge.markCanvasPointer();
  if (e.button !== 0) return;
  // 可调整态：在画布任意位置按住拖动即可移动整个画板（与绘制互斥）
  if (adjustable) {
    e.preventDefault();
    const b = bridge.getBoundsSync();
    if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) {
      panelDrag = {
        sx: e.screenX, sy: e.screenY,
        bx: b.x, by: b.y, cx: b.x, cy: b.y,
        bw: b.width, bh: b.height,   // 锁定尺寸：拖动全程写死，避免 setPosition 在 DPI 下让宽度逐帧漂移（虚框越来越大）
        raf: null, lastX: b.x, lastY: b.y
      };
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    }
    return;
  }
  if (!annotating || adjustMode) return;
  e.preventDefault();
  const p = getPoint(e);

  if (tool === 'select') {
    // 先看是否点在选中框的手柄上 → 缩放
    if (selectedIndex >= 0 && strokes[selectedIndex]) {
      const b = getStrokeBBox(strokes[selectedIndex]);
      const corner = hitHandle(p, b);
      if (corner) {
        canvas.setPointerCapture(e.pointerId);
        selectDrag = { mode: 'resize', start: p, orig: cloneStroke(strokes[selectedIndex]), bbox: b, corner, origIndex: selectedIndex };
        return;
      }
    }
    // 再判断是否点中某标注 → 选中并移动
    const idx = hitTest(p);
    selectedIndex = idx;
    if (idx >= 0) {
      canvas.setPointerCapture(e.pointerId);
      selectDrag = { mode: 'move', start: p, orig: cloneStroke(strokes[idx]), origIndex: idx };
    }
    requestRedraw();
    return;
  }

  if (tool === 'text') {
    openTextEditor(p);
    return;
  }

  selectedIndex = -1;
  canvas.setPointerCapture(e.pointerId);
  current = { tool, color, size, points: [p] };
  requestRedraw();
});

canvas.addEventListener('pointermove', (e) => {
  if (panelDrag) {
    e.preventDefault();
    const dx = e.screenX - panelDrag.sx;
    const dy = e.screenY - panelDrag.sy;
    panelDrag.cx = panelDrag.bx + dx;
    panelDrag.cy = panelDrag.by + dy;
    if (panelDrag.raf) return;
    panelDrag.raf = requestAnimationFrame(() => {
      panelDrag.raf = null;
      if (!panelDrag) return;
      const nx = Math.round(panelDrag.cx), ny = Math.round(panelDrag.cy);
      if (nx !== panelDrag.lastX || ny !== panelDrag.lastY) {
        panelDrag.lastX = nx; panelDrag.lastY = ny;
        bridge.movePanelTo(nx, ny, panelDrag.bw, panelDrag.bh);
      }
    });
    return;
  }
  if (selectDrag) {
    e.preventDefault();
    const p = getPoint(e);
    if (selectDrag.mode === 'move') {
      const dx = p.x - selectDrag.start.x, dy = p.y - selectDrag.start.y;
      const s = cloneStroke(selectDrag.orig);
      translateStroke(s, dx, dy);
      strokes[selectDrag.origIndex] = s;
    } else if (selectDrag.mode === 'resize') {
      const b = selectDrag.bbox;
      let x1 = b.x, y1 = b.y, x2 = b.x + b.w, y2 = b.y + b.h;
      const c = selectDrag.corner;
      if (c === 'se') { x2 = p.x; y2 = p.y; }
      else if (c === 'nw') { x1 = p.x; y1 = p.y; }
      else if (c === 'ne') { x2 = p.x; y1 = p.y; }
      else if (c === 'sw') { x1 = p.x; y2 = p.y; }
      const MIN = 8;
      if (x2 - x1 < MIN) { if (c.indexOf('w') >= 0) x1 = x2 - MIN; else x2 = x1 + MIN; }
      if (y2 - y1 < MIN) { if (c.indexOf('n') >= 0) y1 = y2 - MIN; else y2 = y1 + MIN; }
      const s = cloneStroke(selectDrag.orig);
      mapStrokeBBox(s, b, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
      strokes[selectDrag.origIndex] = s;
    }
    requestRedraw();
    return;
  }
  if (!current) return;
  e.preventDefault();
  const p = getPoint(e);
  if (tool === 'pen') {
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of events) current.points.push(getPoint(ev));
  } else {
    current.points[1] = p;
  }
  requestRedraw();
});

function endSelect() { selectDrag = null; }

function endStroke(e) {
  if (panelDrag) {
    if (panelDrag.raf) { cancelAnimationFrame(panelDrag.raf); panelDrag.raf = null; }
    bridge.movePanelTo(Math.round(panelDrag.cx), Math.round(panelDrag.cy), panelDrag.bw, panelDrag.bh);
    panelDrag = null;
    return;
  }
  if (selectDrag) { endSelect(); return; }
  if (!current) return;
  current.points.push(getPoint(e));
  const pts = current.points;
  const tooSmall = current.tool !== 'pen' && pts.length >= 2 &&
    Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) < 3;
  if (!tooSmall) strokes.push(current);
  current = null;
  requestRedraw();
}
canvas.addEventListener('pointerup', endStroke);
canvas.addEventListener('pointercancel', endStroke);

/* ==================== 文字输入浮层 ==================== */

function openTextEditor(p) {
  closeTextEditor();
  const editor = document.createElement('div');
  editor.className = 'text-editor';
  editor.contentEditable = 'true';
  editor.spellcheck = false;
  editor.style.left = p.x + 'px';
  editor.style.top = p.y + 'px';
  editor.style.color = color;
  editor.style.font = textFont(size);
  editor.style.borderColor = color;
  document.body.appendChild(editor);
  const onKey = (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      commitText();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      closeTextEditor();
    }
    ev.stopPropagation();
  };
  const onBlur = () => commitText();
  textEditor = { el: editor, x: p.x, y: p.y, onKey, onBlur };
  editor.addEventListener('keydown', onKey);
  editor.addEventListener('blur', onBlur);
  editor.focus();
}

function commitText() {
  if (!textEditor) return;
  const text = textEditor.el.innerText.replace(/\n$/, '').trim();
  const { x, y } = textEditor;
  closeTextEditor();
  if (text) {
    strokes.push({ tool: 'text', color, size, text, x, y });
    requestRedraw();
  }
}

function closeTextEditor() {
  if (!textEditor) return;
  const { el, onKey, onBlur } = textEditor;
  textEditor = null;
  if (el) {
    el.removeEventListener('keydown', onKey);
    el.removeEventListener('blur', onBlur);
    if (el.parentNode) el.parentNode.removeChild(el);
  }
}

/* ==================== 来自控制条的指令 ==================== */

bridge.onAnnotatingChanged((value) => {
  annotating = value;
  document.body.classList.toggle('annotating', annotating);
  if (!annotating) { closeTextEditor(); selectedIndex = -1; requestRedraw(); }
});

bridge.onAdjustModeChanged((value) => {
  adjustMode = value;
  document.body.classList.toggle('adjusting', adjustMode);
});

bridge.onAdjustableChanged((value) => {
  adjustable = !!value;
  document.body.classList.toggle('adjustable', adjustable);
  if (!adjustable) {
    // 锁定瞬间撤销未完成的拖动/缩放，避免标注开启后画板仍在移动
    if (panelDrag) { if (panelDrag.raf) cancelAnimationFrame(panelDrag.raf); panelDrag = null; }
    resizeState = null;
  }
});

bridge.onCommand((cmd, payload) => {
  if (cmd === 'undo') {
    strokes.pop();
    if (selectedIndex >= strokes.length) selectedIndex = -1;
    requestRedraw();
  } else if (cmd === 'clear') {
    strokes = [];
    current = null;
    selectedIndex = -1;
    requestRedraw();
  } else if (cmd === 'delete-selected') {
    deleteSelected();
  } else if (cmd === 'color') {
    color = payload;
  } else if (cmd === 'size') {
    size = payload;
  } else if (cmd === 'tool') {
    tool = payload || 'pen';
    if (tool !== 'text') closeTextEditor();
    if (tool !== 'select') { selectedIndex = -1; requestRedraw(); }
  } else if (cmd === 'freeze') {
    frozenImg = new Image();
    frozenImg.src = payload;
    frozenBg.src = payload;
    document.body.classList.add('frozen');
    requestRedraw();
  } else if (cmd === 'unfreeze') {
    frozenBg.removeAttribute('src');
    frozenImg = null;
    document.body.classList.remove('frozen');
    requestRedraw();
  }
});

/* Delete / Backspace 删除选中的标注 */
window.addEventListener('keydown', (e) => {
  if (tool === 'select' && selectedIndex >= 0 && (e.key === 'Delete' || e.key === 'Backspace')) {
    if (textEditor) return;
    e.preventDefault();
    deleteSelected();
  }
});

/* ==================== 保存 ==================== */

window.getBoardDataURL = () => {
  if (!frozenImg || !frozenImg.complete || !frozenImg.naturalWidth) {
    return canvas.toDataURL('image/png');
  }
  const w = canvas.width, h = canvas.height;
  const off = document.createElement('canvas');
  off.width = w; off.height = h;
  const octx = off.getContext('2d');
  octx.drawImage(frozenImg, 0, 0, w, h);
  octx.drawImage(canvas, 0, 0);
  return off.toDataURL('image/png');
};

/* ==================== 双击右键：退出标注 ==================== */
let lastRightClick = 0;
canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (!annotating) return;
  const now = Date.now();
  if (now - lastRightClick < 450) {
    bridge.quickCloseAnnotate();
    lastRightClick = 0;
  } else {
    lastRightClick = now;
  }
});

/* ==================== 右下角缩放 ==================== */

handle.addEventListener('pointerdown', (e) => {
  if (bridge.markCanvasPointer) bridge.markCanvasPointer();
  if (!adjustable) return;
  e.preventDefault();
  e.stopPropagation();
  handle.setPointerCapture(e.pointerId);
  // 同步取位 + 屏幕坐标：消除 await 竞态与视口坐标在窗口 resize 时的漂移，
  // 否则拖动过程中尺寸会跳变/越拖越大（与拖动画板移位用同一套坐标基准）
  const b = bridge.getBoundsSync();
  if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
  resizeState = {
    sx: e.screenX, sy: e.screenY,
    bounds: b, w: b.width, h: b.height,
    raf: null, lastW: b.width, lastH: b.height
  };
});

window.addEventListener('pointermove', (e) => {
  if (!resizeState || !resizeState.bounds) return;
  const b = resizeState.bounds;
  const dx = e.screenX - resizeState.sx;
  const dy = e.screenY - resizeState.sy;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
  resizeState.w = Math.max(400, b.width + dx);
  resizeState.h = Math.max(260, b.height + dy);
  if (resizeState.raf) return;
  resizeState.raf = requestAnimationFrame(() => {
    resizeState.raf = null;
    if (!resizeState) return;
    const nw = Math.round(resizeState.w), nh = Math.round(resizeState.h);
    if (nw !== resizeState.lastW || nh !== resizeState.lastH) {
      resizeState.lastW = nw; resizeState.lastH = nh;
      bridge.setBounds({ x: b.x, y: b.y, width: nw, height: nh });
    }
  });
});

window.addEventListener('pointerup', () => {
  if (resizeState && resizeState.raf) { cancelAnimationFrame(resizeState.raf); resizeState.raf = null; }
  if (resizeState && resizeState.bounds) {
    bridge.setBounds({
      x: resizeState.bounds.x, y: resizeState.bounds.y,
      width: Math.round(resizeState.w), height: Math.round(resizeState.h)
    });
  }
  resizeState = null;
});
