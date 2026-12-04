/**
 * Регрессия растровой навигации (tour-nav-mask).
 * Запуск: node --experimental-loader ./scripts/three-alias.mjs ./scripts/test-nav-mask.mjs
 *
 * Баг из URL → новый кейс: source, polys/start, phases, expect.
 */
import { createNavMask, NAV_CELL, NAV_RADIUS } from "../tour-nav-mask.js";

const fails = [];
function check(label, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${label} ${detail}`);
  if (!cond) fails.push(label);
}

function rect(x0, y0, x1, y1) {
  const a = Math.min(x0, x1);
  const b = Math.min(y0, y1);
  const c = Math.max(x0, x1);
  const d = Math.max(y0, y1);
  return [[a, b], [c, b], [c, d], [a, d]];
}

/** Г-стенка: толщина t, длина len — внешний угол у (0,0) снаружи в x<0,y<0. */
function outerCornerL(t = 0.3, len = 4) {
  return [
    [0, 0], [len, 0], [len, t], [t, t], [t, len], [0, len],
  ];
}

function runCase(mask, start, wishX, wishY, phases, step) {
  let x = start[0];
  let y = start[1];
  [x, y] = mask.pushOut(x, y);
  let stuck = 0;
  let maxStuck = 0;
  let inside = 0;
  const path = [[x, y]];
  for (const [sign, steps] of phases) {
    const dx = sign * wishX * step;
    const dy = sign * wishY * step;
    for (let i = 0; i < steps; i++) {
      const r = mask.move(x, y, dx, dy);
      x = r.x;
      y = r.y;
      path.push([x, y]);
      if (mask.blocked(x, y)) inside += 1;
      if (r.moved < 1e-4) {
        stuck += 1;
        maxStuck = Math.max(maxStuck, stuck);
      } else {
        stuck = 0;
      }
    }
  }
  return { x, y, maxStuck, inside, path, startX: path[0][0], startY: path[0][1] };
}

function unitWish(deg) {
  const r = deg * Math.PI / 180;
  return [Math.cos(r), Math.sin(r)];
}

function maxNormalDrift(path, axis, line, xLo = -Infinity, xHi = Infinity) {
  let m = 0;
  for (const [x, y] of path) {
    if (x < xLo || x > xHi) continue;
    const d = axis === "y" ? Math.abs(y - line) : Math.abs(x - line);
    if (d > m) m = d;
  }
  return m;
}

/** Юг от фасада y=faceY — чуть снаружи изокривой clearance (10 см). */
function slideY(faceY) {
  return faceY - NAV_RADIUS - 0.04;
}

// ─── 0. свободное поле ───────────────────────────────────────────────
{
  const mask = createNavMask();
  mask.rebuild([]);
  const r = runCase(mask, [0, 0], 1, 0, [[1, 10]], 0.11);
  check("free-open full step", r.x > 1.0 && r.maxStuck === 0 && r.inside === 0,
    `end=(${r.x.toFixed(2)},${r.y.toFixed(2)})`);
}

// ─── 1. внешний угол: разные углы, вперёд и назад ────────────────────
{
  const corner = outerCornerL(0.3, 4);
  const fwdCases = [
    { name: "along-south-15", deg: 15, start: [-2.5, slideY(0)], steps: 50 },
    { name: "along-south-45", deg: 45, start: [-2.5, -0.8], steps: 55 },
    { name: "head-south-75", deg: 75, start: [-0.5, -2.5], steps: 50 },
    { name: "bisector-45", deg: 45, start: [-2.5, -2.5], steps: 55 },
    { name: "along-west-15", deg: 75, start: [slideY(0), -2.5], steps: 50 },
  ];
  for (const a of fwdCases) {
    const mask = createNavMask();
    mask.rebuild([corner]);
    const [wx, wy] = unitWish(a.deg);
    const r = runCase(mask, a.start, wx, wy, [[1, a.steps]], 0.08);
    const moved = Math.hypot(r.x - r.startX, r.y - r.startY);
    // дошли до угла/обогнули: либо x>0.3 либо y>0.3, без залипания и без inside
    const rounded = r.x > 0.2 || r.y > 0.2;
    check(`corner-fwd ${a.name}`,
      r.inside === 0 && r.maxStuck === 0 && moved > 0.5 && rounded,
      `end=(${r.x.toFixed(2)},${r.y.toFixed(2)}) stuck=${r.maxStuck} moved=${moved.toFixed(2)}`);
  }
  // назад: от угла вдоль южной грани на запад
  {
    const mask = createNavMask();
    mask.rebuild([corner]);
    const r = runCase(mask, [1.5, slideY(0)], -1, 0, [[1, 40]], 0.08);
    check("corner-back along-south",
      r.inside === 0 && r.maxStuck === 0 && r.x < 0.3,
      `end=(${r.x.toFixed(2)},${r.y.toFixed(2)}) stuck=${r.maxStuck}`);
  }
  {
    const mask = createNavMask();
    mask.rebuild([corner]);
    const r = runCase(mask, [slideY(0), 1.5], 0, -1, [[1, 40]], 0.08);
    check("corner-back along-west",
      r.inside === 0 && r.maxStuck === 0 && r.y < 0.3,
      `end=(${r.x.toFixed(2)},${r.y.toFixed(2)}) stuck=${r.maxStuck}`);
  }
  // назад под углом от зоны у угла
  for (const deg of [195, 225, 255]) {
    const mask = createNavMask();
    mask.rebuild([corner]);
    const [wx, wy] = unitWish(deg);
    const r = runCase(mask, [-0.4, -0.4], wx, wy, [[1, 30]], 0.08);
    const moved = Math.hypot(r.x + 0.4, r.y + 0.4);
    check(`corner-back deg${deg}`,
      r.inside === 0 && r.maxStuck === 0 && moved > 0.4,
      `end=(${r.x.toFixed(2)},${r.y.toFixed(2)}) stuck=${r.maxStuck}`);
  }
}

// ─── 2. шов двух объектов (щель 10 см, выступ ±8 см) ───────────────────
function seamPair(protrusion) {
  const A = rect(0, 1.0, 1.0, 1.8);
  const B = rect(1.10, 1.0 + protrusion, 2.10, 1.8 + protrusion);
  return [A, B];
}

{
  const protrusions = [
    { name: "flush", p: 0 },
    { name: "out-8cm", p: 0.08 },
    { name: "in-8cm", p: -0.08 },
  ];
  // почти вдоль / 30 / 45 — обязаны пройти стык; ~75° — стоп без проникновения ок
  const approach = [
    { deg: 0, mustPass: true },
    { deg: 30, mustPass: true },
    { deg: 45, mustPass: true },
    { deg: 75, mustPass: false },
  ];
  for (const pr of protrusions) {
    for (const ap of approach) {
      for (const dir of ["fwd", "back"]) {
        const mask = createNavMask();
        mask.rebuild(seamPair(pr.p));
        const y0 = slideY(1.0);
        // старт уже у южного фасада (не западнее торца) — иначе wish под углом
        // бьёт в торец и уводит вокруг корпуса вместо скольжения вдоль шва
        const start = dir === "fwd" ? [0.25, y0] : [1.85, y0];
        const deg = dir === "fwd" ? ap.deg : 180 - ap.deg;
        const [wx, wy] = unitWish(deg);
        const steps = ap.mustPass ? 45 : 20;
        const r = runCase(mask, start, wx, wy, [[1, steps]], 0.08);
        const past = dir === "fwd" ? r.x > 1.25 : r.x < 0.85;
        // drift только вдоль фасада (не обход торца после прохода шва)
        const drift = maxNormalDrift(r.path, "y", y0, 0.2, 2.0);
        if (ap.mustPass) {
          check(`seam-${pr.name}-deg${ap.deg}-${dir}`,
            r.inside === 0 && r.maxStuck <= 5 && past && drift < NAV_RADIUS * 2.5,
            `end=(${r.x.toFixed(2)},${r.y.toFixed(2)}) stuck=${r.maxStuck} drift=${drift.toFixed(2)} past=${past}`);
        } else {
          check(`seam-${pr.name}-deg${ap.deg}-${dir}-no-inside`,
            r.inside === 0,
            `end=(${r.x.toFixed(2)},${r.y.toFixed(2)})`);
        }
      }
    }
  }
}

// ─── 3. проходы и двери >40 см ────────────────────────────────────────
{
  function gapPair(gap) {
    return [rect(0, 0, 1, 2), rect(1 + gap, 0, 2 + gap, 2)];
  }
  {
    const mask = createNavMask();
    mask.rebuild(gapPair(0.45));
    const mid = 1 + 0.45 / 2;
    const r = runCase(mask, [mid, -0.6], 0, 1, [[1, 45]], 0.08);
    check("gap-45cm pass",
      r.maxStuck === 0 && r.inside === 0 && r.y > 1.5,
      `end=(${r.x.toFixed(2)},${r.y.toFixed(2)}) stuck=${r.maxStuck}`);
  }
  {
    const mask = createNavMask();
    mask.rebuild(gapPair(0.80));
    const mid = 1 + 0.40;
    const r = runCase(mask, [mid, -0.6], 0, 1, [[1, 45]], 0.08);
    check("gap-80cm pass",
      r.maxStuck === 0 && r.inside === 0 && r.y > 1.5,
      `end=(${r.x.toFixed(2)},${r.y.toFixed(2)})`);
  }
  {
    // clearance 10 см с каждой стороны: щель ≤18 см схлопывается
    const mask = createNavMask();
    mask.rebuild(gapPair(0.18));
    const mid = 1 + 0.09;
    const r = runCase(mask, [mid, -0.6], 0, 1, [[1, 40]], 0.08);
    const throughGap = r.y > 1.0 && Math.abs(r.x - mid) < 0.15;
    check("gap-18cm blocked",
      r.inside === 0 && !throughGap,
      `end=(${r.x.toFixed(2)},${r.y.toFixed(2)}) through=${throughGap}`);
  }
  {
    const mask = createNavMask();
    mask.rebuild([rect(0, 0, 2.0, 0.3), rect(2.5, 0, 5.0, 0.3)]);
    const r = runCase(mask, [2.25, -0.7], 0, 1, [[1, 40]], 0.08);
    check("door-50cm pass",
      r.maxStuck === 0 && r.inside === 0 && r.y > 0.8,
      `end=(${r.x.toFixed(2)},${r.y.toFixed(2)}) stuck=${r.maxStuck}`);
  }
}

// ─── 4. доп. набор ───────────────────────────────────────────────────
{
  const mask = createNavMask();
  mask.rebuild([rect(0, 1, 4, 1.3)]);
  const r = runCase(mask, [2, 0], 0, 1, [[1, 30]], 0.1);
  check("head-on wall no penetrate", r.inside === 0 && r.y < 1.0,
    `end=(${r.x.toFixed(2)},${r.y.toFixed(2)})`);
}

{
  const mask = createNavMask();
  mask.rebuild([rect(0, 0, 2, 2)]);
  const [x, y] = mask.pushOut(1, 1);
  check("start-inside pushOut", !mask.blocked(x, y), `out=(${x.toFixed(2)},${y.toFixed(2)})`);
}

{
  // Изнутри solid — ход в любую сторону; снаружи — не войти вглубь.
  const mask = createNavMask();
  mask.rebuild([rect(0, 0, 2, 2)]);
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1]];
  let allExit = true;
  for (const [dx, dy] of dirs) {
    const len = Math.hypot(dx, dy);
    const r = mask.move(1, 1, (dx / len) * 0.25, (dy / len) * 0.25);
    if (r.moved < 0.2) allExit = false;
  }
  check("inside free exit any dir", allExit, `sdf0=${mask.sampleSdf(1, 1).toFixed(3)}`);
  // несколько шагов из центра — должны выйти наружу хотя бы в одном направлении
  let escaped = false;
  for (const [dx, dy] of dirs) {
    let x = 1, y = 1;
    const len = Math.hypot(dx, dy);
    for (let i = 0; i < 20; i++) {
      const r = mask.move(x, y, (dx / len) * 0.2, (dy / len) * 0.2);
      x = r.x; y = r.y;
      if (!mask.blocked(x, y)) { escaped = true; break; }
    }
    if (escaped) break;
  }
  check("inside can reach free", escaped, "escaped to !blocked");
  const fromOut = mask.move(-0.4, 1, 0.35, 0);
  check("outside cannot enter solid",
    mask.sampleSdf(fromOut.x, fromOut.y) >= 0,
    `end sdf=${mask.sampleSdf(fromOut.x, fromOut.y).toFixed(3)} pos=(${fromOut.x.toFixed(2)},${fromOut.y.toFixed(2)})`);
}

{
  const mask = createNavMask();
  mask.rebuild(seamPair(0));
  const y0 = slideY(1.0);
  const r = runCase(mask, [-0.5, y0], 1, 0, [[1, 12]], 0.3);
  check("seam large-step 0.3",
    r.inside === 0 && r.maxStuck === 0 && r.x > 1.2,
    `end=(${r.x.toFixed(2)},${r.y.toFixed(2)}) stuck=${r.maxStuck}`);
}

{
  const mask = createNavMask();
  mask.rebuild([outerCornerL(0.3, 4)]);
  const r = runCase(mask, [-2.5, slideY(0)], 1, 0.15, [[1, 18]], 0.3);
  check("corner large-step 0.3",
    r.inside === 0 && r.maxStuck === 0 && (r.x > 0.2 || r.y > -0.1),
    `end=(${r.x.toFixed(2)},${r.y.toFixed(2)}) stuck=${r.maxStuck}`);
}

// ─── 4b. внутренний тупик: скольжение не разворачивается >90° ────────
{
  function worstDot(path, wx, wy) {
    let worst = 1;
    for (let i = 1; i < path.length; i++) {
      const dx = path[i][0] - path[i - 1][0];
      const dy = path[i][1] - path[i - 1][1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) continue;
      const d = (dx * wx + dy * wy) / len;
      if (d < worst) worst = d;
    }
    return worst;
  }
  // сплошной угол: свободная четверть x>0.3, y>0.3
  const inner = [rect(-1, -1, 4, 0.3), rect(-1, -1, 0.3, 4)];
  const cases = [
    { name: "bisector", deg: 225, start: [1.2, 1.2] },
    { name: "off-20", deg: 200, start: [1.5, 0.8] },
  ];
  for (const a of cases) {
    const mask = createNavMask();
    mask.rebuild(inner);
    const [wx, wy] = unitWish(a.deg);
    const r = runCase(mask, a.start, wx, wy, [[1, 40]], 0.08);
    const worst = worstDot(r.path, wx, wy);
    const near = Math.hypot(r.x - 0.45, r.y - 0.45) < 0.45;
    check(`inner-deadend ${a.name} no reverse`,
      r.inside === 0 && worst >= -0.02 && near,
      `end=(${r.x.toFixed(2)},${r.y.toFixed(2)}) worstDot=${worst.toFixed(2)} near=${near}`);
  }
}

// ─── 5. v31d через createD2Tour (маска в туре) + URL-баг ─────────────
{
  const { createD2Tour } = await import("../tour-d2.js");
  const { v31dWalkBoxes, v31dFenceSegments, V31D_BASE } = await import("../variant-31d.js");

  const PLAN_W = 12.71;
  const AZ_X = Math.atan2(0.945323, 0.326137);
  const AZ_Y = Math.atan2(-0.326137, 0.945323);
  const CE = 1.68147143500927;
  const CN = 14.03576476268919;
  function planToWorld(x, y) {
    const xm = PLAN_W - x;
    return [
      xm * Math.sin(AZ_X) + y * Math.sin(AZ_Y) - CE,
      xm * Math.cos(AZ_X) + y * Math.cos(AZ_Y) - CN,
    ];
  }
  function worldToPlan(e, n) {
    const E = e + CE;
    const N = n + CN;
    const sX = Math.sin(AZ_X);
    const sY = Math.sin(AZ_Y);
    const cX = Math.cos(AZ_X);
    const cY = Math.cos(AZ_Y);
    const det = sX * cY - sY * cX;
    const xm = (E * cY - sY * N) / det;
    const y = (sX * N - E * cX) / det;
    return [PLAN_W - xm, y];
  }

  const ward = [[2.843, 12.086], [5.313, 12.086], [5.313, 11.370], [2.843, 11.370]]
    .map(([x, y]) => planToWorld(x, y));
  ward.kind = "furn-wall";
  ward.minEdge = 0.714;
  ward.maxEdge = 2.47;
  ward.merged = true;

  const cam = { position: { copy() {} }, lookAt() {} };
  const ctrl = { target: { copy() { return this; }, add() { return this; } } };

  function runTour(east, north, yawDeg, phases, step = 0.06, extra = []) {
    const tour = createD2Tour(
      planToWorld, v31dWalkBoxes(), v31dFenceSegments(V31D_BASE), V31D_BASE, v31dWalkBoxes(true),
    );
    const yaw = yawDeg * Math.PI / 180;
    tour.start(cam, ctrl, {
      pose: { east, north, yaw, pitch: -0.4, eye: 1.845 },
      keepHouse: true,
      obstacles: [ward, ...extra],
    });
    tour.debugResetSlide();
    const fx = Math.sin(yaw);
    const fy = Math.cos(yaw);
    // после start камера уже pushOut — иначе debugSlide из «внутри» идёт свободным выходом
    const spawned = tour.getPose();
    let x = spawned.east;
    let y = spawned.north;
    let stuck = 0;
    let maxStuck = 0;
    let inside = 0;
    for (const [sign, steps] of phases) {
      tour.debugResetSlide();
      for (let i = 0; i < steps; i++) {
        const r = tour.debugSlide(x, y, sign * fx * step, sign * fy * step);
        x = r.x;
        y = r.y;
        if (tour.debugBlocked(x, y).inside) inside += 1;
        if (r.moved < 1e-4) {
          stuck += 1;
          maxStuck = Math.max(maxStuck, stuck);
        } else stuck = 0;
      }
    }
    const [px, py] = worldToPlan(x, y);
    return { px, py, maxStuck, inside, x, y };
  }

  // URL: pose=2.969,1.191,1.845,210.03 — скольжение без стопа на стыке
  {
    const r = runTour(2.969, 1.191, 210.03, [[1, 80]], 0.06);
    check("url-2026-12-04-pose-2.969 never stuck",
      r.maxStuck <= 2 && r.inside === 0,
      `end plan=(${r.px.toFixed(2)},${r.py.toFixed(2)}) stuck=${r.maxStuck}`);
    const moved = Math.hypot(r.x - 2.969, r.y - 1.191);
    check("url-2026-12-04-pose-2.969 progressed",
      moved > 0.8,
      `moved=${moved.toFixed(2)} plan=(${r.px.toFixed(2)},${r.py.toFixed(2)})`);
  }

  // URL: pose=9.635,7.739 yaw=-139.66 — проём/проход; крупный шаг кадра (×5≈0.3м)
  // 18 кадров: до упора в дальний угол ещё не доходим; раньше без нарезки клинило сразу
  {
    const r = runTour(9.635, 7.739, -139.66, [[1, 18]], 0.30);
    check("url-2026-12-04-pose-9.635 door large-step",
      r.maxStuck <= 2 && r.inside === 0,
      `end plan=(${r.px.toFixed(2)},${r.py.toFixed(2)}) stuck=${r.maxStuck}`);
    const moved = Math.hypot(r.x - 9.635, r.y - 7.739);
    check("url-2026-12-04-pose-9.635 door progressed",
      moved > 2.5,
      `moved=${moved.toFixed(2)} plan=(${r.px.toFixed(2)},${r.py.toFixed(2)})`);
  }

  // бывшие A / C / P1 — дым по маске
  {
    // yaw≈−185°: wish на юг; скольжение вдоль фасада без залипания на зубцах
    const a = runTour(3.859, 2.014, -185.42, [[1, 120]], 0.06);
    const moved = Math.hypot(a.x - 3.859, a.y - 2.014);
    check("v31d-A slid past wall end",
      a.inside === 0 && a.maxStuck <= 3 && moved > 2.0,
      `end plan=(${a.px.toFixed(2)},${a.py.toFixed(2)}) stuck=${a.maxStuck} moved=${moved.toFixed(2)}`);
  }
  {
    // wish на ЮЗ: скольжение по сглаженной iso без залипания
    const c = runTour(0.559, -0.374, -211.89, [[1, 70]], 0.06);
    const cMoved = Math.hypot(c.x - 0.559, c.y - (-0.374));
    check("v31d-C passed joint westward",
      c.inside === 0 && c.maxStuck <= 3 && cMoved > 1.5,
      `end plan=(${c.px.toFixed(2)},${c.py.toFixed(2)}) stuck=${c.maxStuck} moved=${cMoved.toFixed(2)}`);
  }
  {
    const p1 = runTour(5.20, 1.10, -90, [[1, 80]], 0.06);
    // коридор/дверь: не внутри стены; прогресс по плану
    check("v31d-P1 smoke",
      p1.inside === 0 && p1.maxStuck <= 5,
      `end plan=(${p1.px.toFixed(2)},${p1.py.toFixed(2)}) stuck=${p1.maxStuck}`);
  }
}

if (fails.length) {
  console.error("FAIL:", fails.join(", "));
  process.exit(1);
}
console.log("PASS: nav-mask core suite");
