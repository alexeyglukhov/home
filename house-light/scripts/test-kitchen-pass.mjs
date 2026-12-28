/**
 * Проход на кухню 3.1d у западной стены мимо острова H02 (щель ~0.69 м).
 * Запуск: node --experimental-loader ./scripts/three-alias.mjs ./scripts/test-kitchen-pass.mjs [../tour-d2.js]
 */
import { readFileSync } from "node:fs";
import { v31dWalkBoxes, v31dFenceSegments, V31D_BASE } from "../variant-31d.js";

const tourPath = process.argv[2] || "../tour-d2.js";
const { createD2Tour } = await import(tourPath);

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
  // линейная часть обратима: решаем 2×2
  const [ox, oy] = planToWorld(0, 0);
  const [ax, ay] = planToWorld(1, 0);
  const [bx, by] = planToWorld(0, 1);
  const m00 = ax - ox, m10 = ay - oy, m01 = bx - ox, m11 = by - oy;
  const det = m00 * m11 - m01 * m10;
  const de = e - ox, dn = n - oy;
  return [(de * m11 - dn * m01) / det, (m00 * dn - m10 * de) / det];
}

const root = new URL("..", import.meta.url);
const catalog = JSON.parse(readFileSync(new URL("furniture/catalog.json", root)));
const meta = JSON.parse(readFileSync(new URL("furniture/model-meta.json", root))).models;
const layout = JSON.parse(readFileSync(new URL("data/furniture/v31d.json", root)));
const items = layout.items || layout.placed || layout;
const byId = new Map((catalog.items || catalog.models || catalog).map((c) => [c.id, c]));

function walkPoly(data) {
  if (data.wall) return null;
  const cat = byId.get(data.id);
  const block = cat?.blockWalk ?? /^[WGHL]/.test(data.id);
  if (!block || cat?.car) return null;
  const PAD = 0.01;
  const sx = Math.abs(data.sx || 1);
  const sz = Math.abs(data.sz || 1);
  let baseW = data.cmW || 0.8;
  let baseD = data.cmD || 0.8;
  const fitted = meta[data.id]?.fittedM;
  if (fitted?.w > 0.05 && fitted?.d > 0.05) {
    if (baseW > fitted.w * 1.35) baseW = fitted.w;
    if (baseD > fitted.d * 1.35) baseD = fitted.d;
    if (sx > 1.05 && baseW > fitted.w * sx * 0.88) baseW = fitted.w;
    if (sz > 1.05 && baseD > fitted.d * sz * 0.88) baseD = fitted.d;
  }
  const hw = Math.max(0.25, baseW * sx + 2 * PAD) * 0.5;
  const hd = Math.max(0.25, baseD * sz + 2 * PAD) * 0.5;
  const [cx, cz] = planToWorld(data.x, data.y);
  const c = Math.cos(data.yaw || 0);
  const s = Math.sin(data.yaw || 0);
  const corners = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]
    .map(([lx, lz]) => [cx + lx * c + lz * s, cz - lx * s + lz * c]);
  corners.kind = "furn-wall";
  corners.minEdge = Math.min(2 * hw, 2 * hd);
  corners.maxEdge = Math.max(2 * hw, 2 * hd);
  corners.fromLayout = true;
  return corners;
}
const furn = items.map(walkPoly).filter(Boolean);

const cam = {
  position: { copy() {}, set() {} },
  userData: {},
  lookAt() {},
  quaternion: { setFromEuler() {} },
  rotation: { set() {} },
  up: { set() {} },
};
const ctrl = { target: { copy() { return this; }, add() { return this; }, set() { return this; } }, update() {} };

function northYaw() {
  const [e0, n0] = planToWorld(0, 0);
  const [e1, n1] = planToWorld(0, 1);
  return Math.atan2(e1 - e0, n1 - n0);
}

function run(startPlan, key = "KeyW", frames = 240) {
  const tour = createD2Tour(planToWorld, v31dWalkBoxes(), v31dFenceSegments(V31D_BASE), V31D_BASE, v31dWalkBoxes(true));
  const [se, sn] = planToWorld(...startPlan);
  tour.start(cam, ctrl, {
    pose: { east: se, north: sn, yaw: northYaw(), eye: 0.57 + 1.5 },
    keepHouse: true,
    ground: () => 0.57,
    obstacles: furn,
  });
  tour.setMove(key, true);
  let maxY = -Infinity;
  let latJump = 0;
  let minSdf = Infinity;
  let [lx] = startPlan;
  for (let i = 0; i < frames; i++) {
    tour.step(1 / 60);
    const p = tour.getPose();
    const [px, py] = worldToPlan(p.east, p.north);
    maxY = Math.max(maxY, py);
    // Внутри щели: вход огибает торец острова обычным скольжением маски,
    // со смещённого старта камера плавно уходит к середине (до ~3 см за кадр на скорости 5).
    if (py > 14.1 && py < 15.0) {
      latJump = Math.max(latJump, Math.abs(px - lx));
      minSdf = Math.min(minSdf, tour.debugSampleSdf(p.east, p.north));
    }
    lx = px;
  }
  const p = tour.getPose();
  return { end: worldToPlan(p.east, p.north), maxY, latJump, minSdf };
}

const fails = [];
// Остров H02: юг ~13.80, север ~15.05. Проход x ∈ [−5.21, −4.52].
for (const x of [-4.95, -4.85, -4.75]) {
  const r = run([x, 12.6]);
  const ok = r.maxY > 15.6 && r.latJump <= 0.03 && r.minSdf >= 0.095;
  console.log(`${ok ? "PASS" : "FAIL"} start x=${x} → end (${r.end[0].toFixed(3)}, ${r.end[1].toFixed(3)}) maxY=${r.maxY.toFixed(3)} latJump=${r.latJump.toFixed(4)} minSdf=${r.minSdf.toFixed(3)}`);
  if (!ok) fails.push(x);
}
// Обратно из кухни в гостиную.
{
  const r = run([-4.85, 16.2], "KeyS");
  const ok = r.end[1] < 13.4 && r.latJump <= 0.03 && r.minSdf >= 0.095;
  console.log(`${ok ? "PASS" : "FAIL"} back from kitchen → end (${r.end[0].toFixed(3)}, ${r.end[1].toFixed(3)}) latJump=${r.latJump.toFixed(4)} minSdf=${r.minSdf.toFixed(3)}`);
  if (!ok) fails.push("back");
}
if (fails.length) {
  console.log("FAILED:", fails.join(", "));
  process.exitCode = 1;
}
