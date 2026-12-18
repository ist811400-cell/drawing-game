'use strict';
const [code, key] = location.hash.slice(1).split('.');
let st = null;
let spotN = -1; // 마지막으로 처리한 '크게 보기' 번호
let stop = () => {};

const { socket, art } = connectHost(() => ({ code, key }), {
  onGone() {
    for (const v of ['lobby', 'show', 'spot', 'stageClock', 'steps']) show(v, false);
    show('stage', true);
    $('stageTitle').textContent = '방을 찾을 수 없어요';
    $('stageText').textContent = "선생님 화면에서 '전자칠판 화면 열기'를 다시 눌러 주세요.";
  },
  onInfo(i) {
    $('url').textContent = i.status === 'starting' ? '주소를 만드는 중이에요…' : (i.url || '').replace('https://', '');
    show('qr', !!i.qr);
    if (i.qr) $('qr').src = i.qr;
  },
  onStrokes() {}, // 그리는 중에는 전자칠판에 그림을 보여 주지 않음 (전시 때 깜짝 공개)
  onHost: render,
});
socket.on('connect', () => show('offline', false));
socket.on('disconnect', () => show('offline', true));

const WALL = ['gallery', 'vote', 'result'];
const visible = () => st.papers.filter((x) => !x.hidden);
const spot = (id) => socket.emit('host:spot', id);

function render(s) {
  const was = st;
  st = s;
  setClock(s);
  const stage = ['draw', 'pass', 'title'].includes(s.phase);
  const wall = WALL.includes(s.phase);
  show('lobby', s.phase === 'lobby');
  show('stage', stage);
  show('show', wall);
  if (s.phase === 'lobby') {
    $('code').textContent = s.code;
    $('teams').replaceChildren(...Array.from({ length: s.groups }, (_, i) => el('div', 'b-team', [
      el('b', '', `${i + 1}모둠`),
      el('span', '', s.players.filter((p) => p.g === i + 1 && p.on).map((p) => p.name).join(' → ')),
    ])));
  }
  if (stage) {
    const first = s.turn === 0;
    const [head, text] = {
      draw: first
        ? ['간단한 모양 하나만 그려요', '동그라미나 구불구불한 선이면 충분해요']
        : ['친구 그림에 이어 그려요', '말하지 않고 그려요. 친구 그림을 덮지 않아요.'],
      pass: ['옆으로 넘겨요!', '크롬북은 그대로 두세요. 종이가 저절로 넘어가요.'],
      title: ['내 종이에 제목을 지어 주세요', `${s.papers.filter((x) => x.title).length}명이 제목을 붙였어요`],
    }[s.phase];
    $('stageTitle').textContent = head;
    $('stageText').textContent = text;
    show('stageClock', s.phase !== 'pass');
    show('steps', s.phase !== 'title');
    $('steps').replaceChildren(...Array.from({ length: s.turns }, (_, i) => el('li', i < s.turn ? 'done' : i === s.turn ? 'now' : '', String(i + 1))));
  }
  if (wall) {
    $('showTitle').textContent = {
      gallery: '우리 반 이어 그리기 전시회',
      vote: `크롬북에서 투표하세요 (${s.voters}명 투표함)`,
      result: '투표 결과',
    }[s.phase];
    show('goBtn', s.phase !== 'result');
    show('oneBtn', s.phase === 'gallery' && visible().length > 0);
    $('goBtn').textContent = s.phase === 'gallery' ? '투표 시작' : '결과 발표';
    const sig = (x) => JSON.stringify([x.phase, x.winners, x.papers.map((p) => [p.id, p.hidden])]);
    if (!was || sig(was) !== sig(s)) drawWall();
  }
  if (s.spot.n !== spotN) {
    spotN = s.spot.n;
    openSpot(wall ? s.papers.find((x) => x.id === s.spot.id) : null);
  }
}

function card(x, withOwner) {
  const cv = el('canvas', 'paper');
  cv.dataset.id = x.id;
  const b = button([cv, el('span', 'caption', x.title || '제목 없는 그림')], 'card', () => spot(x.id));
  if (withOwner) b.append(el('span', 'owner', `${x.owner}의 종이`));
  return b;
}
/** 그림 n장이 스크롤 없이 가장 크게 들어가는 너비 */
function fitWidth(n) {
  const wall = $('wall');
  const W = wall.clientWidth;
  const H = innerHeight - wall.offsetTop - 24;
  const gap = 22;
  const extra = 66; // 카드 여백과 제목 한 줄
  let best = 0;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    best = Math.max(best, Math.min((W - gap * (cols - 1)) / cols, ((H - gap * (rows - 1)) / rows - extra) / 0.7));
  }
  return Math.max(240, Math.floor(best));
}
function drawWall() {
  const list = visible();
  const won = [];
  if (st.phase === 'result') {
    for (const [kind, label] of Object.entries(AWARDS)) {
      const { ids, count } = st.winners[kind];
      for (const id of ids) won.push(el('div', 'winner', [el('h2', '', `${label} (${count}표)`), card(list.find((x) => x.id === id), true)]));
    }
  }
  $('wall').classList.toggle('few', won.length > 0);
  $('wall').replaceChildren(...(won.length ? won : list.map((x) => card(x))));
  $('wall').style.gridTemplateColumns = won.length ? '' : `repeat(auto-fill, ${fitWidth(list.length)}px)`;
  for (const cv of $('wall').querySelectorAll('canvas')) paint(cv, art.get(cv.dataset.id) || []);
}
addEventListener('resize', () => st && WALL.includes(st.phase) && drawWall());

function openSpot(x) {
  stop();
  show('spot', !!x);
  if (!x) return;
  const strokes = art.get(x.id) || [];
  $('spotTitle').textContent = x.title || '제목 없는 그림';
  $('spotOwner').textContent = `${x.owner}의 종이`;
  $('spotStory').textContent = x.story;
  const rows = new Map([...new Set(strokes.map((s) => s.p))].map((id) => [id, el('li', '', st.names[id])]));
  $('spotWho').replaceChildren(...rows.values());
  stop = replay($('spotCanvas'), strokes, (id) => rows.forEach((li, k) => li.classList.toggle('now', k === id)));
}
const step = (d) => {
  const list = visible();
  const i = list.findIndex((x) => x.id === st.spot.id);
  spot(list[(i + d + list.length) % list.length].id);
};
$('oneBtn').onclick = () => spot(visible()[0].id);
$('goBtn').onclick = () => socket.emit('host:next');
$('newBtn').onclick = () => confirm('지금 그림이 모두 사라져요. 새 판을 준비할까요?') && socket.emit('host:lobby');
$('prevBtn').onclick = () => step(-1);
$('nextBtn').onclick = () => step(1);
$('againBtn').onclick = () => spot(st.spot.id);
$('closeBtn').onclick = () => spot(null);
addEventListener('keydown', (e) => {
  if (!st || !st.spot.id) return;
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
  if (e.key === 'Escape') spot(null);
});
