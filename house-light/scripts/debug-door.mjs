import { createD2Tour } from "../tour-d2.js";
import { d2WalkBoxes, d2FenceSegments } from "../variant-d2.js";

const planToWorld = (x, y) => [x, y];
const tour = createD2Tour(planToWorld, d2WalkBoxes(), d2FenceSegments(), null, d2WalkBoxes(true));
const cam = { position: { copy() {} }, lookAt() {} };
const ctrl = { target: { copy() { return this; }, add() { return this; } } };
tour.start(cam, ctrl, { pose: { east: 0, north: 8, yaw: 0 } });

const DX = -1;
// Door [-1.70, 6.20, -0.93, 6.38] → world x
const x0 = -1.70 + DX, x1 = -0.93 + DX;
const midX = (x0 + x1) / 2;
const doorY = 6.20;
console.log("door world x", x0.toFixed(2), "..", x1.toFixed(2), "width", (x1-x0).toFixed(2), "mid", midX.toFixed(2));

// Sample blocked across door throat (north→south through opening)
for (const y of [6.50, 6.40, 6.30, 6.25, 6.20, 6.15, 6.10, 6.00, 5.90]) {
  const row = [];
  for (let x = x0 - 0.15; x <= x1 + 0.15; x += 0.05) {
    const b = tour.debugBlocked(x, y);
    row.push(b.blocked || b.inside ? "#" : b.soft ? "s" : ".");
  }
  console.log("y="+y.toFixed(2), row.join(""));
}

// Walk south through door from kitchen/corridor without prior slide
tour.debugResetSlide();
let x = midX, y = 6.55;
console.log("\nwalk south through door from", x.toFixed(2), y.toFixed(2));
for (let i = 0; i < 40; i++) {
  const r = tour.debugSlide(x, y, 0, -0.08); // wish south into/through door
  console.log(i, `(${x.toFixed(3)},${y.toFixed(3)})->(${r.x.toFixed(3)},${r.y.toFixed(3)}) mov=${r.moved.toFixed(4)} slid=${r.slid}`);
  if (r.moved < 1e-5) {
    console.log("STOP", tour.debugBlocked(r.x, r.y));
    break;
  }
  x = r.x; y = r.y;
  if (y < 5.9) { console.log("PASSED into room"); break; }
}

// Approach from south (kitchen) north into pantry/laundry side
tour.debugResetSlide();
x = midX; y = 5.85;
console.log("\nwalk north through door from", x.toFixed(2), y.toFixed(2));
for (let i = 0; i < 40; i++) {
  const r = tour.debugSlide(x, y, 0, 0.08);
  if (i < 5 || r.moved < 1e-5 || r.y > 6.3) {
    console.log(i, `(${x.toFixed(3)},${y.toFixed(3)})->(${r.x.toFixed(3)},${r.y.toFixed(3)}) mov=${r.moved.toFixed(4)} slid=${r.slid}`);
  }
  if (r.moved < 1e-5) { console.log("STOP", tour.debugBlocked(r.x,r.y)); break; }
  x = r.x; y = r.y;
  if (y > 6.5) { console.log("PASSED"); break; }
}
