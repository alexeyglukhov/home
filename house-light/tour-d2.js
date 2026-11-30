// Свободная ходьба по варианту Д2. План: x на восток, y на север, до сдвига дома.
import * as THREE from "three";

const HOUSE_DX = -1;
const EYE = 1.75; // высота взгляда от пола
const WALK = 1.30;
const LOOK = 3;
const GAP = 0.20;
const GAP_REVEAL = 0.02;
const GAP_FENCE = 0.06; // тонкий забор — ближе, иначе «цепляет»
const GAP_FURN = 0.10;
/** У угла/торца длинной стены — почти без запаса (иначе косяк и угол запирают). */
const CORNER_ZONE = 0.65;
const JAMB_EDGE = 0.70;
const PITCH_MIN = -75 * Math.PI / 180;
const PITCH_MAX = 80 * Math.PI / 180;
const START = { x: -8.80, y: 12.220 };
const G = 9.8;
const JUMP_H = 0.70;
const JUMP_V0 = Math.sqrt(2 * G * JUMP_H); // вверх: fallV < 0
/** Вход в экскурсию с высоты: разгон по лучу взгляда, затем падение. */
const ENTRY_ACCEL = 14;
const ENTRY_V0 = 3;
const ENTRY_VMAX = 32;
const ENTRY_HIGH = 0.85; // выше пола+глаз — режим влёта
/** Воображаемая стена по краю кровли: падение за ~1 м до стен дома. */
const ROOF_EDGE_PAD = 1.0;

