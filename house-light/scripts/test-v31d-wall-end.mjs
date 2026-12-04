/**
 * Регрессия: упор в торец восточной стены гостиной 3.1d.
 * Случай A (ссылка пользователя pose=3.859,2.014,yaw=-185.42°): вперёд по
 * диагонали — скользить по торцу, обойти угол и идти вдоль шкафов W10,
 * а не застревать перед торцом между стеной и шкафом.
 * Случай B (pose=3.783,0.670,yaw=-195°): точка уже у торца, подход почти
 * лобовой (касательная ~0.07), угол в 5 см восточнее. Назад и снова вперёд —
 * должен доползти по торцу до угла и уйти вдоль шкафов, не упираясь в торец.
 * Случай C (pose=0.559,-0.374,yaw=-211.89°): скольжение на запад вдоль стены
 * коридора к стыку со шкафами W10 (грани в одной плоскости, стык у x≈5.31) —
 * не должен вставать перед стыком, где ни одна грань уже не «контактная».
 * Случай D (pose=3.835,1.577,yaw=-198.15°): ход почти параллельно западной
 * грани той же стены впритирку (2–3 см), подход к её северному торцу снаружи —
 * не залипать на плоскости торца, а обойти угол и идти вдоль грани на юг.
 * Запуск: node --experimental-loader ./scripts/three-alias.mjs ./scripts/test-v31d-wall-end.mjs
 */
import { createD2Tour } from "../tour-d2.js";
import { v31dWalkBoxes, v31dFenceSegments, V31D_BASE } from "../variant-31d.js";

