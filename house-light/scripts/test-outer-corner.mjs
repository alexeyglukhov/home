/**
 * Самотест: ход вдоль наружной стены через внешние углы D2.
 * Запуск: node --experimental-loader ./scripts/three-alias.mjs ./scripts/test-outer-corner.mjs
 */
import { createD2Tour } from "../tour-d2.js";
import { d2WalkBoxes, d2FenceSegments } from "../variant-d2.js";

const tour = createD2Tour((x, y) => [x, y], d2WalkBoxes(), d2FenceSegments(), null, d2WalkBoxes(true));
const cam = { position: { copy() {} }, lookAt() {} };
const ctrl = { target: { copy() { return this; }, add() { return this; } } };
tour.start(cam, ctrl, { pose: { east: 0, north: 2.2, yaw: 0 } });

const GAP = 0.10;
const railY = 2.46 - GAP; // южный фасад
const cornerSE = 5.31 - 1;
const cornerSW = -4.42 - 1;
const cornerNE = 13.38 - 1;
const fails = [];

function run(label, x0, y0, dx, dy, steps, done) {
  tour.debugResetSlide();
  let x = x0;
  let y = y0;
  let slidFrames = 0;
  let stopped = false;
  for (let i = 0; i < steps; i++) {
    const r = tour.debugSlide(x, y, dx, dy);
    if (r.slid) slidFrames += 1;
    x = r.x;
    y = r.y;
    if (done(x, y)) break;
    if (r.moved < 1e-5) { stopped = true; break; }
  }
  const ok = done(x, y) && !stopped;
  console.log(`${ok ? "PASS" : "FAIL"} ${label}: end=(${x.toFixed(2)},${y.toFixed(2)}) slid=${slidFrames}${stopped ? " STOP" : ""}`);
  if (!ok) fails.push(label);
  return { x, y, slidFrames, stopped, ok };
}

// Уже на рельсе вдоль южного фасада — за SE угол
run("SE on rail", 1.0, railY, 0.08, 0, 90, (x) => x > cornerSE + 0.4);
// Упор по диагонали (включение по контакту) — за SE угол
run("SE engage diag", 1.0, railY - 0.05, 0.08, 0.032, 110, (x) => x > cornerSE + 0.4);
// На запад — за SW угол
run("SW on rail", -1.0, railY, -0.08, 0, 90, (x) => x < cornerSW - 0.4);
// Северный фасад — за NE угол
run("NE north face", 1.0, 18.88 + GAP, 0.08, 0, 180, (x) => x > cornerNE + 0.4);

if (fails.length) {
  console.error("FAIL:", fails.join(", "));
  process.exit(1);
}
console.log("PASS: outer corners walkable");
