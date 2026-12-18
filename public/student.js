'use strict';
const socket = io();
const KEY = 'draw-seat'; // 새로고침하거나 잠깐 끊겨도 같은 자리로 돌아오게 함
let seat = JSON.parse(sessionStorage.getItem(KEY) || 'null');
let st = null; // 서버가 보낸 내 상태
let strokes = []; // 지금 종이에 있는 선
let papers = []; // 투표할 그림
let color = 0;
let pen = 1;
let live = null; // 지금 긋고 있는 선
let cx = null;
let base = null; // 내가 이번에 그린 것을 뺀 그림 (지울 때 빨리 다시 그리려고 따로 둠)
let erasing = false;
let past = []; // 취소용: 동작하기 전의 내 선들

const canvas = $('canvas');
const VIEWS = ['joinView', 'lobbyView', 'drawView', 'titleView', 'voteView', 'waitView'];
const go = (v) => VIEWS.forEach((x) => show(x, x === v));
function leave(msg) {
  seat = st = null;
  sessionStorage.removeItem(KEY);
  $('joinError').textContent = msg || '';
  go('joinView');
}

// ── 들어가기 ──
$('codeInput').value = new URLSearchParams(location.search).get('code') || '';
$('joinForm').onsubmit = (e) => {
  e.preventDefault();
  socket.emit('join', { code: $('codeInput').value, name: $('nameInput').value }, (r) => {
    $('joinError').textContent = r.error || '';
    if (r.ok) sessionStorage.setItem(KEY, JSON.stringify((seat = { code: r.code, token: r.token })));
  });
};
socket.on('connect', () => {
  show('offline', false);
  if (seat) socket.emit('join', seat, (r) => r.error && leave(r.error));
  else go('joinView');
});
socket.on('disconnect', () => {
  live = null;
  show('offline', true);
});
socket.on('out', leave);

// ── 상태에 따라 화면 바꾸기 ──
socket.on('state', (s) => {
  const fresh = !st || st.phase !== s.phase || st.turn !== s.turn;
  st = s;
  if (s.strokes) strokes = s.strokes;
  if (s.papers) papers = s.papers;
  setClock(s);
  if (s.phase === 'lobby') return lobby();
  if (s.phase === 'vote') return vote(fresh || !!s.papers);
  if (!s.seated) return wait('지금 판이 진행 중이에요', '다음 판부터 함께 그려요. 전자칠판을 봐 주세요.');
  if (s.phase === 'draw' || s.phase === 'pass') return draw(!!s.strokes);
  if (s.phase === 'title') return title(fresh, !!s.strokes);
  if (s.phase === 'gallery') return wait('전시회가 열렸어요', '전자칠판을 봐 주세요.', true);
  const won = (s.won || []).map((k) => AWARDS[k]).join(', ');
  wait(won ? '축하해요!' : '투표 결과가 나왔어요', won ? `내 종이가 '${won}'으로 뽑혔어요.` : '전자칠판을 봐 주세요.', true);
});

function lobby() {
  go('lobbyView');
  $('lobbyName').textContent = st.me.name;
  $('mates').textContent = st.mates.join(' → ');
  const box = $('groupPick');
  box.replaceChildren();
  for (let g = 1; g <= st.groups; g++) {
    const b = button(`${g}모둠`, 'group-btn', () => socket.emit('group', g));
    b.setAttribute('aria-pressed', g === st.me.g);
    box.append(b);
  }
}
function wait(head, text, withPaper = false) {
  go('waitView');
  $('waitTitle').textContent = head;
  $('waitText').textContent = text;
  show('waitCanvas', withPaper);
  $('waitCaption').textContent = withPaper ? st.title || '제목 없는 그림' : '';
  if (withPaper) paint($('waitCanvas'), strokes);
}

