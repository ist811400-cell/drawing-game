'use strict';
// 학생 25명이 동시에 들어와 한 판을 끝까지 하는 시험: npm test
const assert = require('assert');
const { spawn } = require('child_process');
const { io } = require('socket.io-client');
const { cutStroke } = require('./public/erase');
const PORT = 3993;
const srv = spawn(process.execPath, ['server.js'], { cwd: __dirname, env: { ...process.env, PORT, TEACHER_PIN: '1234', TUNNEL: '0', OPEN_BROWSER: '0' }, stdio: 'inherit' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const call = (s, ev, d) => s.timeout(3000).emitWithAck(ev, d);
const open = () => io(`http://localhost:${PORT}`, { forceNew: true });

// 지우개: 가로선 가운데를 세로로 문지르면 양쪽 두 조각이 남음
{
  const line = { c: 3, w: 1, d: [100, 300, 600, 0] };
  const parts = cutStroke(line, 400, 200, 400, 400, 30);
  assert.equal(parts.length, 2);
  const ends = parts.map(({ c, d }) => [c, d[0], d.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b)]);
  assert.deepEqual([ends[0][0], ends[0][1], ends[1][2]], [3, 100, 700]); // 색과 양 끝은 그대로
  assert.ok(ends[0][2] <= 370 && ends[0][2] > 360 && ends[1][1] >= 430 && ends[1][1] < 440);
  assert.equal(cutStroke(line, 400, 400, 500, 400, 30), null, '안 닿으면 그대로');
  assert.deepEqual(cutStroke({ d: [50, 50] }, 50, 50, 50, 50, 10), [], '점은 통째로 지워짐');
}

async function main() {
  await wait(1000);
  const t = open();
  let host;
  const art = {};
  t.on('host', (h) => (host = h));
  t.on('strokes', (l) => l.forEach((x) => (art[x.id] = x.strokes)));
  assert.ok((await call(t, 'host:create', '9999')).error, '틀린 비밀번호는 거절');
  const { code, key } = await call(t, 'host:create', '1234');
  const intruder = open();
  assert.ok((await call(intruder, 'host:join', { code, key: 'x' })).error, '열쇠 없이는 선생님이 될 수 없음');

  const kids = await Promise.all(Array.from({ length: 25 }, async (_, i) => {
    const k = { s: open(), name: `학생${i + 1}` };
    k.s.on('state', (v) => {
      k.st = v;
      if (v.strokes) k.paper = v.strokes;
    });
    k.join = await call(k.s, 'join', { code, name: k.name });
    assert.ok(k.join.ok, k.join.error);
    return k;
  }));
  assert.ok((await call(intruder, 'join', { code, name: '학생1' })).error, '같은 이름 거절');
  assert.ok((await call(intruder, 'join', { code, name: '시발' })).error, '욕설 이름 거절');
  await call(t, 'host:set', { groups: 6, secs: 60 });
  await call(t, 'host:shuffle');
  assert.equal((await call(t, 'host:start')).error, null);
  await wait(200);
  assert.equal(host.turns, 5); // 25명 6모둠 = 5명 1모둠 + 4명 5모둠

  const owners = new Map(kids.map((k) => [k, []]));
  for (let turn = 0; turn < 5; turn++) {
    assert.deepEqual([host.phase, host.turn], ['draw', turn]);
    for (const k of kids) {
      owners.get(k).push(k.st.owner);
      assert.equal(k.paper.length, turn, '앞 친구들의 그림이 모두 보여야 함');
      k.s.emit('stroke', { t: turn, c: 1, w: 1, d: [100, 100, 50, 50] });
      k.s.emit('stroke', { t: turn, c: 1, w: 1, d: [100, 100, 900, 0, 900, 0] }); // 종이 밖 → 거절
      k.s.emit('stroke', { t: turn + 1, c: 1, w: 1, d: [1, 1] }); // 다른 차례 → 거절
    }
    if (turn === 1) {
      const friend = JSON.stringify(kids[0].paper); // 내 차례가 되기 전에 있던 친구 그림
      kids[0].s.emit('mine', { t: turn, list: [] }); // 모두 지워도 친구 그림은 남음
      kids[0].s.emit('mine', { t: turn, list: [{ c: 99, w: 0, d: [1, 1] }] }); // 잘못된 값 → 거절
      await wait(150);
      assert.equal(JSON.stringify(kids[0].paper), friend, '친구 그림은 지워지지 않음');
      kids[0].s.emit('mine', { t: turn, list: [{ c: 2, w: 2, d: [5, 5] }] });
      await wait(100);
      const old = kids[1]; // 중간에 새로고침한 학생
      old.s.disconnect();
      old.s.connect();
      assert.ok((await call(old.s, 'join', { code, token: old.join.token })).ok);
    }
    if (turn === 2) {
      await call(t, 'host:pause');
      await wait(100);
      assert.ok(host.paused);
      await call(t, 'host:pause');
    }
    await call(t, 'host:next');
    await wait(2300);
  }
  for (const [k, list] of owners) {
    const size = k.st.mates.length;
    assert.equal(list[0], k.name, '첫 종이는 내 것');
    assert.equal(new Set(list.slice(0, size)).size, size, '모둠 친구 종이를 한 번씩');
  }
  assert.equal(host.phase, 'title');
  for (const k of kids) assert.equal(k.st.owner, k.name, '내 종이가 돌아옴');
  assert.equal(Object.values(art).flat().length, 125);
  assert.equal((await call(kids[0].s, 'title', { title: '시발 토끼', story: 'ㅎㅎ' })).title, '## 토끼');
  for (const k of kids.slice(1)) await call(k.s, 'title', { title: `${k.name} 작품` });

  await call(t, 'host:next');
  await call(t, 'host:next');
  await wait(200);
  assert.equal(host.phase, 'vote');
  const pid = (n) => host.papers.find((p) => p.owner === n).id;
  const [hid, win] = [pid('학생2'), pid('학생3')];
  kids.forEach((k, i) => {
    assert.equal(k.st.papers.length, 24, '내 종이는 투표에서 빠짐');
    k.s.emit('vote', { kind: 'fun', id: i < 5 ? win : hid });
    k.s.emit('vote', { kind: 'title', id: pid(k.name) }); // 내 종이 → 무시
  });
  await wait(200);
  await call(t, 'host:hide', hid); // 숨긴 그림의 표는 사라짐
  await call(t, 'host:next');
  await wait(200);
  assert.deepEqual(host.winners.fun, { ids: [win], count: 4 }); // 학생3 본인 표는 빠짐
  assert.deepEqual(host.winners.title.ids, []);
  assert.deepEqual(kids[2].st.won, ['fun']);
  await call(t, 'host:lobby');
  await wait(100);
  assert.deepEqual([host.phase, host.papers.length], ['lobby', 0]);

  // 16명이 한 줄로: 모두가 모든 종이에 한 번씩 그리고, 중간에 끝내도 종이가 주인에게 돌아와야 함
  for (const k of kids.slice(16)) await call(t, 'host:kick', host.players.find((p) => p.name === k.name).id);
  const ring = kids.slice(0, 16);
  await call(t, 'host:set', { groups: 1 });
  assert.equal((await call(t, 'host:start')).error, null);
  await wait(200);
  assert.equal(host.turns, 16);
  const seen = new Map(ring.map((k) => [k, []]));
  for (let turn = 0; turn < 16; turn++) {
    for (const k of ring) {
      seen.get(k).push(k.st.owner);
      k.s.emit('stroke', { t: turn, c: 11, w: 0, d: [10, 10] });
    }
    await call(t, 'host:next');
    await wait(2150);
  }
  for (const list of seen.values()) assert.equal(new Set(list).size, 16);
  for (const list of host.papers.map((p) => art[p.id])) assert.equal(new Set(list.map((s) => s.p)).size, 16);
  await call(t, 'host:lobby');
  await call(t, 'host:start');
  await call(t, 'host:next');
  await wait(2300);
  const before = new Map(ring.map((k) => [k.name, k.st.to]));
  const owner1 = new Map(ring.map((k) => [k.name, k.st.owner]));
  for (const [name, to] of before) assert.equal(owner1.get(to), name, '화면에 나온 다음 친구가 실제로 받음');
  await call(t, 'host:finish');
  await wait(2300);
  assert.equal(host.phase, 'title');
  for (const k of ring) assert.equal(k.st.owner, k.name);
  console.log('\n모든 시험 통과');
}
main().then(() => 0, (e) => (console.error(e), 1)).then((c) => {
  srv.kill();
  process.exit(c);
});
