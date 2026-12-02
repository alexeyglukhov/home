import { createD2Tour } from "../tour-d2.js";
import { d2WalkBoxes, d2FenceSegments } from "../variant-d2.js";
const planToWorld = (x, y) => [x, y];
const tour = createD2Tour(planToWorld, d2WalkBoxes(), d2FenceSegments(), null, d2WalkBoxes(true));
const cam = { position: { copy() {} }, lookAt() {} };
const ctrl = { target: { copy() { return this; }, add() { return this; } } };
tour.start(cam, ctrl, { pose: { east: 0, north: 2.2, yaw: 0 } });
const along = 0.08;
let x = 1.0, y = 2.31;
tour.debugResetSlide();
let maxX = x;
for (let i = 0; i < 120; i++) {
  const r = tour.debugSlide(x, y, along, along * 0.4);
  if (r.x > maxX) maxX = r.x;
  if (i < 3 || r.x > 3.7 || r.moved < 1e-5) {
    console.log(i, `(${x.toFixed(3)},${y.toFixed(3)})->(${r.x.toFixed(3)},${r.y.toFixed(3)}) mov=${r.moved.toFixed(4)} slid=${r.slid}`);
  }
  if (r.moved < 1e-5) break;
  x = r.x; y = r.y;
}
console.log("maxX", maxX.toFixed(3), "pastCorner", maxX > 4.5);
