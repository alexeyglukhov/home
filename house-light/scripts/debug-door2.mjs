import { createD2Tour } from "../tour-d2.js";
import { d2WalkBoxes, d2FenceSegments } from "../variant-d2.js";
const planToWorld = (x, y) => [x, y];
const tour = createD2Tour(planToWorld, d2WalkBoxes(), d2FenceSegments(), null, d2WalkBoxes(true));
const cam = { position: { copy() {} }, lookAt() {} };
const ctrl = { target: { copy() { return this; }, add() { return this; } } };
tour.start(cam, ctrl, { pose: { east: 0, north: 8, yaw: 0 } });

const DX = -1;
const midX = (-1.70 + -0.93) / 2 + DX;
const railY = 6.20 - 0.10; // just south of pantry wall

// 1) Slide along wall then turn north into door (the failure mode)
tour.debugResetSlide();
let x = midX - 1.2, y = railY;
console.log("slide along then into door, start", x.toFixed(2), y.toFixed(2));
for (let i = 0; i < 25; i++) {
  // engage slide: wish into wall + along
  const r = tour.debugSlide(x, y, 0.08, 0.03);
  x = r.x; y = r.y;
  if (i < 3 || i > 12) console.log("along", i, x.toFixed(3), y.toFixed(3), "slid", r.slid);
}
console.log("turn into door from", x.toFixed(3), y.toFixed(3));
for (let i = 0; i < 30; i++) {
  const r = tour.debugSlide(x, y, 0, 0.08); // north into pantry
  console.log("in", i, `(${x.toFixed(3)},${y.toFixed(3)})->(${r.x.toFixed(3)},${r.y.toFixed(3)}) mov=${r.moved.toFixed(4)} slid=${r.slid}`);
  if (r.moved < 1e-5) { console.log("STOP", tour.debugBlocked(r.x,r.y)); break; }
  x = r.x; y = r.y;
  if (y > 6.55) { console.log("ENTERED pantry/side"); break; }
}

// 2) straight through still works
tour.debugResetSlide();
x = midX; y = 5.9;
let ok = false;
for (let i = 0; i < 20; i++) {
  const r = tour.debugSlide(x, y, 0, 0.08);
  if (r.moved < 1e-5) break;
  x = r.x; y = r.y;
  if (y > 6.5) { ok = true; break; }
}
console.log("straight through", ok ? "PASS" : "FAIL", "at", x.toFixed(2), y.toFixed(2));