function inside(x, y, x0, y0, x1, y1) {
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

// Высота пола под ногами: дом, крыльцо со ступенями, терраса, плитка двора.
function groundAt(x, y) {
  if (inside(x, y, -4.04, 2.84, 4.93, 18.50) || inside(x, y, 5.12, 9.43, 13.02, 18.50)) return 0.44;
  if (inside(x, y, 5.323, 3.140, 8.495, 9.05)) return 0.40;
  if (inside(x, y, 5.323, 2.461, 5.490, 3.140) || inside(x, y, 7.988, 2.461, 8.495, 3.140)) return 0.40;
  if (inside(x, y, -5.368, 9.681, -4.20, 12.390)) return 0.40;
  if (inside(x, y, -6.009, 9.05, -4.20, 9.681) || inside(x, y, -6.009, 12.390, -4.20, 13.05)) return 0.40;
  if (inside(x, y, -6.009, 9.681, -5.368, 12.390)) {
    const tread = (-5.368 - -6.009) / 2;
    const step = x < -6.009 + tread ? 1 : 2;
    return 0.40 * step / 3;
  }
  if (inside(x, y, 5.490, 2.499, 7.988, 3.140)) {
    const tread = (3.140 - 2.499) / 2;
    const step = y < 2.499 + tread ? 1 : 2;
    return 0.40 * step / 3;
  }
  if (inside(x, y, -4.55, 11.729, -3.90, 12.710) || inside(x, y, -4.55, 9.376, -3.90, 10.357)) return 0.44;
  return 0.035;
}

export function d2TourPose(planToWorld) {
  const [e, n] = planToWorld(START.x + HOUSE_DX, START.y);
  const [e1, n1] = planToWorld(START.x + HOUSE_DX + 1, START.y);
  return { east: e, north: n, yaw: Math.atan2(e1 - e, n1 - n) };
}

export function createD2Tour(planToWorld, boxes, segments = [], shift = null, jumpBoxes = null) {
  const moveX = shift ? shift.x : HOUSE_DX;
  const moveY = shift ? shift.y : 0;
  function toWorld(x, y) {
    return planToWorld(x + moveX, y + moveY);
  }

  function quadOf(x0, y0, x1, y1) {
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => toWorld(x, y));
  }

  function bandOf(x0, y0, x1, y1, half) {
    const [e0, n0] = toWorld(x0, y0);
    const [e1, n1] = toWorld(x1, y1);
    const dx = e1 - e0;
    const dy = n1 - n0;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len * half;
    const ny = dx / len * half;
    return [[e0 + nx, n0 + ny], [e1 + nx, n1 + ny], [e1 - nx, n1 - ny], [e0 - nx, n0 - ny]];
  }

  function wallPolysFrom(list) {
    return list.map((b) => {
      let [x0, y0, x1, y1] = b;
      if (x1 < x0) [x0, x1] = [x1, x0];
      if (y1 < y0) [y0, y1] = [y1, y0];
      const poly = quadOf(x0, y0, x1, y1);
      poly.kind = "wall";
      return poly;
    });
  }

  /** Контур дома (стены с вырезами дверей) — без полос забора: для «влетел в контур → вниз». */
  const footprintPolys = wallPolysFrom(boxes);
  /** В прыжке — стены с вырезами окон (можно перепрыгнуть в проём). */
  const jumpWallPolys = wallPolysFrom(jumpBoxes || boxes);
  const housePolys = footprintPolys.slice();
  for (const [x0, y0, x1, y1, half] of segments) {
    const poly = bandOf(x0, y0, x1, y1, half || 0);
    poly.kind = "fence";
    housePolys.push(poly);
  }

  const origin = planToWorld(moveX, moveY);
  const east = planToWorld(moveX + 1, moveY);
  const north = planToWorld(moveX, moveY + 1);
  const bx = east[0] - origin[0];
  const bz = east[1] - origin[1];
  const by = north[0] - origin[0];
  const bw = north[1] - origin[1];
  const det = bx * bw - by * bz;

  function worldToWalk(e, n) {
    const dx = e - origin[0];
    const dz = n - origin[1];
    return [
      (bw * dx - by * dz) / det,
      (-bz * dx + bx * dz) / det,
    ];
  }

  function groundD2(e, n) {
    const [x, y] = worldToWalk(e, n);
    return groundAt(x, y);
  }

  let active = false;
  let camera = null;
  let controls = null;
  let obstacles = housePolys;
  /** Текущие коллайдеры: на земле — всё; в прыжке — окна вырезаны, забор проходим. */
  let colliders = housePolys;
  let airborne = false;
  let usingHouseWalls = true;
  let groundFn = groundD2;
  const home = d2TourPose(planToWorld);
  let e = home.east;
  let n = home.north;
  let eye = groundD2(e, n) + EYE;
  let yaw = home.yaw;
  let pitch = -7 * Math.PI / 180;
  let speed = 5;
  let vx = 0;
  let vy = 0;
  let fallV = 0; // вертикальная скорость: вниз > 0, вверх (прыжок) < 0
  let jumpQueued = false;
  let entryFlight = false;
  let entrySpeed = 0;
  /** @type {null | ((ox:number,oy:number,oz:number,dx:number,dy:number,dz:number,maxDist:number)=>number|null)} */
  let rayHitDist = null;
  const held = new Set();
  const look = new THREE.Vector3();
  const pos = new THREE.Vector3();
  const entryDir = new THREE.Vector3();

  function pointInPoly(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0];
      const yi = poly[i][1];
      const xj = poly[j][0];
      const yj = poly[j][1];
      if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function insideFootprint(px, py) {
    for (const poly of footprintPolys) {
      if (pointInPoly(px, py, poly)) return true;
    }
    return false;
  }

  /** Дистанция до стен дома (полосы/коробки boxes), без забора. */
  function distToHouseWalls(px, py) {
    let best = Infinity;
    for (const poly of footprintPolys) {
      measure(poly);
      if (skip(poly)) continue;
      const edge = closestEdge(px, py, poly);
      if (edge.d < best) best = edge.d;
    }
    return best;
  }

  /**
   * Край кровли: внутри контура дома или ≤ ROOF_EDGE_PAD до стены
   * (не ждать удара о стену).
   */
  function atRoofEdge(px, py) {
    if (insideFootprint(px, py)) return true;
    return distToHouseWalls(px, py) <= ROOF_EDGE_PAD;
  }

  /** Конец влёта → обычное падение на пол. */
  function beginEntryFall(inheritDown = 0) {
    entryFlight = false;
    entrySpeed = 0;
    fallV = Math.max(0, inheritDown);
  }

  function measure(poly) {
    if (poly.maxEdge != null) return;
    let minEdge = Infinity;
    let maxEdge = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < minEdge) minEdge = len;
      if (len > maxEdge) maxEdge = len;
    }
    poly.minEdge = minEdge;
    poly.maxEdge = maxEdge;
  }

  // Коробка / узкий короткий выступ не держат дистанцию (косяк, наличник).
  function skip(poly) {
    return poly.minEdge < 0.14 && poly.maxEdge < 0.65;
  }

  function closestEdge(px, py, poly) {
    let best = Infinity;
    let qx = px;
    let qy = py;
    let tx = 1;
    let ty = 0;
    let atVertex = false;
    let nearVertex = false;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      const edgeLen = Math.sqrt(len2) || 0;
      const raw = len2 ? ((px - a[0]) * dx + (py - a[1]) * dy) / len2 : 0;
      const t = Math.max(0, Math.min(1, raw));
      const cx = a[0] + t * dx;
      const cy = a[1] + t * dy;
      const d = Math.hypot(px - cx, py - cy);
      if (d < best) {
        best = d;
        qx = cx;
        qy = cy;
        tx = dx;
        ty = dy;
        atVertex = raw <= 0 || raw >= 1;
        const along = t * edgeLen;
        nearVertex = atVertex
          || along < CORNER_ZONE
          || edgeLen - along < CORNER_ZONE;
      }
    }
    return { d: best, qx, qy, tx, ty, atVertex, nearVertex };
  }

  function baseGap(poly) {
    if (poly.kind === "fence") return GAP_FENCE;
    if (poly.kind === "furn" || poly.kind === "car") return GAP_FURN;
    // тонкая длинная полоса (забор/рейка без kind)
    if (poly.minEdge < 0.22 && poly.maxEdge > 1.2) return GAP_FENCE;
    return GAP;
  }

  function isSolidBody(poly) {
    return poly.kind === "car";
  }

  function clearance(poly, edge) {
    // машины — полный зазор (без soft/углового «проскальзывания» внутрь)
    if (isSolidBody(poly)) return baseGap(poly);
    const len = Math.hypot(edge.tx, edge.ty);
    // торец / угол стены или забора — почти без запаса
    if (len < JAMB_EDGE || edge.atVertex || edge.nearVertex) return GAP_REVEAL;
    return baseGap(poly);
  }

  function syncColliders() {
    if (!airborne) {
      colliders = obstacles;
      return;
    }
    // В прыжке: забор не держит; стены — с вырезами окон (если дом из walk-boxes).
    const extra = [];
    for (const poly of obstacles) {
      if (poly.kind === "fence") continue;
      if (usingHouseWalls && poly.kind === "wall") continue;
      extra.push(poly);
    }
    colliders = (usingHouseWalls ? jumpWallPolys : []).concat(extra);
  }

  /** Soft только для забора/стен; машины — жёстко. */
  function blockedSoft(px, py) {
    for (const poly of colliders) {
      if (skip(poly)) continue;
      if (pointInPoly(px, py, poly)) return true;
      const edge = closestEdge(px, py, poly);
      if (isSolidBody(poly)) {
        if (edge.d < clearance(poly, edge)) return true;
      } else if (edge.d < GAP_REVEAL) {
        return true;
      }
    }
    return false;
  }

  function blocked(px, py) {
    for (const poly of colliders) {
      if (skip(poly)) continue;
      if (pointInPoly(px, py, poly)) return true;
      const edge = closestEdge(px, py, poly);
      if (edge.d < clearance(poly, edge)) return true;
    }
    return false;
  }

  /** Вытолкнуть изнутри полигона (стол/шкаф) — сильнее обычного pushOut. */
  function extractFromInside(px, py) {
    for (let pass = 0; pass < 16; pass++) {
      let moved = false;
      for (const poly of colliders) {
        if (skip(poly)) continue;
        if (!pointInPoly(px, py, poly)) continue;
        const edge = closestEdge(px, py, poly);
        const gap = baseGap(poly) + 0.04;
        const dist = Math.max(edge.d, 1e-6);
        px += (edge.qx - px) / dist * (edge.d + gap);
        py += (edge.qy - py) / dist * (edge.d + gap);
        moved = true;
      }
      if (!moved) break;
    }
    return [px, py];
  }

  function pushOut(px, py) {
    [px, py] = extractFromInside(px, py);
    for (let pass = 0; pass < 10; pass++) {
      let hit = false;
      for (const poly of colliders) {
        if (skip(poly)) continue;
        const inside = pointInPoly(px, py, poly);
        const edge = closestEdge(px, py, poly);
        const gap = clearance(poly, edge);
        if (!inside && edge.d >= gap) continue;
        hit = true;
        if (inside) {
          const dist = Math.max(edge.d, 1e-6);
          const push = edge.d + Math.max(gap, baseGap(poly)) + 0.02;
          px += (edge.qx - px) / dist * push;
          py += (edge.qy - py) / dist * push;
        } else if (edge.d < 1e-6) {
          const len = Math.hypot(edge.tx, edge.ty) || 1;
          px += -edge.ty / len * (gap + 0.001);
          py += edge.tx / len * (gap + 0.001);
        } else {
          const push = gap - edge.d + 0.001;
          px += (px - edge.qx) / edge.d * push;
          py += (py - edge.qy) / edge.d * push;
        }
      }
      if (!hit) break;
    }
    return extractFromInside(px, py);
  }

  /** Кандидаты скольжения: оси + проекции на грани (+ soft только у забора/стен). */
  function slideCandidates(px, py, sx, sy, soft = false) {
    const out = [];
    const hit = soft ? blockedSoft : blocked;
    const add = (qx, qy) => {
      // никогда не принимать точку внутри любого препятствия
      for (const poly of colliders) {
        if (!skip(poly) && pointInPoly(qx, qy, poly)) return;
      }
      if (hit(qx, qy)) return;
      out.push([qx, qy]);
    };
    add(px + sx, py);
    add(px, py + sy);
    add(px + sx * 0.7, py + sy * 0.7);
    const stepLen = Math.hypot(sx, sy) || 0;
    for (const poly of colliders) {
      if (skip(poly)) continue;
      // soft-slip не по рёбрам машин — только огибать жёстко
      if (soft && isSolidBody(poly)) continue;
      const edge = closestEdge(px, py, poly);
      const gap = clearance(poly, edge);
      if (edge.d > gap + 0.18) continue;
      const len = Math.hypot(edge.tx, edge.ty) || 1;
      const tx = edge.tx / len;
      const ty = edge.ty / len;
      const along = sx * tx + sy * ty;
      if (Math.abs(along) > 1e-8) add(px + tx * along, py + ty * along);
      if (stepLen > 1e-8) {
        add(px + tx * stepLen, py + ty * stepLen);
        add(px - tx * stepLen, py - ty * stepLen);
        add(px + tx * stepLen * 0.5, py + ty * stepLen * 0.5);
        add(px - tx * stepLen * 0.5, py - ty * stepLen * 0.5);
      }
    }
    return out;
  }

  function pickSlide(px, py, sx, sy, cands) {
    let best = null;
    let bestDot = 0;
    for (const [qx, qy] of cands) {
      const mx = qx - px;
      const my = qy - py;
      const dot = mx * sx + my * sy;
      if (dot > bestDot) {
        bestDot = dot;
        best = [qx, qy];
      }
    }
    return best;
  }

  function slide(px, py, dx, dy) {
    [px, py] = extractFromInside(px, py);
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-9) return pushOut(px, py);
    const steps = Math.max(1, Math.ceil(dist / 0.025));
    const sx = dx / steps;
    const sy = dy / steps;
    for (let i = 0; i < steps; i++) {
      [px, py] = extractFromInside(px, py);
      const nx = px + sx;
      const ny = py + sy;
      // прямой шаг только если не входим внутрь и не нарушаем зазор
      if (!blocked(nx, ny)) {
        let enters = false;
        for (const poly of colliders) {
          if (skip(poly)) continue;
          if (!pointInPoly(px, py, poly) && pointInPoly(nx, ny, poly)) {
            enters = true;
            break;
          }
        }
        if (!enters) {
          px = nx;
          py = ny;
          continue;
        }
      }
      let best = pickSlide(px, py, sx, sy, slideCandidates(px, py, sx, sy, false));
      // soft только вдоль забора/косяка стены — не через машину
      if (!best) best = pickSlide(px, py, sx, sy, slideCandidates(px, py, sx, sy, true));
      if (best) {
        px = best[0];
        py = best[1];
      }
    }
    return pushOut(px, py);
  }

  function place() {
    const cp = Math.cos(pitch);
    look.set(Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp).multiplyScalar(LOOK);
    pos.set(e, eye, n);
    camera.position.copy(pos);
    controls.target.copy(pos).add(look);
    camera.lookAt(controls.target);
  }

  function wish() {
    let fx = 0;
    let fy = 0;
    const fwdX = Math.sin(yaw);
    const fwdY = Math.cos(yaw);
    const leftX = Math.cos(yaw);
    const leftY = -Math.sin(yaw);
    if (held.has("ArrowUp") || held.has("KeyW")) { fx += fwdX; fy += fwdY; }
    if (held.has("ArrowDown") || held.has("KeyS")) { fx -= fwdX; fy -= fwdY; }
    if (held.has("ArrowLeft") || held.has("KeyA")) { fx += leftX; fy += leftY; }
    if (held.has("ArrowRight") || held.has("KeyD")) { fx -= leftX; fy -= leftY; }
    const len = Math.hypot(fx, fy);
    if (len > 1) { fx /= len; fy /= len; }
    return [fx * WALK * speed, fy * WALK * speed];
  }

  return {
    get active() { return active; },
    start(cam, ctrl, opts = {}) {
      camera = cam;
      controls = ctrl;
      active = true;
      const pose = opts.pose || home;
      e = pose.east;
      n = pose.north;
      yaw = pose.yaw;
      groundFn = opts.ground || groundD2;
      rayHitDist = typeof opts.rayHitDist === "function" ? opts.rayHitDist : null;
      usingHouseWalls = opts.keepHouse !== false;
      obstacles = (usingHouseWalls ? housePolys : []).concat(opts.obstacles || []);
      for (const poly of obstacles) measure(poly);
      for (const poly of jumpWallPolys) measure(poly);
      airborne = false;
      syncColliders();
      [e, n] = pushOut(e, n);
      const floor = groundFn(e, n) + EYE;
      // Стартуем с высоты/наклона камеры.
      eye = pose.eye != null && Number.isFinite(pose.eye) ? pose.eye : floor;
      pitch = pose.pitch != null && Number.isFinite(pose.pitch)
        ? Math.max(PITCH_MIN, Math.min(PITCH_MAX, pose.pitch))
        : -7 * Math.PI / 180;
      speed = 5;
      vx = 0;
      vy = 0;
      fallV = 0;
      jumpQueued = false;
      held.clear();
      // Высоко: влёт по лучу взгляда; уже у края кровли / у дома — сразу вниз.
      entryFlight = eye > floor + ENTRY_HIGH;
      entrySpeed = ENTRY_V0;
      if (entryFlight && atRoofEdge(e, n)) beginEntryFall(0);
      place();
    },
    stop() {
      active = false;
      held.clear();
      vx = 0;
      vy = 0;
      fallV = 0;
      jumpQueued = false;
      entryFlight = false;
      entrySpeed = 0;
      rayHitDist = null;
    },
    setSpeed(v) {
      const n = Math.round(Number(v));
      speed = n >= 1 && n <= 9 ? n : 5;
    },
    setMove(code, down) {
      if (!active) return;
      if (down) held.add(code);
      else held.delete(code);
    },
    clearMove() {
      held.clear();
      jumpQueued = false;
    },
    /** Прыжок ~70 см по ПКМ; срабатывает при следующем step, если стоим на полу. */
    jump() {
      if (!active) return;
      jumpQueued = true;
    },
    addLook(dx, dy) {
      if (!active || dx === 0 && dy === 0) return;
      const sens = 0.0022;
      yaw -= dx * sens;
      pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, pitch - dy * sens));
    },
    step(dt) {
      if (!active) return false;
      const stepDt = Math.min(Math.max(dt, 0), 0.05);

      // Влёт: разгон по лучу взгляда, пока не воображаемый край кровли (~1 м до стен).
      if (entryFlight) {
        const cp = Math.cos(pitch);
        entryDir.set(Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp);
        if (entryDir.lengthSq() < 1e-8) entryDir.set(0, -1, 0);
        else entryDir.normalize();
        entrySpeed = Math.min(ENTRY_VMAX, entrySpeed + ENTRY_ACCEL * stepDt);
        const dist = entrySpeed * stepDt;

        const wasEdge = atRoofEdge(e, n);
        const ne = e + entryDir.x * dist;
        const nn = n + entryDir.z * dist;
        const ny = eye + entryDir.y * dist;
        const nowEdge = atRoofEdge(ne, nn);
        const floorNext = groundFn(ne, nn) + EYE;

        // Долетели до края кровли (за метр до стен) — вниз, не дожидаясь стены.
        if (nowEdge && (!wasEdge || ny > floorNext + 0.25)) {
          e = ne;
          n = nn;
          eye = Math.max(ny, floorNext + 0.05);
          beginEntryFall(Math.max(2, -entryDir.y * entrySpeed));
          place();
          return true;
        }

        if (ny <= floorNext) {
          e = ne;
          n = nn;
          eye = floorNext;
          beginEntryFall(0);
          place();
          return true;
        }

        e = ne;
        n = nn;
        eye = ny;
        place();
        return true;
      }

      const [tx, ty] = wish();
      const k = 1 - Math.exp(-8 * stepDt);
      vx += (tx - vx) * k;
      vy += (ty - vy) * k;
      if (Math.hypot(vx, vy) < 0.01 && Math.hypot(tx, ty) === 0) { vx = 0; vy = 0; }
      let floor = groundFn(e, n) + EYE;
      let above = eye - floor;
      if (jumpQueued) {
        jumpQueued = false;
        if (above < 0.06 && fallV >= -0.05) fallV = -JUMP_V0;
      }
      // Прыжок: забор проходим, окна — сквозь вырезы; только пока в воздухе.
      airborne = fallV < -0.01 || above > 0.08;
      syncColliders();
      [e, n] = slide(e, n, vx * stepDt, vy * stepDt);
      floor = groundFn(e, n) + EYE;
      above = eye - floor;
      // В воздухе (прыжок / падение): одна баллистика g — разгон вверх, стоп в апогее, падение обратно.
      if (fallV < 0 || above > 0.02) {
        fallV = Math.min(18, fallV + G * stepDt);
        const next = eye - fallV * stepDt;
        if (next <= floor && fallV >= 0) {
          eye = floor;
          fallV = 0;
          airborne = false;
          syncColliders();
          [e, n] = pushOut(e, n);
        } else {
          eye = next;
        }
      } else if (floor - eye > 0.015) {
        fallV = 0;
        airborne = false;
        syncColliders();
        const rise = 1 - Math.exp(-24 * stepDt);
        eye += (floor - eye) * rise;
      } else {
        eye = floor;
        fallV = 0;
        if (airborne) {
          airborne = false;
          syncColliders();
          [e, n] = pushOut(e, n);
        }
      }
      place();
      return true;
    },
  };
}

