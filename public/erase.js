'use strict';
/**
 * 지우개가 (x1,y1)에서 (x2,y2)로 지나갈 때 선 하나에서 닿은 부분을 잘라 냄.
 * r: 지우개 반지름 + 선 두께의 절반. 안 닿았으면 null, 닿았으면 남은 조각들(없으면 빈 배열)을 돌려줌.
 */
function cutStroke(s, x1, y1, x2, y2, r) {
  const ex = x2 - x1;
  const ey = y2 - y1;
  const len2 = ex * ex + ey * ey;
  const touched = (x, y) => {
    const k = len2 ? Math.min(1, Math.max(0, ((x - x1) * ex + (y - y1) * ey) / len2)) : 0;
    return Math.hypot(x - x1 - k * ex, y - y1 - k * ey) < r;
  };
  const parts = [];
  let run = null;
  let hit = false;
  const add = ([x, y]) => {
    if (x === run.x && y === run.y) return;
    if (run.d.length >= 1000) parts.push((run = { x: run.x, y: run.y, d: [run.x, run.y] })); // 긴 조각은 이어서 나눔
    run.d.push(x - run.x, y - run.y);
    run.x = x;
    run.y = y;
  };
  // 사이 점은 잘리는 자리에서만 남김 (모두 남기면 반올림 때문에 선이 우둘투둘해짐)
  const visit = (x, y, corner) => {
    if (touched(x, y)) {
      hit = true;
      if (run && run.last) add(run.last);
      run = null;
    } else if (!run) parts.push((run = { x, y, d: [x, y] }));
    else if (corner) {
      add([x, y]);
      run.last = null;
    } else run.last = [x, y];
  };
  let x = s.d[0];
  let y = s.d[1];
  visit(x, y, true);
  for (let i = 2; i < s.d.length; i += 2) {
    const dx = s.d[i];
    const dy = s.d[i + 1];
    const n = Math.ceil(Math.hypot(dx, dy) / 6) || 1; // 빠르게 그은 선은 점이 드물어서 촘촘히 나눠 살펴봄
    for (let k = 1; k <= n; k++) visit(Math.round(x + (dx * k) / n), Math.round(y + (dy * k) / n), k === n);
    x += dx;
    y += dy;
  }
  return hit ? parts.map((q) => ({ ...s, d: q.d })) : null;
}
if (typeof module !== 'undefined') module.exports = { cutStroke };