// planToWorld из app.js (кадастровая ориентация листа).
const PLAN_W = 12.71;
const AZ_X = Math.atan2(0.945323, 0.326137);
const AZ_Y = Math.atan2(-0.326137, 0.945323);
const CE = 1.68147143500927;
const CN = 14.03576476268919;
function planToWorld(x, y) {
  const xm = PLAN_W - x;
  const east = xm * Math.sin(AZ_X) + y * Math.sin(AZ_Y);
  const north = xm * Math.cos(AZ_X) + y * Math.cos(AZ_Y);
  return [east - CE, north - CN];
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

// Зеркальные шкафы W10×2 у гостиной: слитое пятно кластера из collectWalkPolys
// (снято с живого приложения): план x 2.843–5.313, y 11.370–12.086; северная
// грань всего на 1.3 см южнее торца стены (12.099). В мир — через planToWorld.
const ward = [[2.843, 12.086], [5.313, 12.086], [5.313, 11.370], [2.843, 11.370]]
  .map(([x, y]) => planToWorld(x, y));
ward.kind = "furn-wall";
ward.minEdge = 0.714;
ward.maxEdge = 2.47;
ward.merged = true;

const cam = { position: { copy() {} }, lookAt() {} };
const ctrl = { target: { copy() { return this; }, add() { return this; } } };
const fails = [];
function check(label, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${label} ${detail}`);
  if (!cond) fails.push(label);
}

/** Прогон сценария: phases — список [знак направления (+1 вперёд/−1 назад), шагов]; step — сдвиг за вызов (0.3 ≈ кадр на скорости ×9). */
function runScenario(east, north, yawDeg, phases, step = 0.06) {
  const tour = createD2Tour(planToWorld, v31dWalkBoxes(), v31dFenceSegments(V31D_BASE), V31D_BASE, v31dWalkBoxes(true));
  const yaw = yawDeg * Math.PI / 180;
  tour.start(cam, ctrl, {
    pose: { east, north, yaw, pitch: -0.4, eye: 1.845 },
    keepHouse: true,
    obstacles: [ward],
  });
  tour.debugResetSlide();
  // направление взгляда как в туре: вперёд = (sin yaw, cos yaw)
  const fx = Math.sin(yaw);
  const fy = Math.cos(yaw);
  let x = east;
  let y = north;
  let stuckSteps = 0;
  let maxStuck = 0;
  let insideSteps = 0;
  for (const [sign, steps] of phases) {
    tour.debugResetSlide();
    for (let i = 0; i < steps; i++) {
      const r = tour.debugSlide(x, y, sign * fx * step, sign * fy * step);
      x = r.x;
      y = r.y;
      if (tour.debugBlocked(x, y).inside) insideSteps += 1;
      if (r.moved < 1e-4) {
        stuckSteps += 1;
        maxStuck = Math.max(maxStuck, stuckSteps);
      } else {
        stuckSteps = 0;
      }
    }
  }
  const [px, py] = worldToPlan(x, y);
  return { px, py, maxStuck, insideSteps };
}

const a = runScenario(3.859, 2.014, -185.42, [[1, 220]]);
check("A not inside wall", a.insideSteps === 0, `insideSteps=${a.insideSteps}`);
check("A never stuck", a.maxStuck === 0, `maxStuck=${a.maxStuck}`);
check("A slid past wall end along wardrobes", a.px > 3.6 && a.py > 11.9 && a.py < 12.35,
  `end plan=(${a.px.toFixed(2)},${a.py.toFixed(2)})`);

const b = runScenario(3.783, 0.670, -195.0, [[-1, 8], [1, 80]]);
check("B not inside wall", b.insideSteps === 0, `insideSteps=${b.insideSteps}`);
check("B never stuck", b.maxStuck === 0, `maxStuck=${b.maxStuck}`);
check("B rounded corner along wardrobes", b.px > 2.7 && b.py > 11.9 && b.py < 12.35,
  `end plan=(${b.px.toFixed(2)},${b.py.toFixed(2)})`);

const d = runScenario(3.835, 1.577, -198.15, [[1, 60]]);
check("D not inside wall", d.insideSteps === 0, `insideSteps=${d.insideSteps}`);
check("D never stuck", d.maxStuck === 0, `maxStuck=${d.maxStuck}`);
check("D rounded corner southward along face", d.py < 10.6 && d.px > 2.2 && d.px < 2.45,
  `end plan=(${d.px.toFixed(2)},${d.py.toFixed(2)})`);

const c = runScenario(0.559, -0.374, -211.89, [[1, 160]]);
check("C not inside wall", c.insideSteps === 0, `insideSteps=${c.insideSteps}`);
check("C never stuck", c.maxStuck === 0, `maxStuck=${c.maxStuck}`);
check("C passed wall/wardrobe joint westward", c.px < 5.0 && c.py > 12.0 && c.py < 12.35,
  `end plan=(${c.px.toFixed(2)},${c.py.toFixed(2)})`);

// Быстрые кадры (шаг 0.3): промежуточные точки обязаны ловить те же
// контакты, проёмы и стыки — ни внутрь стены, ни стопора.
const aF = runScenario(3.859, 2.014, -185.42, [[1, 45]], 0.3);
check("A-fast not inside wall", aF.insideSteps === 0, `insideSteps=${aF.insideSteps}`);
check("A-fast never stuck", aF.maxStuck === 0, `maxStuck=${aF.maxStuck}`);
check("A-fast slid past wall end", aF.px > 3.6 && aF.py > 11.9 && aF.py < 12.35,
  `end plan=(${aF.px.toFixed(2)},${aF.py.toFixed(2)})`);

const cF = runScenario(0.559, -0.374, -211.89, [[1, 34]], 0.3);
check("C-fast not inside wall", cF.insideSteps === 0, `insideSteps=${cF.insideSteps}`);
check("C-fast never stuck", cF.maxStuck === 0, `maxStuck=${cF.maxStuck}`);
check("C-fast passed joint westward", cF.px < 5.0 && cF.py > 12.0 && cF.py < 12.35,
  `end plan=(${cF.px.toFixed(2)},${cF.py.toFixed(2)})`);

const dF = runScenario(3.835, 1.577, -198.15, [[1, 12]], 0.3);
check("D-fast not inside wall", dF.insideSteps === 0, `insideSteps=${dF.insideSteps}`);
check("D-fast never stuck", dF.maxStuck === 0, `maxStuck=${dF.maxStuck}`);
check("D-fast rounded corner southward", dF.py < 10.6 && dF.px > 2.2 && dF.px < 2.45,
  `end plan=(${dF.px.toFixed(2)},${dF.py.toFixed(2)})`);

// Лобовой упор в длинную ровную стену (wish ≈ нормаль): скользить вдоль, не стоп.
{
  const PLAN_W = 12.71;
  const AZ_X = Math.atan2(0.945323, 0.326137);
  const AZ_Y = Math.atan2(-0.326137, 0.945323);
  const CE = 1.68147143500927;
  const CN = 14.03576476268919;
  const p2w = (x, y) => {
    const xm = PLAN_W - x;
    return [xm * Math.sin(AZ_X) + y * Math.sin(AZ_Y) - CE, xm * Math.cos(AZ_X) + y * Math.cos(AZ_Y) - CN];
  };
  // plan +Y = в южную стену SE-крыла у x=10.1
  const [e0, n0] = p2w(10.1, -0.35);
  const [e1, n1] = p2w(10.1, 0.65);
  const L = Math.hypot(e1 - e0, n1 - n0);
  const yaw = Math.atan2((e1 - e0) / L, (n1 - n0) / L);
  const h = runScenario(e0, n0, yaw * 180 / Math.PI, [[1, 80]], 0.05);
  check("H head-on flat wall never stuck", h.maxStuck === 0, `maxStuck=${h.maxStuck}`);
  check("H slid along south face", h.py < 0.45 && (h.px > 11.5 || h.px < 8.8),
    `end plan=(${h.px.toFixed(2)},${h.py.toFixed(2)})`);
}

// Пользовательские позы (скорость 5 → шаг кадра ~0.325): лобовой упор /
// косяк у ровной стены — скользить, не стоять.
{
  const FRAME = 1.30 * 5 * 0.05;
  const jamb = runScenario(2.115, 0.818, -75.81, [[1, 16]], FRAME);
  check("J user jamb never stuck", jamb.maxStuck === 0, `maxStuck=${jamb.maxStuck}`);
  check("J user jamb slid along corridor", jamb.py > 13.2 && jamb.py < 13.5 && jamb.px > 5.5,
    `end plan=(${jamb.px.toFixed(2)},${jamb.py.toFixed(2)})`);
  // до схода с западного торца SE-стены (дальше — двор, не этот кейс)
  const south = runScenario(0.064, -15.526, 3.23, [[1, 14]], FRAME);
  check("S user south never stuck", south.maxStuck === 0, `maxStuck=${south.maxStuck}`);
  check("S user south slid on SE face",
    south.py > 0.2 && south.py < 0.45 && south.px < 11.0 && south.px > 8.0,
    `end plan=(${south.px.toFixed(2)},${south.py.toFixed(2)})`);
  // внешний SW-угол SE-крыла: скользить и обойти, не клинить в вершине
  const corner = runScenario(-0.428, -14.951, 7.80, [[1, 22]], FRAME);
  check("K SE corner never stuck", corner.maxStuck === 0, `maxStuck=${corner.maxStuck}`);
  check("K SE corner passed west of wing",
    corner.px < 8.2 && corner.py > 0.4,
    `end plan=(${corner.px.toFixed(2)},${corner.py.toFixed(2)})`);
  // пользователь: коридор → дверь на запад (не стоп у короткого простенка)
  const p1 = runScenario(-2.579, -1.641, 1.62, [[1, 28]], FRAME);
  check("P1 corridor door never stuck", p1.maxStuck === 0, `maxStuck=${p1.maxStuck}`);
  check("P1 passed west through opening",
    p1.px < 4.6 && p1.py > 13.15,
    `end plan=(${p1.px.toFixed(2)},${p1.py.toFixed(2)})`);
  // пользователь: гостиная → торец → коридор (не уходить wish на юг мимо угла).
  // После входа фиксированный yaw на юг упирается в торец — это ожидаемо.
  const p3 = runScenario(0.677, -0.072, -168.08, [[1, 12]], FRAME);
  check("P3 entered corridor north of tip",
    p3.py > 12.9 && p3.px > 7.5 && p3.px < 9.0,
    `end plan=(${p3.px.toFixed(2)},${p3.py.toFixed(2)})`);
  // пользователь: SE-фасад → обход внешнего угла без crawl ~0.10
  const p2 = runScenario(-0.160, -14.318, -0.52, [[1, 20]], FRAME);
  check("P2 SE corner never stuck", p2.maxStuck === 0, `maxStuck=${p2.maxStuck}`);
  check("P2 rounded west of wing",
    p2.px < 8.2 && p2.py > 0.4,
    `end plan=(${p2.px.toFixed(2)},${p2.py.toFixed(2)})`);
}

if (fails.length) {
  console.error("FAIL:", fails.join(", "));
  process.exit(1);
}
console.log("PASS: v31d wall-end slide");
