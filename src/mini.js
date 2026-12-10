const api = window.miniApi;
const ball = document.getElementById('ball');

let dragging = false;
let moved = false;
let startX = 0, startY = 0;   // 按下时鼠标的全局坐标
let baseX = 0, baseY = 0;     // 按下时窗口的位置
let curX = 0, curY = 0;       // 当前计算出的窗口位置
let lastX = 0, lastY = 0;
let rafId = null;

function screenX(e) { return Number.isFinite(e.screenX) ? e.screenX : e.clientX; }
function screenY(e) { return Number.isFinite(e.screenY) ? e.screenY : e.clientY; }

ball.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  try { ball.setPointerCapture(e.pointerId); } catch (err) {}
  dragging = true;
  moved = false;
  startX = screenX(e);
  startY = screenY(e);
  // 同步取位：按下瞬间拿到基准，无异步竞态
  const b = api.getBounds();
  if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) {
    baseX = b.x; baseY = b.y;
  } else {
    baseX = 0; baseY = 0;
  }
  curX = baseX; curY = baseY;
  lastX = baseX; lastY = baseY;
});

window.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = screenX(e) - startX;
  const dy = screenY(e) - startY;
  if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
  if (!moved) return;
  curX = baseX + dx;
  curY = baseY + dy;
  // rAF 节流：每帧最多一次，且位置未变则不发
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = null;
    if (Math.round(curX) !== lastX || Math.round(curY) !== lastY) {
      lastX = Math.round(curX);
      lastY = Math.round(curY);
      api.setPosition(curX, curY);
    }
  });
});

window.addEventListener('pointerup', () => {
  if (!dragging) return;
  dragging = false;
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
  if (moved) {
    api.setPosition(curX, curY);
    api.commitPos();   // 松手才写盘
  } else {
    api.restore();     // 未拖动视为点击，恢复画板
  }
});
