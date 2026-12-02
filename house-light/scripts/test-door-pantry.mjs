/**
 * Регрессия: проём кладовой 0,77 м (D2) и включение скольжения только по упору.
 * Запуск: node --experimental-loader ./scripts/three-alias.mjs ./scripts/test-door-pantry.mjs
 */
import { createD2Tour } from "../tour-d2.js";
import { d2WalkBoxes, d2FenceSegments } from "../variant-d2.js";

const tour = createD2Tour((x, y) => [x, y], d2WalkBoxes(), d2FenceSegments(), null, d2WalkBoxes(true));
const cam = { position: { copy() {} }, lookAt() {} };
const ctrl = { target: { copy() { return this; }, add() { return this; } } };
tour.start(cam, ctrl, { pose: { east: 0, north: 8, yaw: 0 } });

const MID = (-1.70 + -0.93) / 2 - 1; // центр двери кладовой (world)
const fails = [];

function run(label, x0, y0, wishFn, steps, done) {
  tour.debugResetSlide();
  let x = x0;
  let y = y0;
  let slidFrames = 0;
  let stopped = false;
  for (let i = 0; i < steps; i++) {
    const [dx, dy] = wishFn(x, y, i);
    const r = tour.debugSlide(x, y, dx, dy);
    if (r.slid) slidFrames += 1;
    x = r.x;
    y = r.y;
    if (done(x, y)) return { x, y, slidFrames, stopped, ok: true };
    if (r.moved < 1e-5) { stopped = true; break; }
  }
  return { x, y, slidFrames, stopped, ok: false };
}

function check(label, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${label} ${detail}`);
  if (!cond) fails.push(label);
}

// Прямо в проём с разных смещений: проходим и без единого включения скольжения
for (const off of [-0.28, -0.15, 0, 0.15, 0.28]) {
  const r = run(`straight ${off}`, MID + off, 5.75, () => [0, 0.08], 25, (x, y) => y > 6.6);
  check(`door straight off=${off}`, r.ok && r.slidFrames === 0, `slid=${r.slidFrames} end=(${r.x.toFixed(2)},${r.y.toFixed(2)})`);
}

// Наведение на дверь с юго-запада (диагональ): проходим
{
  const r = run("aim SW", MID - 0.9, 5.55, (x, y) => {
    const tx = MID - x;
    const ty = 6.85 - y;
    const l = Math.hypot(tx, ty) || 1;
    return [tx / l * 0.085, ty / l * 0.085];
  }, 40, (x, y) => y > 6.6);
  check("door aim from SW", r.ok, `end=(${r.x.toFixed(2)},${r.y.toFixed(2)})`);
}

// Вдоль стены к двери с диагональным wish: скользим по упору и заходим
{
  const r = run("along wall", MID - 1.2, 6.10, () => [0.08, 0.032], 60, (x, y) => y > 6.6);
  check("door along wall NE", r.ok && r.slidFrames > 0, `slid=${r.slidFrames} end=(${r.x.toFixed(2)},${r.y.toFixed(2)})`);
}

// Параллельно стене в 20 см без упора: скольжение НЕ включается, y не меняется
{
  const r = run("parallel", MID - 1.0, 6.00, () => [0.08, 0], 30, (x, y) => x > MID + 0.8);
  check("parallel 20cm no slide", r.ok && r.slidFrames === 0 && Math.abs(r.y - 6.00) < 0.001,
    `slid=${r.slidFrames} y=${r.y.toFixed(3)}`);
}

// Лобовой упор в стену (без касательной): не соскальзываем влево/вправо
{
  tour.debugResetSlide();
  let x = -4.0;
  let y = 6.0;
  for (let i = 0; i < 20; i++) {
    const r = tour.debugSlide(x, y, 0, 0.08);
    x = r.x;
    y = r.y;
  }
  check("head-on no drift", Math.abs(x - -4.0) < 0.01 && y <= 6.101,
    `end=(${x.toFixed(3)},${y.toFixed(3)})`);
}

// Реальный упор по диагонали в середину стены: скольжение включается и ведёт
{
  const r = run("hit mid", -4.6, 5.95, () => [0.06, 0.055], 30, (x) => x > -3.6);
  check("hit wall mid slides", r.ok && r.slidFrames > 0, `slid=${r.slidFrames} end=(${r.x.toFixed(2)},${r.y.toFixed(2)})`);
}

if (fails.length) {
  console.error("FAIL:", fails.join(", "));
  process.exit(1);
}
console.log("PASS: door/pantry walk");