// ── 그리기 ──
const ERASER_HINT = '지우개는 이번에 내가 그린 것만 지워요.';
const ERASER = [12, 26, 50]; // 굵기별 지우개 반지름
let hint = '';
function draw(redraw) {
  go('drawView');
  const mine = st.owner === st.me.name;
  $('drawTitle').textContent = st.turn === 0 ? '간단한 모양 하나만 그려요' : mine ? '내 종이에 이어 그려요' : `${st.owner}의 종이에 이어 그려요`;
  hint = st.turn === 0 ? '동그라미나 구불구불한 선이면 충분해요.' : `${st.turns}번 중 ${st.turn + 1}번째예요. ${st.turn + 1 < st.turns ? `다음은 ${st.to}에게 넘어가요.` : '이번이 마지막이에요.'}`;
  $('drawHint').textContent = erasing ? ERASER_HINT : hint;
  const cover = st.phase === 'pass' ? (st.turn + 1 < st.turns ? `종이가 ${st.to}에게 넘어가요` : '내 종이가 돌아와요') : st.paused ? '잠깐 멈췄어요. 선생님을 봐 주세요.' : '';
  if (cover) finish();
  show('drawClock', st.phase !== 'pass');
  $('cover').textContent = cover;
  show('cover', !!cover);
  if (redraw) {
    live = null;
    past = [];
    setEraser(false);
    repaint(true);
  }
  tools();
}
const myStrokes = () => strokes.filter((s) => s.p === st.me.id && s.t === st.turn);
function tools() {
  const on = st.phase === 'draw' && !st.paused;
  $('undoBtn').disabled = !on || !past.length;
  $('eraserBtn').disabled = $('clearBtn').disabled = !on || !myStrokes().length;
}
/** 내 선만 다시 그림. all: 친구들이 그린 바탕까지 새로 그림 */
function repaint(all) {
  const mine = myStrokes();
  if (all) {
    base = document.createElement('canvas');
    paint(base, strokes.filter((s) => !mine.includes(s)), canvas.clientWidth);
  }
  cx = setup(canvas, canvas.clientWidth);
  cx.drawImage(base, 0, 0, PAPER_W, PAPER_H);
  for (const s of mine) drawStroke(cx, s);
}
function setMine(list) {
  const mine = new Set(myStrokes());
  strokes = strokes.filter((s) => !mine.has(s)).concat(list);
  repaint();
}
function sendMine() {
  socket.emit('mine', { t: st.turn, list: myStrokes().map(({ c, w, d }) => ({ c, w, d })) });
  tools();
}
function setEraser(on) {
  erasing = on;
  $('eraserBtn').setAttribute('aria-pressed', on);
  $('drawHint').textContent = on ? ERASER_HINT : hint;
  // 지워지는 크기를 동그라미 커서로 보여 줌
  const r = Math.max(4, Math.round((ERASER[pen] * canvas.clientWidth) / PAPER_W));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${2 * r + 2}" height="${2 * r + 2}"><circle cx="${r + 1}" cy="${r + 1}" r="${r}" fill="rgba(255,255,255,.6)" stroke="black"/></svg>`;
  canvas.style.cursor = on ? `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${r + 1} ${r + 1}, crosshair` : '';
}
function radio(box, items, get, set) {
  items.forEach(({ label, node }, i) => {
    const b = button(node, '', () => {
      set(i);
      [...box.children].forEach((x, j) => x.setAttribute('aria-checked', j === get()));
    });
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-checked', i === get());
    box.append(b);
  });
}
radio($('colors'), PALETTE.map(([label, hex]) => {
  const node = el('i');
  node.style.background = hex;
  return { label, node };
}), () => color, (i) => {
  color = i;
  setEraser(false); // 색을 고르면 다시 그리기
});
radio($('pens'), ['가늘게', '보통', '굵게'].map((label, i) => {
  const node = el('i');
  node.style.width = node.style.height = `${[6, 13, 24][i]}px`;
  return { label, node };
}), () => pen, (i) => {
  pen = i;
  setEraser(erasing);
});

