'use strict';
/*
 * 이어 그리기 서버
 * 학생: /   선생님: /teacher   전자칠판: /board (선생님 화면의 버튼으로 엶)
 * 모든 기록은 메모리에만 있고, 서버를 끄면 사라집니다.
 */
const express = require('express');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { spawn, exec } = require('child_process');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const mod = require('./moderation');

const PORT = Number(process.env.PORT) || 3003;
const PUBLIC_URL = String(process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
const ON_CLOUD = !!process.env.RENDER || !!PUBLIC_URL;
const PIN_FROM_ENV = /^\d{4,12}$/.test(process.env.TEACHER_PIN || '');
const TEACHER_PIN = PIN_FROM_ENV ? process.env.TEACHER_PIN : String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const USE_TUNNEL = !ON_CLOUD && process.env.TUNNEL !== '0';
const OPEN_BROWSER = !ON_CLOUD && process.env.OPEN_BROWSER !== '0';

const MAX_PLAYERS = 40;
const FIRST_SEC = 30; // 첫 차례(간단한 모양 그리기)는 짧게
const PASS_MS = 2000; // 종이가 넘어가는 시간. 늦게 도착한 선도 이때까지 받음
const TITLE_SEC = 90;
const IDLE_MS = 60 * 60 * 1000; // 아무도 없는 방을 지우기까지
const COLORS = 12; // public/common.js 의 PALETTE 와 같아야 함
const WIDTHS = 3;
const STROKES_PER_TURN = 400;
const POINTS_PER_TURN = 20000;

const app = express();
const server = http.createServer(app);
const io = new Server(server, { perMessageDeflate: { threshold: 4096 } });
const view = (f) => (_req, res) => res.sendFile(path.join(__dirname, 'views', f));
app.get('/teacher', view('teacher.html'));
app.get('/board', view('board.html'));
app.get('/healthz', (_req, res) => res.type('text').send('ok'));
app.use(express.static(path.join(__dirname, 'public')));

// ───────────── 여러 번 틀리면 잠그기 ─────────────
function makeLimiter(max, windowMs) {
  const hits = new Map();
  return {
    blocked: (k) => {
      const h = hits.get(k);
      if (h && Date.now() - h.start > windowMs) hits.delete(k);
      return !!hits.get(k) && hits.get(k).count >= max;
    },
    hit: (k) => {
      const h = hits.get(k) || { count: 0, start: Date.now() };
      h.count++;
      hits.set(k, h);
    },
  };
}
// 한 학교가 인터넷 주소 하나를 같이 쓰므로 넉넉하게 둠
const pinLimit = makeLimiter(20, 5 * 60 * 1000);
const codeLimit = makeLimiter(150, 60 * 1000);
function clientIp(socket) {
  const h = socket.handshake.headers;
  return h['cf-connecting-ip'] || String(h['x-forwarded-for'] || '').split(',')[0].trim() || socket.handshake.address;
}
function same(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ───────────── 인터넷 주소 (Cloudflare 터널, 다른 교실 게임과 같은 방식) ─────────────
let tunnel = ON_CLOUD ? { status: 'on', url: PUBLIC_URL } : { status: USE_TUNNEL ? 'starting' : 'off', url: null };
function setTunnel(next) {
  tunnel = { ...tunnel, ...next };
  for (const room of rooms.values()) sendInfo(room);
}
function startTunnel() {
  const exe = [
    process.env.CLOUDFLARED,
    path.join(__dirname, 'cloudflared.exe'),
    path.join(__dirname, '..', 'mafia-game', 'cloudflared.exe'),
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
  ].find((p) => p && fs.existsSync(p)) || 'cloudflared';
  const child = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { windowsHide: true });
  const onData = (buf) => {
    const text = String(buf);
    const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m) tunnel.url = m[0];
    if (/Registered tunnel connection/i.test(text) && tunnel.url && tunnel.status !== 'on') {
      setTunnel({ status: 'on' });
      console.log(`\n  인터넷 주소가 준비되었어요 (학생은 이 주소로 접속):\n     ${tunnel.url}\n`);
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('error', () => setTunnel({ status: 'error', url: null }));
  child.on('exit', () => setTunnel({ status: 'error', url: null }));
  const stop = () => {
    try { child.kill(); } catch {}
  };
  process.on('exit', stop);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { stop(); process.exit(0); });
}
function lanUrls() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/vethernet|virtual|vmware|wsl|loopback/i.test(name)) continue;
    for (const a of list) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${PORT}`);
  }
  return out;
}
async function sendInfo(room) {
  const url = tunnel.status === 'on' ? tunnel.url : tunnel.status === 'starting' ? null : lanUrls()[0] || null;
  const qr = url ? await QRCode.toDataURL(`${url}/?code=${room.code}`, { margin: 1, width: 400 }).catch(() => null) : null;
  toHosts(room, 'info', { url, qr, status: tunnel.status, lan: ON_CLOUD ? [] : lanUrls() });
}

// ───────────── 방 ─────────────
const rooms = new Map();
const randId = (n = 6) => crypto.randomBytes(n).toString('hex');
function newRoom() {
  let code;
  do code = String(crypto.randomInt(0, 10000)).padStart(4, '0');
  while (rooms.has(code));
  const room = {
    code, key: randId(16), phase: 'lobby', turn: 0, turns: 0, secs: 60, groups: 4,
    timer: null, onEnd: null, endsAt: 0, left: 0, paused: false,
    players: new Map(), names: {}, seats: {}, papers: [], spot: { id: null, n: 0 }, votes: new Map(),
    hosts: new Set(), seenAt: Date.now(),
  };
  rooms.set(code, room);
  return room;
}
setInterval(() => {
  for (const room of rooms.values()) {
    if (room.hosts.size || [...room.players.values()].some((p) => p.sid)) room.seenAt = Date.now();
    else if (Date.now() - room.seenAt > IDLE_MS) {
      clearTimeout(room.timer);
      rooms.delete(room.code);
    }
  }
}, 60 * 1000).unref();

function setTimer(room, ms, fn) {
  clearTimeout(room.timer);
  room.paused = false;
  room.onEnd = fn;
  room.endsAt = Date.now() + ms;
  room.timer = fn ? setTimeout(fn, ms) : null;
}
const remain = (room) => (room.paused ? room.left : Math.max(0, room.endsAt - Date.now()));
const membersOf = (room, g) => [...room.players.values()].filter((p) => p.g === g);

/** 이번 차례에 이 학생 앞에 있는 종이 (차례마다 옆 사람에게 한 칸씩 넘어감) */
function paperFor(room, p) {
  const seats = room.seats[p.g] || [];
  const i = seats.indexOf(p.id);
  if (i < 0) return null;
  const n = seats.length;
  const t = ['draw', 'pass'].includes(room.phase) ? room.turn : 0; // 다 돌면 내 종이가 돌아옴
  const owner = seats[(((i - t) % n) + n) % n];
  return room.papers.find((x) => x.owner === owner);
}
const canVote = (room, p, paper) => !!paper && !paper.hidden && paper.owner !== p.id;

// ───────────── 진행 ─────────────
function start(room) {
  for (const p of room.players.values()) if (!p.sid) room.players.delete(p.id);
  const seats = {};
  for (let g = 1; g <= room.groups; g++) {
    const ids = membersOf(room, g).map((p) => p.id);
    if (ids.length === 1) return `${g}모둠에 한 명뿐이에요. 모둠을 옮기거나 '골고루 섞기'를 눌러 주세요.`;
    if (ids.length) seats[g] = ids;
  }
  const sizes = Object.values(seats).map((s) => s.length);
  if (!sizes.length) return '아직 들어온 학생이 없어요.';
  room.seats = seats;
  room.names = {};
  room.papers = [];
  for (const [g, ids] of Object.entries(seats)) {
    for (const id of ids) {
      room.names[id] = room.players.get(id).name;
      room.papers.push({ id: randId(), owner: id, g: Number(g), strokes: [], title: '', story: '', hidden: false });
    }
  }
  room.votes.clear();
  room.spot = { id: null, n: 0 };
  room.turns = Math.max(...sizes);
  beginTurn(room, 0);
  return null;
}
function beginTurn(room, t) {
  room.phase = 'draw';
  room.turn = t;
  setTimer(room, (t === 0 ? FIRST_SEC : room.secs) * 1000, () => endTurn(room));
  sync(room, true);
}
function endTurn(room) {
  room.phase = 'pass';
  setTimer(room, PASS_MS, () => {
    if (room.turn + 1 < room.turns) return beginTurn(room, room.turn + 1);
    room.phase = 'title';
    setTimer(room, TITLE_SEC * 1000, null); // 시간이 지나도 선생님이 전시를 시작할 때까지 기다림
    sync(room, true);
  });
  sync(room);
}
function next(room) {
  const steps = { title: 'gallery', gallery: 'vote', vote: 'result' };
  if (room.phase === 'draw') return endTurn(room);
  if (!steps[room.phase]) return;
  room.phase = steps[room.phase];
  room.spot = { id: null, n: room.spot.n + 1 };
  setTimer(room, 0, null);
  sync(room, true);
}
function toLobby(room) {
  room.phase = 'lobby';
  room.papers = [];
  room.seats = {};
  room.votes.clear();
  setTimer(room, 0, null);
  for (const p of room.players.values()) if (!p.sid) room.players.delete(p.id);
  for (const p of room.players.values()) if (!p.g || p.g > room.groups) p.g = 1;
  sync(room, true);
}
function shuffle(room) {
  const list = [...room.players.values()];
  for (let i = list.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  const n = Math.max(1, Math.min(room.groups, Math.floor(list.length / 2))); // 혼자 남는 모둠이 없게
  list.forEach((p, i) => (p.g = (i % n) + 1));
}
function winners(room) {
  const out = {};
  for (const kind of ['fun', 'title']) {
    const count = {};
    for (const v of room.votes.values()) if (v[kind]) count[v[kind]] = (count[v[kind]] || 0) + 1;
    const ids = room.papers.filter((x) => !x.hidden && count[x.id]).map((x) => x.id);
    const max = Math.max(0, ...ids.map((id) => count[id]));
    out[kind] = { ids: ids.filter((id) => count[id] === max), count: max };
  }
  return out;
}

// ───────────── 화면으로 보내기 ─────────────
function toHosts(room, ev, data) {
  for (const sid of room.hosts) io.to(sid).emit(ev, data);
}
function studentView(room, p, full) {
  const paper = paperFor(room, p);
  const v = {
    phase: room.phase, turn: room.turn, turns: room.turns, remain: remain(room), paused: room.paused,
    groups: room.groups, me: { id: p.id, name: p.name, g: p.g }, seated: !!paper,
    mates: membersOf(room, p.g).map((x) => x.name),
  };
  if (paper) {
    v.owner = room.names[paper.owner];
    const seats = room.seats[p.g];
    v.to = room.names[seats[(seats.indexOf(p.id) + 1) % seats.length]]; // 다음에 이 종이를 받을 친구
    v.title = paper.title;
    v.story = paper.story;
    if (full) v.strokes = paper.strokes;
  }
  if (room.phase === 'vote') {
    v.voted = room.votes.get(p.id) || {};
    if (full) v.papers = room.papers.filter((x) => canVote(room, p, x)).map((x) => ({ id: x.id, title: x.title, strokes: x.strokes }));
  }
  if (room.phase === 'result' && paper) {
    const w = winners(room);
    v.won = ['fun', 'title'].filter((k) => w[k].ids.includes(paper.id));
  }
  return v;
}
function hostView(room) {
  return {
    code: room.code, phase: room.phase, turn: room.turn, turns: room.turns, remain: remain(room), paused: room.paused,
    secs: room.secs, groups: room.groups, firstSec: FIRST_SEC, titleSec: TITLE_SEC,
    players: [...room.players.values()].map((p) => ({ id: p.id, name: p.name, g: p.g, on: !!p.sid, seated: !!(room.seats[p.g] || []).includes(p.id) })),
    papers: room.papers.map((x) => ({ id: x.id, g: x.g, owner: room.names[x.owner], title: x.title, story: x.story, hidden: x.hidden })),
    names: room.names, spot: room.spot,
    voters: room.votes.size, winners: room.phase === 'result' ? winners(room) : null,
  };
}
const strokesOf = (room) => room.papers.map((x) => ({ id: x.id, strokes: x.strokes }));
/** full: 그림까지 다시 보냄 (차례가 바뀔 때) */
function sync(room, full = false) {
  for (const p of room.players.values()) if (p.sid) io.to(p.sid).emit('state', studentView(room, p, full));
  if (full) toHosts(room, 'strokes', strokesOf(room));
  toHosts(room, 'host', hostView(room));
}

// ───────────── 들어오는 값 검사 ─────────────
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
/** d: [x, y, dx, dy, dx, dy, …] (1000 x 700 종이 위 좌표) */
function validStroke(s) {
  if (!s || !isInt(s.c, 0, COLORS - 1) || !isInt(s.w, 0, WIDTHS - 1) || !Array.isArray(s.d)) return false;
  if (s.d.length < 2 || s.d.length > 4000 || s.d.length % 2) return false;
  let x = 0;
  let y = 0;
  for (let i = 0; i < s.d.length; i += 2) {
    if (!isInt(s.d[i], -1100, 1100) || !isInt(s.d[i + 1], -1100, 1100)) return false;
    x += s.d[i];
    y += s.d[i + 1];
    if (x < 0 || x > 1000 || y < 0 || y > 700) return false;
  }
  return true;
}
const clean = (v, max) => mod.scan(String(v || '').replace(/\s+/g, ' ').trim().slice(0, max)).masked;

io.on('connection', (socket) => {
  const fn = (f) => (typeof f === 'function' ? f : () => {});
  const ctx = () => {
    const room = rooms.get(socket.data.code);
    const me = room && room.players.get(socket.data.pid);
    return me && me.sid === socket.id ? { room, me } : {};
  };
  const host = () => {
    const room = rooms.get(socket.data.hostCode);
    return room && room.hosts.has(socket.id) ? room : null;
  };

  // ── 학생 ──
  socket.on('join', (m, ack) => {
    ack = fn(ack);
    m = m || {};
    const ip = clientIp(socket);
    if (codeLimit.blocked(ip)) return ack({ error: '방 코드를 너무 많이 틀렸어요. 1분 뒤에 다시 해 주세요.' });
    const room = rooms.get(String(m.code || '').trim());
    if (!room) {
      codeLimit.hit(ip);
      return ack({ error: '그런 방이 없어요. 전자칠판의 방 코드를 다시 확인해 주세요.', gone: true });
    }
    const all = [...room.players.values()];
    let me = m.token && all.find((p) => same(p.token, m.token));
    if (!me) {
      if (m.token && !m.name) return ack({ error: '방에서 나왔어요. 다시 들어와 주세요.', gone: true });
      const name = String(m.name || '').replace(/\s+/g, ' ').trim().slice(0, 8);
      if (!name) return ack({ error: '이름을 써 주세요.' });
      if (mod.scan(name).categories.length) return ack({ error: '쓸 수 없는 이름이에요. 다른 이름을 써 주세요.' });
      const twin = all.find((p) => p.name === name);
      if (twin && twin.sid) return ack({ error: '같은 이름이 이미 있어요. 성을 붙이거나 다른 이름을 써 주세요.' });
      if (twin) me = twin; // 크롬북을 바꿔서 다시 들어온 경우 자리를 이어받음
      else {
        if (all.length >= MAX_PLAYERS) return ack({ error: '방이 가득 찼어요.' });
        // 모둠은 들어온 뒤에 고름. 처음에는 가장 사람이 적은 모둠에 앉힘
        const sizes = Array.from({ length: room.groups }, (_, i) => membersOf(room, i + 1).length);
        me = { id: randId(), token: randId(16), name, g: sizes.indexOf(Math.min(...sizes)) + 1, sid: null };
        room.players.set(me.id, me);
      }
    }
    if (me.sid && me.sid !== socket.id) io.to(me.sid).emit('out', '다른 화면에서 들어와서 여기는 닫혔어요.');
    me.sid = socket.id;
    socket.data.code = room.code;
    socket.data.pid = me.id;
    ack({ ok: true, token: me.token, code: room.code });
    socket.emit('state', studentView(room, me, true));
    sync(room);
  });
  socket.on('group', (g) => {
    const { room, me } = ctx();
    if (!room || room.phase !== 'lobby' || !isInt(g, 1, room.groups) || me.g === g) return;
    me.g = g;
    sync(room);
  });
  /** 지금 내가 그릴 수 있는 종이. 아니면 null */
  const drawing = (room, me, m) => (m && ['draw', 'pass'].includes(room.phase) && !room.paused && m.t === room.turn && paperFor(room, me)) || null;
  const isMine = (room, me) => (s) => s.p === me.id && s.t === room.turn;
  const fits = (list) => list.length <= STROKES_PER_TURN && list.reduce((n, s) => n + s.d.length / 2, 0) <= POINTS_PER_TURN;
  socket.on('stroke', (m) => {
    const { room, me } = ctx();
    if (!room) return;
    const paper = drawing(room, me, m);
    if (!paper || !validStroke(m) || !fits([...paper.strokes.filter(isMine(room, me)), m])) {
      return socket.emit('state', studentView(room, me, true)); // 화면을 서버 상태로 되돌림
    }
    const s = { p: me.id, t: room.turn, c: m.c, w: m.w, d: m.d };
    paper.strokes.push(s);
    toHosts(room, 'stroke', { id: paper.id, s });
  });
  // 지우개·취소: 내가 이번 차례에 그린 선만 통째로 바꿔 끼움 (친구 그림은 건드릴 수 없음)
  socket.on('mine', (m) => {
    const { room, me } = ctx();
    if (!room) return;
    const paper = drawing(room, me, m);
    if (!paper || !Array.isArray(m.list) || !m.list.every(validStroke) || !fits(m.list)) {
      return socket.emit('state', studentView(room, me, true));
    }
    const mine = isMine(room, me);
    paper.strokes = paper.strokes.filter((s) => !mine(s)).concat(m.list.map(({ c, w, d }) => ({ p: me.id, t: room.turn, c, w, d })));
    toHosts(room, 'redraw', { id: paper.id, strokes: paper.strokes });
  });
  socket.on('title', (m, ack) => {
    const { room, me } = ctx();
    const paper = room && room.phase === 'title' && paperFor(room, me);
    if (!paper || !m) return fn(ack)({ error: '지금은 제목을 바꿀 수 없어요.' });
    paper.title = clean(m.title, 20);
    paper.story = clean(m.story, 60);
    fn(ack)({ ok: true, title: paper.title, story: paper.story });
    toHosts(room, 'host', hostView(room));
  });
  socket.on('vote', (m) => {
    const { room, me } = ctx();
    if (!room || room.phase !== 'vote' || !m || !['fun', 'title'].includes(m.kind)) return;
    if (!canVote(room, me, room.papers.find((x) => x.id === m.id))) return;
    room.votes.set(me.id, { ...room.votes.get(me.id), [m.kind]: m.id });
    socket.emit('state', studentView(room, me));
    toHosts(room, 'host', hostView(room));
  });

  // ── 선생님·전자칠판 ──
  const attach = (room, ack) => {
    socket.data.hostCode = room.code;
    room.hosts.add(socket.id);
    ack({ ok: true, code: room.code, key: room.key });
    socket.emit('strokes', strokesOf(room));
    socket.emit('host', hostView(room));
    sendInfo(room);
  };
  socket.on('host:create', (pin, ack) => {
    ack = fn(ack);
    const ip = clientIp(socket);
    if (pinLimit.blocked(ip)) return ack({ error: '비밀번호를 여러 번 틀려서 5분 동안 잠겼어요.' });
    if (!same(pin, TEACHER_PIN)) {
      if (pin) pinLimit.hit(ip);
      return ack({ error: '선생님 비밀번호가 맞지 않아요.' });
    }
    attach(newRoom(), ack);
  });
  socket.on('host:join', (m, ack) => {
    const room = m && rooms.get(String(m.code));
    if (!room || !same(m.key, room.key)) return fn(ack)({ error: '방이 없어졌어요.' });
    attach(room, fn(ack));
  });
  const hostOn = (ev, f) => socket.on(`host:${ev}`, (m, ack) => {
    const room = host();
    if (room) fn(ack)({ error: f(room, m) || null });
  });
  hostOn('set', (room, m) => {
    if (room.phase !== 'lobby' || !m) return;
    if (isInt(m.secs, 15, 180)) room.secs = m.secs;
    if (isInt(m.groups, 1, 10)) {
      room.groups = m.groups;
      for (const p of room.players.values()) if (p.g > m.groups) p.g = m.groups;
    }
    sync(room);
  });
  hostOn('shuffle', (room) => {
    if (room.phase !== 'lobby') return;
    shuffle(room);
    sync(room);
  });
  hostOn('start', (room) => (room.phase === 'lobby' ? start(room) : null));
  hostOn('next', (room) => next(room));
  hostOn('lobby', (room) => toLobby(room));
  // 시간이 모자라면 남은 차례를 건너뛰고 종이를 주인에게 돌려줌
  hostOn('finish', (room) => {
    if (room.phase !== 'draw') return;
    room.turns = room.turn + 1;
    endTurn(room);
  });
  hostOn('pause', (room) => {
    if (room.phase !== 'draw') return;
    if (room.paused) setTimer(room, room.left, room.onEnd);
    else {
      room.left = remain(room);
      clearTimeout(room.timer);
      room.paused = true;
    }
    sync(room);
  });
  hostOn('plus', (room) => {
    if (!['draw', 'title'].includes(room.phase)) return;
    if (room.paused) room.left += 15000;
    else setTimer(room, remain(room) + 15000, room.onEnd);
    sync(room);
  });
  hostOn('spot', (room, id) => {
    if (!['gallery', 'vote', 'result'].includes(room.phase)) return;
    const paper = room.papers.find((x) => x.id === id && !x.hidden);
    room.spot = { id: paper ? paper.id : null, n: room.spot.n + 1 };
    toHosts(room, 'host', hostView(room));
  });
  hostOn('hide', (room, id) => {
    const paper = room.papers.find((x) => x.id === id);
    if (!paper) return;
    paper.hidden = !paper.hidden;
    if (paper.hidden && room.spot.id === id) room.spot = { id: null, n: room.spot.n + 1 };
    if (paper.hidden) for (const v of room.votes.values()) for (const k of ['fun', 'title']) if (v[k] === id) delete v[k];
    sync(room, room.phase === 'vote');
  });
  hostOn('kick', (room, id) => {
    const p = room.players.get(id);
    if (!p) return;
    room.players.delete(id);
    if (p.sid) io.to(p.sid).emit('out', '선생님이 방에서 내보냈어요.');
    sync(room);
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.hostCode);
    if (room) room.hosts.delete(socket.id);
    const c = ctx();
    if (c.room) {
      c.me.sid = null; // 자리는 남겨 두어서 다시 들어오면 이어서 할 수 있음
      sync(c.room);
    }
  });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.log(`\n  [!] ${PORT}번 포트를 이미 쓰고 있어요. 서버 창이 이미 켜져 있는지 확인하세요.\n`);
  else console.log(e);
  process.exit(1);
});
server.listen(PORT, '0.0.0.0', () => {
  if (ON_CLOUD) {
    console.log(`이어 그리기 서버 시작 (포트 ${PORT})  선생님 화면: ${PUBLIC_URL}/teacher`);
    if (!PIN_FROM_ENV) console.log(`[!] TEACHER_PIN 환경 변수가 없어 임시 비밀번호를 만들었어요: ${TEACHER_PIN}`);
    return;
  }
  console.log('\n==============================================');
  console.log('  이어 그리기 서버가 켜졌어요');
  console.log('==============================================');
  console.log(`  선생님 화면:     http://localhost:${PORT}/teacher`);
  console.log(`  선생님 비밀번호:  ${TEACHER_PIN}   (학생에게 보여 주지 마세요)`);
  for (const u of lanUrls()) console.log(`  같은 와이파이:    ${u}`);
  if (USE_TUNNEL) console.log('\n  학생용 인터넷 주소를 만드는 중… (10~30초)');
  console.log('\n  끄려면 이 창을 닫으세요.');
  console.log('==============================================');
  if (USE_TUNNEL) startTunnel();
  if (OPEN_BROWSER && process.platform === 'win32') exec(`start "" "http://localhost:${PORT}/teacher#pin=${TEACHER_PIN}"`);
});