// Дневной свет из окон: без него внутренние стены красит только общая засветка
// и они выглядят одинаково. Прожектор стоит у проёма и светит в комнату.
const WINDOWS = [
  { x: -3.55, y: 4.22, dx: 1, dy: 0, h: 1.78, wide: 0.9 },
  { x: -3.55, y: 8.07, dx: 1, dy: 0, h: 1.78, wide: 0.55 },
  { x: -3.55, y: 9.87, dx: 1, dy: 0, h: 1.45, wide: 0.7 },
  { x: -3.55, y: 12.22, dx: 1, dy: 0, h: 1.45, wide: 0.7 },
  { x: -3.55, y: 14.32, dx: 1, dy: 0, h: 1.78, wide: 0.5 },
  { x: -3.55, y: 17.16, dx: 1, dy: 0, h: 1.78, wide: 1.0 },
  { x: -2.68, y: 3.35, dx: 0, dy: 1, h: 1.78, wide: 0.9 },
  { x: 2.84, y: 3.35, dx: 0, dy: 1, h: 1.50, wide: 1.15 },
  { x: 4.45, y: 4.85, dx: -1, dy: 0, h: 1.50, wide: 1.15 },
  { x: -0.69, y: 18.05, dx: 0, dy: -1, h: 1.78, wide: 0.7 },
  { x: 3.00, y: 18.05, dx: 0, dy: -1, h: 1.78, wide: 1.0 },
  { x: 6.75, y: 18.05, dx: 0, dy: -1, h: 1.78, wide: 0.5 },
  { x: 11.02, y: 18.05, dx: 0, dy: -1, h: 1.78, wide: 0.75 },
  { x: 12.55, y: 11.82, dx: -1, dy: 0, h: 1.78, wide: 1.0 },
  { x: 12.55, y: 16.60, dx: -1, dy: 0, h: 1.78, wide: 1.0 },
  { x: 6.74, y: 9.95, dx: 0, dy: 1, h: 1.78, wide: 0.5 },
  { x: 9.08, y: 9.95, dx: 0, dy: 1, h: 1.78, wide: 0.5 },
  { x: 11.42, y: 9.95, dx: 0, dy: 1, h: 1.78, wide: 0.75 },
];