function at(e) {
  const r = canvas.getBoundingClientRect();
  const lim = (v, hi) => Math.round(Math.min(hi, Math.max(0, v)));
  return [lim(((e.clientX - r.left) / r.width) * PAPER_W, PAPER_W), lim(((e.clientY - r.top) / r.height) * PAPER_H, PAPER_H)];
}
function begin(x, y) {
  live = { p: st.me.id, t: st.turn, c: color, w: pen, d: [x, y], x, y };
  drawStroke(cx, live);
}
canvas.onpointerdown = (e) => {
  if (!st || st.phase !== 'draw' || st.paused || live || e.button || !socket.connected) return;
  canvas.setPointerCapture(e.pointerId);
  const before = myStrokes();
  const [x, y] = at(e);
  if (erasing) {
    live = { erase: true, before, x, y };
    rub(x, y);
  } else {
    past.push(before);
    begin(x, y);
  }
  live.pointer = e.pointerId;
};
canvas.onpointermove = (e) => {
  if (!live || e.pointerId !== live.pointer) return;
  const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  for (const q of list.length ? list : [e]) {
    const [x, y] = at(q);
    if (Math.hypot(x - live.x, y - live.y) < 3) continue;
    if (live.erase) {
      rub(x, y);
      continue;
    }
    drawStroke(cx, { c: live.c, w: live.w, d: [live.x, live.y, x - live.x, y - live.y] });
    live.d.push(x - live.x, y - live.y);
    live.x = x;
    live.y = y;
    if (live.d.length >= 1000) { // 긴 선은 나눠 보내서 중간에 끊겨도 덜 잃어버리게
      const { pointer } = live;
      finish();
      begin(x, y);
      live.pointer = pointer;
    }
  }
};
canvas.onpointerup = canvas.onpointercancel = finish;
/** 지난 자리에서 (x, y)까지 문지름 */
function rub(x, y) {
  let hit = false;
  const left = myStrokes().flatMap((s) => {
    const parts = cutStroke(s, live.x, live.y, x, y, ERASER[pen] + PEN[s.w] / 2);
    hit ||= !!parts;
    return parts || [s];
  });
  live.x = x;
  live.y = y;
  if (!hit) return;
  live.hit = true;
  setMine(left);
}
function finish() {
  if (!live) return;
  if (live.erase) {
    const { hit, before } = live;
    live = null;
    if (!hit) return;
    past.push(before);
    return sendMine();
  }
  const { p, t, c, w, d } = live;
  live = null;
  strokes.push({ p, t, c, w, d });
  socket.emit('stroke', { t, c, w, d });
  tools();
}
$('eraserBtn').onclick = () => setEraser(!erasing);
$('undoBtn').onclick = () => {
  if (live || !past.length) return;
  setMine(past.pop());
  sendMine();
};
$('clearBtn').onclick = () => {
  if (live) return;
  past.push(myStrokes());
  setMine([]);
  sendMine();
};
addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && st && st.phase === 'draw') {
    e.preventDefault();
    $('undoBtn').click();
  }
});
addEventListener('resize', () => {
  if (!st || live) return;
  if (st.phase !== 'draw' && st.phase !== 'pass') return;
  repaint(true);
  setEraser(erasing);
});

// ── 제목 ──
function title(fresh, redraw) {
  go('titleView');
  if (fresh) {
    $('titleInput').value = st.title;
    $('storyInput').value = st.story;
    $('titleSaved').textContent = st.title ? '제목을 붙였어요. 바꿔도 돼요.' : '';
  }
  if (redraw) paint($('titleCanvas'), strokes);
}
$('titleForm').onsubmit = (e) => {
  e.preventDefault();
  socket.emit('title', { title: $('titleInput').value, story: $('storyInput').value }, (r) => {
    $('titleSaved').textContent = r.error || '제목을 붙였어요. 바꿔도 돼요.';
    if (!r.ok) return;
    $('titleInput').value = r.title;
    $('storyInput').value = r.story;
  });
};

// ── 투표 ──
function vote(rebuild) {
  go('voteView');
  const grid = $('voteGrid');
  if (rebuild) {
    grid.replaceChildren(...papers.map((x) => {
      const cv = el('canvas', 'paper');
      const btns = Object.entries(AWARDS).map(([kind, label]) => {
        const b = button(label, 'vote-btn', () => socket.emit('vote', { kind, id: x.id }));
        b.dataset.kind = kind;
        b.dataset.id = x.id;
        return b;
      });
      return el('figure', '', [cv, el('figcaption', 'caption', x.title || '제목 없는 그림'), el('div', 'vote-btns', btns)]);
    }));
    [...grid.querySelectorAll('canvas')].forEach((cv, i) => paint(cv, papers[i].strokes));
  }
  for (const b of grid.querySelectorAll('.vote-btn')) b.setAttribute('aria-pressed', st.voted[b.dataset.kind] === b.dataset.id);
}
