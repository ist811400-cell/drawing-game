'use strict';
const KEY = 'draw-room';
let room = JSON.parse(localStorage.getItem(KEY) || 'null'); // { code, key }
let st = null;
const login = (msg = '') => {
  localStorage.removeItem(KEY);
  room = null;
  $('loginError').textContent = msg;
  show('loginView', true);
  show('hostView', false);
};
const { socket, art } = connectHost(() => room, {
  onGone: () => login('이전 방이 없어졌어요. 새로 만들어 주세요.'),
  onInfo(i) {
    $('link').textContent = i.status === 'starting' ? '학생용 인터넷 주소를 만드는 중이에요…' : i.url || '주소를 찾지 못했어요. 인터넷 연결을 확인하세요.';
    if (i.url && i.status !== 'on') $('link').append(el('small', '', ' (같은 와이파이에서만 열려요)'));
  },
  onStrokes(id) {
    for (const cv of document.querySelectorAll('#art canvas')) if (!id || cv.dataset.id === id) paint(cv, art.get(cv.dataset.id) || []);
  },
  onHost: render,
});
socket.on('connect', () => {
  show('offline', false);
  if (!room) show('loginView', true);
});
socket.on('disconnect', () => show('offline', true));

const pin = new URLSearchParams(location.hash.slice(1)).get('pin');
if (pin) {
  $('pinInput').value = pin; // 시작하기.bat 이 연 화면
  history.replaceState(null, '', location.pathname);
}
$('loginForm').onsubmit = (e) => {
  e.preventDefault();
  socket.emit('host:create', $('pinInput').value.trim(), (r) => {
    $('loginError').textContent = r.error || '';
    if (r.ok) localStorage.setItem(KEY, JSON.stringify((room = { code: r.code, key: r.key })));
  });
};
const send = (ev, data) => socket.emit(`host:${ev}`, data, (r) => ($('error').textContent = r.error || ''));
$('boardBtn').onclick = () => window.open(`/board#${room.code}.${room.key}`, 'draw-board');
$('shuffleBtn').onclick = () => send('shuffle');
$('groups').onchange = $('secs').onchange = () => send('set', { groups: Number($('groups').value), secs: Number($('secs').value) });