// Окна варианта Д3. Прожектор стоит в комнате, в 45 см от проёма, а не в стене.
export const D3_WINDOWS = [
  { x: 5.76, y: 18.25, dx: 0, dy: -1, h: 1.78, wide: 0.57 },
  { x: -3.77, y: 8.07, dx: 1, dy: 0, h: 1.78, wide: 0.58 },
  { x: -3.80, y: 17.16, dx: 1, dy: 0, h: 1.78, wide: 1.97 },
  { x: -3.79, y: 4.22, dx: 1, dy: 0, h: 1.78, wide: 1.97 },
  { x: -0.69, y: 18.23, dx: 0, dy: -1, h: 1.78, wide: 0.98 },
  { x: 12.77, y: 11.11, dx: -1, dy: 0, h: 1.78, wide: 1.97 },
  { x: 12.76, y: 16.67, dx: -1, dy: 0, h: 1.78, wide: 1.97 },
  { x: 2.99, y: 18.25, dx: 0, dy: -1, h: 1.78, wide: 1.97 },
  { x: 11.02, y: 18.27, dx: 0, dy: -1, h: 1.78, wide: 0.98 },
  { x: -2.68, y: 3.12, dx: 0, dy: 1, h: 1.78, wide: 1.97 },
  { x: -3.78, y: 14.32, dx: 1, dy: 0, h: 1.78, wide: 0.58 },
  { x: 2.84, y: 3.12, dx: 0, dy: 1, h: 1.50, wide: 2.97 },
  { x: 4.66, y: 4.85, dx: -1, dy: 0, h: 1.50, wide: 2.97 },
  { x: 8.18, y: 18.24, dx: 0, dy: -1, h: 1.78, wide: 0.57 },
  { x: 6.61, y: 9.69, dx: 0, dy: 1, h: 1.50, wide: 0.78 },
  { x: 8.69, y: 9.70, dx: 0, dy: 1, h: 1.78, wide: 0.57 },
  { x: 12.79, y: 14.01, dx: -1, dy: 0, h: 1.78, wide: 0.57 },
];

