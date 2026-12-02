import { createD2Tour } from "../tour-d2.js";
import { d2WalkBoxes, d2FenceSegments } from "../variant-d2.js";

const planToWorld = (x, y) => [x, y];
const tour = createD2Tour(planToWorld, d2WalkBoxes(), d2FenceSegments(), null, d2WalkBoxes(true));
const cam = { position: { copy() {} }, lookAt() {} };
const ctrl = { target: { copy() { return this; }, add() { return this; } } };
tour.start(cam, ctrl, { pose: { east: 0, north: 2.2, yaw: 0 } });

// Instrument via debug: walk until stop and dump nearby polys
const boxes = d2WalkBoxes();
const HOUSE_DX = -1;
function nearPolys(px, py, r = 0.5) {
  const hits = [];
  for (const b of boxes) {
    let [x0,y0,x1,y1]=b;
    if (x1<x0) [x0,x1]=[x1,x0];
    if (y1<y0) [y0,y1]=[y1,y0];
    // world = plan + HOUSE_DX on x
    x0 += HOUSE_DX; x1 += HOUSE_DX;
    const cx=(x0+x1)/2, cy=(y0+y1)/2;
    const dx=Math.max(x0-px, 0, px-x1);
    const dy=Math.max(y0-py, 0, py-y1);
    const d=Math.hypot(dx,dy);
    if (d < r) hits.push({b:[x0,y0,x1,y1], d: +d.toFixed(3), plan: b});
  }
  return hits;
}

let x=1.0, y=2.31;
tour.debugResetSlide();
const along=0.08;
for (let i=0;i<100;i++) {
  const r = tour.debugSlide(x,y, along, along*0.4);
  if (r.moved < 1e-5) {
    console.log("STOP at", x, y, "i", i);
    console.log("near", nearPolys(x,y,0.6));
    console.log("ahead+0.08", nearPolys(x+0.08,y,0.6));
    console.log("blk", tour.debugBlocked(x,y), "ahead", tour.debugBlocked(x+0.08,y));
    break;
  }
  if (i>=34) console.log(i, x.toFixed(3), "->", r.x.toFixed(3), "slid", r.slid, "mov", r.moved.toFixed(3));
  x=r.x; y=r.y;
}
