'use strict';
// 학생·선생님·전자칠판 화면이 함께 쓰는 것: 종이에 그리기, 다시 보기, 시계
const PAPER_W = 1000;
const PAPER_H = 700;
const PALETTE = [
  ['검정', '#2b2b2b'], ['빨강', '#e23d2e'], ['주황', '#f58220'], ['노랑', '#f2b90c'], ['연두', '#8cc63f'], ['초록', '#23853f'],
  ['하늘', '#38a9e0'], ['파랑', '#2456c7'], ['보라', '#7d4cc2'], ['분홍', '#f27fa9'], ['갈색', '#8a5a34'], ['살구', '#f3bd95'],
];
const PEN = [7, 15, 34]; // 가는 선도 교실 뒤에서 보이게
const AWARDS = { fun: '가장 웃긴 그림', title: '제목을 제일 잘 지은 그림' };

const $ = (id) => document.getElementById(id);
const show = (id, on) => $(id).classList.toggle('hidden', !on);
/** el('div', 'cls', '글자' 또는 [자식…]) */
function el(tag, cls, kids) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (kids != null) e.append(...[].concat(kids));
  return e;
}
function button(label, cls, onclick) {
  const b = el('button', cls, label);
  b.type = 'button';
  b.onclick = onclick;
  return b;
}

// ── 그림 ──
function setup(canvas, width) {
  const w = Math.round(width * (window.devicePixelRatio || 1));
  canvas.width = w;
  canvas.height = Math.round((w * PAPER_H) / PAPER_W);
  const c = canvas.getContext('2d');
  c.setTransform(w / PAPER_W, 0, 0, w / PAPER_W, 0, 0);
  c.lineCap = c.lineJoin = 'round';
  return c;
}
function drawStroke(c, s, upto = s.d.length) {
  let x = s.d[0];
  let y = s.d[1];
  c.strokeStyle = PALETTE[s.c][1];
  c.lineWidth = PEN[s.w];
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(x, y);
  for (let i = 2; i < upto; i += 2) c.lineTo((x += s.d[i]), (y += s.d[i + 1]));
  c.stroke();
}
function paint(canvas, strokes, width = canvas.clientWidth || 320) {
  const c = setup(canvas, width);
  for (const s of strokes) drawStroke(c, s);
  return c;
}
/** 그린 순서대로 다시 보여 줌. onWho(학생 id)는 그리는 사람이 바뀔 때 불림. 멈추는 함수를 돌려줌 */
function replay(canvas, strokes, onWho) {
  const c = setup(canvas, canvas.clientWidth);
  const total = strokes.reduce((n, s) => n + s.d.length, 0);
  const ms = Math.min(14000, Math.max(3000, total * 2.5));
  const t0 = performance.now();
  let raf = 0;
  let i = 0; // 다 그린 선의 수
  let before = 0; // 다 그린 선들의 길이
  let who = null;
  const tell = (p) => p !== who && onWho((who = p));
  const frame = (now) => {
    const goal = Math.min(1, (now - t0) / ms) * total;
    while (i < strokes.length) {
      const s = strokes[i];
      tell(s.p);
      const part = Math.min(s.d.length, Math.max(2, Math.floor((goal - before) / 2) * 2));
      drawStroke(c, s, part);
      if (part < s.d.length || before + s.d.length > goal) break;
      before += s.d.length;
      i++;
    }
    if (i < strokes.length && goal < total) raf = requestAnimationFrame(frame);
    else {
      for (; i < strokes.length; i++) drawStroke(c, strokes[i]);
      tell(null);
    }
  };
  raf = requestAnimationFrame(frame);
  return () => cancelAnimationFrame(raf);
}

// ── 남은 시간: 화면의 [data-clock] 을 모두 갱신 ──
const clock = { end: 0, left: 0, paused: false };
function setClock(s) {
  clock.end = Date.now() + s.remain;
  clock.left = s.remain;
  clock.paused = s.paused;
  tickClock();
}
const secondsLeft = () => Math.ceil(Math.max(0, clock.paused ? clock.left : clock.end - Date.now()) / 1000);
function tickClock() {
  const n = secondsLeft();
  for (const e of document.querySelectorAll('[data-clock]')) {
    e.textContent = clock.paused ? '멈춤' : n >= 100 ? `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}` : String(n);
    e.classList.toggle('late', n <= 10);
  }
}
setInterval(tickClock, 200);

// ── 선생님·전자칠판 공통: 방 연결과 그림 보관 ──
function connectHost(key, { onHost, onInfo, onStrokes, onGone }) {
  const socket = io();
  const art = new Map(); // 종이 id -> 선 목록
  socket.on('connect', () => {
    const k = key();
    if (k) socket.emit('host:join', k, (r) => r.error && onGone(r.error));
  });
  socket.on('strokes', (list) => {
    art.clear();
    for (const x of list) art.set(x.id, x.strokes);
    onStrokes(null);
  });
  socket.on('stroke', ({ id, s }) => {
    if (!art.has(id)) return;
    art.get(id).push(s);
    onStrokes(id);
  });
  socket.on('redraw', ({ id, strokes }) => {
    art.set(id, strokes);
    onStrokes(id);
  });
  socket.on('host', onHost);
  socket.on('info', onInfo);
  setInterval(() => fetch('/healthz').catch(() => {}), 5 * 60 * 1000); // 무료 서버가 수업 중에 잠들지 않게
  return { socket, art };
}