export function createTourDaylight(planToWorld, windows = WINDOWS, shift = null) {
  const moveX = shift ? shift.x : HOUSE_DX;
  const moveY = shift ? shift.y : 0;
  const group = new THREE.Group();
  group.name = "tour-daylight";
  group.visible = false;
  const spots = [];
  for (const win of windows) {
    // Источник у окна, но выше мебели; луч вглубь комнаты на пол —
    // не бить в открытые фасады полых шкафов у подоконника.
    const [e, n] = planToWorld(win.x + moveX, win.y + moveY);
    const [te, tn] = planToWorld(win.x + moveX + win.dx * 4.5, win.y + moveY + win.dy * 4.5);
    const spotY = Math.max(2.05, win.h + 0.55);
    const spot = new THREE.SpotLight(0xfff3dc, 0, 9, 0.55, 0.88, 1.4);
    spot.position.set(e, spotY, n);
    spot.target.position.set(te, 0.2, tn);
    spot.castShadow = false;
    spot.userData.base = 3.2 + win.wide * 1.8;
    group.add(spot, spot.target);
    spots.push(spot);
  }
  return {
    object: group,
    setElevation(el) {
      const night = Math.max(0, Math.min(1, (4 - el) / 10));
      const day = el > 0 ? Math.max(0.4, Math.min(1, el / 20)) : 0.06;
      for (const spot of spots) {
        spot.intensity = spot.userData.base * day * (1 - night * 0.9);
      }
    },
  };
}