// 단계: [제목, 안내, 다음으로 가는 버튼]
const TEXT = {
  lobby: ['학생을 기다리고 있어요', '모두 들어오고 모둠이 정해지면 시작하세요.', '시작하기'],
  draw: ['', '모두 다 그렸으면 시간이 남아도 넘길 수 있어요.', '지금 넘기기'],
  pass: ['종이를 넘기는 중이에요', '', ''],
  title: ['제목을 짓고 있어요', '시간이 끝나도 저절로 넘어가지 않아요. 그림을 확인한 뒤 전시를 시작하세요.', '전시 시작'],
  gallery: ['전시 중이에요', '전자칠판에서 그림을 누르면 그린 순서대로 다시 보여 줘요.', '투표 시작'],
  vote: ['투표 중이에요', '', '결과 발표'],
  result: ['결과를 발표했어요', '새 판을 시작하면 지금 그림은 사라져요. 남기려면 먼저 저장하세요.', ''],
};
const FLOW = { lobby: '모이기', draw: '그리기', title: '제목 짓기', gallery: '전시', vote: '투표', result: '결과' };
let audio = null;
function chime() {
  try {
    audio ||= new AudioContext();
    [660, 880].forEach((f, i) => {
      const o = audio.createOscillator();
      const g = audio.createGain();
      const t = audio.currentTime + i * 0.18;
      o.frequency.value = f;
      g.gain.setValueAtTime(0.25, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
      o.connect(g).connect(audio.destination);
      o.start(t);
      o.stop(t + 0.5);
    });
  } catch {} // 소리가 안 나도 진행에는 문제없음
}

function render(s) {
  const was = st;
  st = s;
  show('loginView', false);
  show('hostView', true);
  setClock(s);
  $('code').textContent = s.code;
  const [head, hint, go] = TEXT[s.phase];
  $('phaseTitle').textContent = s.phase === 'draw' ? `${s.turns}번 중 ${s.turn + 1}번째 그리는 중` : head;
  $('phaseHint').textContent = s.phase === 'vote' ? `${s.voters}명이 투표했어요.` : hint;
  show('clock', ['draw', 'title'].includes(s.phase));
  show('setup', s.phase === 'lobby');
  show('artPanel', s.papers.length > 0);
  if (was && was.phase === 'draw' && s.phase === 'pass') chime();

  const now = s.phase === 'pass' ? 'draw' : s.phase;
  $('flow').replaceChildren(...Object.entries(FLOW).map(([k, label]) => el('li', k === now ? 'now' : '', label)));

  const acts = [];
  if (go) acts.push(button(go, 'btn main', () => send(s.phase === 'lobby' ? 'start' : 'next')));
  if (s.phase === 'draw') acts.push(button(s.paused ? '계속하기' : '잠깐 멈추기', 'btn', () => send('pause')));
  if (s.phase === 'draw') acts.push(button('그만 돌리고 제목 짓기', 'btn', () => confirm('남은 차례를 건너뛰고 종이를 주인에게 돌려줄까요?') && send('finish')));
  if (['draw', 'title'].includes(s.phase)) acts.push(button('15초 더', 'btn', () => send('plus')));
  if (['gallery', 'vote', 'result'].includes(s.phase)) acts.push(button('인쇄하거나 PDF로 저장', 'btn', printAll));
  if (s.phase !== 'lobby') acts.push(button('새 판', 'btn', () => confirm('지금 그림이 모두 사라져요. 새 판을 준비할까요?') && send('lobby')));
  // 학생이 투표할 때마다 버튼이 새로 만들어져 클릭이 씹히지 않게, 바뀔 때만 다시 만듦
  const sig = `${s.phase}${s.paused}`;
  if ($('actions').dataset.sig !== sig) {
    $('actions').dataset.sig = sig;
    $('actions').replaceChildren(...acts);
  }

  if (document.activeElement !== $('groups')) $('groups').value = s.groups;
  if (document.activeElement !== $('secs')) $('secs').value = s.secs;
  const by = Array.from({ length: s.groups }, (_, i) => s.players.filter((p) => p.g === i + 1));
  const turns = Math.max(0, ...by.map((l) => l.length));
  const min = Math.round((s.firstSec + (turns - 1) * s.secs + turns * 2 + s.titleSec) / 60);
  $('estimate').textContent = turns > 1 ? `${turns}번 돌리고 제목까지 약 ${min}분 걸려요.` : '';

  $('count').textContent = `${s.players.filter((p) => p.on).length}명`;
  $('roster').replaceChildren(...by.map((list, i) => el('div', 'team', [
    el('b', '', `${i + 1}모둠`),
    ...list.map((p) => {
      const b = button(p.name, p.on ? 'name' : 'name off', () => confirm(`${p.name} 학생을 방에서 내보낼까요?`) && send('kick', p.id));
      b.title = p.on ? '누르면 내보낼 수 있어요' : '연결이 끊겼어요';
      return b;
    }),
  ])));

  const ids = s.papers.map((x) => x.id).join();
  if ($('art').dataset.ids !== ids) {
    $('art').dataset.ids = ids;
    $('art').replaceChildren(...s.papers.map((x) => {
      const cv = el('canvas', 'paper');
      cv.dataset.id = x.id;
      return el('figure', '', [cv, el('figcaption'), button('', 'btn tiny', () => send('hide', x.id))]);
    }));
    for (const cv of document.querySelectorAll('#art canvas')) paint(cv, art.get(cv.dataset.id) || []);
  }
  [...$('art').children].forEach((fig, i) => {
    const x = s.papers[i];
    fig.classList.toggle('is-hidden', x.hidden);
    fig.children[1].textContent = `${x.g}모둠 ${x.owner}${x.title ? `: ${x.title}` : ''}`;
    fig.children[2].textContent = x.hidden ? '다시 보이기' : '숨기기';
  });
}

async function printAll() {
  $('print').replaceChildren(...st.papers.filter((x) => !x.hidden).map((x) => {
    const strokes = art.get(x.id) || [];
    const cv = el('canvas');
    paint(cv, strokes, 1000);
    const img = el('img');
    img.src = cv.toDataURL();
    const who = [...new Set(strokes.map((s) => st.names[s.p]))].join(', ');
    return el('figure', '', [img, el('h2', '', x.title || '제목 없는 그림'), el('p', '', x.story), el('p', 'quiet', `${x.g}모둠 ${who}`)]);
  }));
  await Promise.all([...$('print').querySelectorAll('img')].map((i) => i.decode()));
  print();
}
