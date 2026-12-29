// Свободная ходьба по варианту Д2. План: x на восток, y на север, до сдвига дома.
import * as THREE from "three";
import { createNavMask } from "./tour-nav-mask.js?v=17";

const HOUSE_DX = -1;
const EYE = 1.50; // высота взгляда от пола: верх дверей 1.88 м, запас над головой
const WALK = 1.30;
/** Боком быстрее прежнего потолка 1 м/с, но всё ещё медленнее хода вперёд. */
const STRAFE_MPS = 2.00;
const LOOK = 3;
/** Мин. дистанция до непроходимого (стены, шкафы, забор…) — упор не до грани. */
const GAP_MIN = 0.10;
const GAP = GAP_MIN;
/** Углы/торцы стен — ближе, иначе вход в метровый проход клинит. Грани корпуса — GAP_MIN. */
const GAP_REVEAL = 0.02;
const GAP_FENCE = GAP_MIN;
const GAP_FURN = GAP_MIN;
/** Скольжение вдоль корпуса шкафа. */
const GAP_FURN_SLIDE = GAP_MIN;
/** Мин. ширина прохода (человек). Уже — как стена, в щель за шкаф не лезем. */
const PERSON_WIDTH = 0.42;
/** Выступ от плоскости рельса: меньше — soft игнорирует (уступы/наличники). */
const BUMP_SLIP = 0.40;
/** В зоне 10 см от рельса — любой выступ/щель не цепляем. */
const BUMP_IGNORE = GAP_MIN + 0.02;
/**
 * Шов рельса стена↔стена / шкаф↔шкаф / стена↔шкаф:
 * выступ грани <10 см и щель <10 см — граница игнор, рельс продолжается.
 */
const RAIL_SEAM = GAP_MIN;
/** Торец стены тоньше этого — не «большое препятствие» (типичная толщина ≤10–15 см). */
const THIN_END = 0.15;
/** Зона скольжения: упор на GAP_MIN и чуть дальше (не середина коридора). */
const RAIL_ENGAGE = GAP_MIN + 0.15;
/** Дистанция удержания на рельсе (= мин. зазор 10 см). */
const GAP_SLIDE = GAP_MIN;
/**
 * После конца грани: ещё столько вдоль плоскости рельса в свободу
 * (обход внешнего угла), по soft-правилам скольжения.
 */
const RAIL_COAST = 0.20;
/** Широкий проём — сброс скольжения (уже щели пропускаем). */
const OPENING_MIN = 0.70;
/** У угла/торца стены — почти без запаса. 0.65 клинил нишу: цепляло задолго до шкафа. */
const CORNER_ZONE = 0.28;
/** Промежуточные точки хода: slide() режет сдвиг кадра на куски не длиннее этого. */
const SLIDE_CHUNK = 0.025;
const JAMB_EDGE = 0.70;
const PITCH_MIN = -82 * Math.PI / 180;
const PITCH_MAX = 89 * Math.PI / 180;
const LOOK_DOWN_FWD = 0.18;
const LOOK_DOWN_FROM = -0.16;
const START = { x: -8.80, y: 12.220 };
const G = 9.8;
const JUMP_H = 0.70;
const JUMP_V0 = Math.sqrt(2 * G * JUMP_H); // вверх: fallV < 0
/** Вход в экскурсию с высоты: разгон по лучу взгляда, затем падение. */
const ENTRY_ACCEL = 8;
const ENTRY_V0 = 3;
const ENTRY_VMAX = 18;
/** Потолок наследуемой скорости при срыве в падение (не сырой entrySpeed). */
const ENTRY_FALL_INHERIT_MAX = 8;
const ENTRY_HIGH = 0.85; // выше пола+глаз — режим влёта
/** Разгон/тормоз wish: меньше = плавнее (было 8). */
const MOVE_ACCEL_RATE = 3.2;
/** Потолок ускорения на старте и торможении, м/с². */
const MOVE_ACCEL_MAX = 11;
/** Подъём глаза к ступени/полу: меньше = мягче (было 24). */
const EYE_RISE_RATE = 12;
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
  /** Растровая маска пола (11 см): земная и прыжковая (без забора, окна вырезаны). */
  const navMaskGround = createNavMask();
  const navMaskJump = createNavMask();
  function activeNavMask() {
    return airborne ? navMaskJump : navMaskGround;
  }
  /** Полигон world EN → walk/plan (осевая сетка маски). */
  function polyToWalk(poly) {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      out.push(worldToWalk(poly[i][0], poly[i][1]));
    }
    if (poly.kind) out.kind = poly.kind;
    return out;
  }
  function worldDeltaToWalk(de, dn) {
    return [
      (bw * de - by * dn) / det,
      (-bz * de + bx * dn) / det,
    ];
  }
  function rebuildNavMasks() {
    const ground = [];
    for (const poly of obstacles) {
      if (poly && poly.length >= 3) ground.push(polyToWalk(poly));
    }
    navMaskGround.rebuild(ground);
    const jump = [];
    for (const poly of obstacles) {
      if (!poly || poly.length < 3) continue;
      if (poly.kind === "fence") continue;
      if (usingHouseWalls && poly.kind === "wall") continue;
      jump.push(polyToWalk(poly));
    }
    if (usingHouseWalls) {
      for (const poly of jumpWallPolys) {
        if (poly && poly.length >= 3) jump.push(polyToWalk(poly));
      }
    }
    navMaskJump.rebuild(jump);
  }
  /** Полный список obstacles (с мебелью) — EDT после посадки, не на startTour. */
  let deferredNavExtra = null;
  /** Фоновый prewarm до клика «Экскурсия» — иначе первый вход = longtask и «дом пропал». */
  let prewarmed = false;
  let prewarmExtraLen = -1;
  const home = d2TourPose(planToWorld);
  let e = home.east;
  let n = home.north;
  let eye = groundD2(e, n) + EYE;
  let yaw = home.yaw;
  let pitch = -7 * Math.PI / 180;
  let speed = 5;
  let vx = 0;
  let vy = 0;
  let bodyClearX = 0;
  let bodyClearY = 0;
  /** Прошлый шаг камеры: резкий поворот у косяка иначе даёт рывок в зеркале. */
  let lastWalkDx = 0;
  let lastWalkDy = 0;
  /** После бокового хода камеру на докате не отодвигать от шкафа. */
  let strafeCoast = false;
  /** Ось бокового хода: после обхода косяка скорость не оставлять повёрнутой к стеклу. */
  let strafeAxisX = 0;
  let strafeAxisY = 0;
  /** Сглаженный шаг вдоль шкафа: у косяка скорость садится постепенно, без обрыва. */
  let strafeAlongCap = 0;
  /** Сглаженный сдвиг к свободному полу: скачок сдвига в зеркале читается дрожью. */
  let strafeLat = 0;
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
    fallV = Math.max(0, Math.min(ENTRY_FALL_INHERIT_MAX, inheritDown));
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
  // Шкаф/машина — никогда не skip: иначе «проходимы насквозь».
  function skip(poly) {
    if (poly.kind === "furn-wall" || poly.kind === "car") return false;
    return poly.minEdge < 0.14 && poly.maxEdge < 0.65;
  }

  function closestEdge(px, py, poly) {
    let best = Infinity;
    let bestScore = Infinity;
    let qx = px;
    let qy = py;
    let tx = 1;
    let ty = 0;
    let atVertex = false;
    let nearVertex = false;
    let along = 0;
    let edgeLenBest = 0;
    // шкаф = габаритный параллелограмм: длинная грань важнее торца
    // (иначе прыжки по швам/коротким рёбрам ряда модулей)
    const preferLong = poly?.kind === "furn-wall" && (poly.maxEdge || 0) >= 0.9;
    const longMin = preferLong ? Math.max(0.7, (poly.maxEdge || 0) * 0.55) : 0;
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
      // штраф торцу шкафа: выбираем фасад параллелограмма, не стык модулей
      const score = preferLong && edgeLen < longMin ? d + 0.35 : d;
      if (score < bestScore - 1e-9 || (Math.abs(score - bestScore) < 1e-9 && d < best)) {
        bestScore = score;
        best = d;
        qx = cx;
        qy = cy;
        tx = dx;
        ty = dy;
        atVertex = raw <= 0 || raw >= 1;
        along = t * edgeLen;
        edgeLenBest = edgeLen;
        nearVertex = atVertex
          || along < CORNER_ZONE
          || edgeLen - along < CORNER_ZONE;
      }
    }
    return { d: best, qx, qy, tx, ty, atVertex, nearVertex, along, edgeLen: edgeLenBest };
  }

  function baseGap(poly) {
    if (poly.kind === "fence") return GAP_FENCE;
    if (poly.kind === "furn") return GAP_FURN;
    if (poly.kind === "furn-wall" || poly.kind === "car") return GAP;
    if (poly.minEdge < 0.22 && poly.maxEdge > 1.2) return GAP_FENCE;
    return GAP;
  }

  function isSolidBody(poly) {
    // Машины жёстко. Шкаф — не solid: soft по нему выкл (иначе унос в нишу).
    return poly.kind === "car";
  }

  function isWallPoly(poly) {
    return poly.kind === "wall" || poly.kind == null;
  }

  function clearance(poly, edge) {
    if (isSolidBody(poly)) return baseGap(poly);
    // Шкаф: одна дистанция; углы стыка считаем через furnFaceDist, не vertex.
    if (poly.kind === "furn-wall") return GAP_FURN_SLIDE;
    // Длинные грани стен — GAP_MIN; торцы — GAP_REVEAL (иначе pushOut отбрасывает от внешнего угла).
    if (isWallPoly(poly)) {
      if (edge && isThinEndEdge(edge.edgeLen, poly)) return GAP_REVEAL;
      if (edge && (edge.atVertex || edge.nearVertex) && edge.edgeLen < 0.55) return GAP_REVEAL;
      return GAP_MIN;
    }
    const len = Math.hypot(edge.tx, edge.ty);
    if (len < JAMB_EDGE) return GAP_REVEAL;
    if (edge.atVertex || edge.nearVertex) return GAP_REVEAL;
    return baseGap(poly);
  }

  /** Короткое ребро / тонкая стена — торец, не капитальная грань. */
  function isThinEndEdge(edgeLen, poly) {
    if (edgeLen > 0 && edgeLen < 0.55) return true;
    if (poly?.minEdge != null && poly.minEdge <= THIN_END && edgeLen <= poly.minEdge + 0.08) {
      return true;
    }
    return false;
  }

  /**
   * Стена: GAP_MIN до длинных граней.
   * Торцы (толщина) — только GAP_REVEAL: иначе внешний угол / стык крыла
   * даёт мёртвую зону 10 см и полный стоп.
   */
  function wallBlocksPoint(px, py, poly, gap = GAP_MIN) {
    if (pointInPoly(px, py, poly)) return true;
    const [cx, cy] = polyCentroid(poly);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const edx = b[0] - a[0];
      const edy = b[1] - a[1];
      const edgeLen = Math.hypot(edx, edy) || 1e-9;
      const tx = edx / edgeLen;
      const ty = edy / edgeLen;
      let nx = -ty;
      let ny = tx;
      if ((cx - a[0]) * nx + (cy - a[1]) * ny > 0) {
        nx = -nx;
        ny = -ny;
      }
      const pd = (px - a[0]) * nx + (py - a[1]) * ny;
      if (pd < 0) continue;
      const t = (px - a[0]) * tx + (py - a[1]) * ty;
      if (t < -0.08 || t > edgeLen + 0.08) continue;
      // за торцом сегмента грань не продлеваем: работает дистанция
      // до вершины угла (иначе у косяков/внешних углов мёртвый карман)
      if (t < 0 || t > edgeLen) {
        const dt = t < 0 ? -t : t - edgeLen;
        if (Math.hypot(pd, dt) < GAP_REVEAL - 0.001) return true;
        continue;
      }
      // допуск 1 мм: snap на GAP float-ом даёт pd=0,0999… и мёртвую зону
      if (isThinEndEdge(edgeLen, poly)) {
        if (pd < GAP_REVEAL - 0.001) return true;
        continue;
      }
      // внешний угол двух стен (крыло): к вершине сжимаем GAP.
      // Не трогаем торец у шкафа/косяка — там нет второй длинной стены.
      let gUse = gap;
      const distEnd = Math.min(t, edgeLen - t);
      if (distEnd < CORNER_ZONE && edgeLen >= 1.0) {
        const vx = t < edgeLen * 0.5 ? a[0] : b[0];
        const vy = t < edgeLen * 0.5 ? a[1] : b[1];
        let wingCorner = false;
        let furnNear = false;
        for (const other of colliders) {
          if (skip(other)) continue;
          if (other.kind === "furn-wall") {
            if (closestEdge(px, py, other).d < PERSON_WIDTH) furnNear = true;
            continue;
          }
          if (other === poly || !isWallPoly(other)) continue;
          for (let k = 0; k < other.length; k++) {
            const oa = other[k];
            const ob = other[(k + 1) % other.length];
            const oex = ob[0] - oa[0];
            const oey = ob[1] - oa[1];
            const oLen = Math.hypot(oex, oey);
            if (oLen < 1.0) continue;
            const otx = oex / oLen;
            const oty = oey / oLen;
            if (Math.abs(otx * tx + oty * ty) > 0.40) continue;
            // вершина другого ребра у нашей вершины
            const dA = Math.hypot(oa[0] - vx, oa[1] - vy);
            const dB = Math.hypot(ob[0] - vx, ob[1] - vy);
            if (Math.min(dA, dB) < 0.35) {
              wingCorner = true;
              break;
            }
          }
          if (wingCorner) break;
        }
        if (wingCorner && !furnNear) {
          const u = distEnd / CORNER_ZONE;
          gUse = GAP_REVEAL + (gap - GAP_REVEAL) * u * u;
        }
      }
      if (pd < gUse - 0.001) return true;
    }
    return false;
  }

  /**
   * Блок шкафом: фасад/спинка всегда; бок — только если заходим сбоку
   * (не из‑за стыка двух шкафов перед фасадом).
   */
  function furnBlocksPoint(px, py, poly, gap = GAP_FURN_SLIDE) {
    // только длинные грани (фасад/спинка). Бока/стык налазящих шкафов не клинят.
    // pointInPoly на пересечении двух AABB давал ложный упор на шве.
    const longMin = Math.max(0.55, (poly.maxEdge || 0) * 0.72);
    let frontD = Infinity;
    let sideD = Infinity;
    let inside = pointInPoly(px, py, poly);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const edx = b[0] - a[0];
      const edy = b[1] - a[1];
      const edgeLen = Math.hypot(edx, edy);
      if (edgeLen < 0.45) continue;
      const t = ((px - a[0]) * edx + (py - a[1]) * edy) / (edgeLen * edgeLen);
      if (t < -0.02 || t > 1.02) continue;
      const qx = a[0] + t * edx;
      const qy = a[1] + t * edy;
      const d = Math.hypot(px - qx, py - qy);
      if (edgeLen >= longMin) {
        if (d < frontD) frontD = d;
      } else if (d < sideD) {
        sideD = d;
      }
    }
    // «внутри» только если уже за фасадом (не ложный шов overlapping AABB)
    if (inside && frontD < gap * 0.5) return true;
    if (!inside && frontD < gap) return true;
    if (sideD < gap && frontD > gap + 0.15) return true;
    return false;
  }

  /**
   * Узкая щель между стеной и шкафом (или двумя шкафами напротив):
   * сумма дистанций < PERSON_WIDTH и направления почти противоположны.
   * Наружный угол шкафа в комнате (перпендикуляр) — не pinch.
   */
  function inTightPinch(px, py) {
    let wallD = Infinity;
    let wallQx = 0;
    let wallQy = 0;
    let furnD = Infinity;
    let furnQx = 0;
    let furnQy = 0;
    let furn2D = Infinity;
    let furn2Qx = 0;
    let furn2Qy = 0;
    for (const poly of colliders) {
      if (skip(poly)) continue;
      if (pointInPoly(px, py, poly)) {
        if (isWallPoly(poly) || poly.kind === "furn-wall" || poly.kind === "car") return true;
        continue;
      }
      const edge = closestEdge(px, py, poly);
      if (isWallPoly(poly)) {
        if (edge.d < wallD) {
          wallD = edge.d;
          wallQx = edge.qx;
          wallQy = edge.qy;
        }
      } else if (poly.kind === "furn-wall" || poly.kind === "car") {
        if (edge.d < furnD) {
          furn2D = furnD;
          furn2Qx = furnQx;
          furn2Qy = furnQy;
          furnD = edge.d;
          furnQx = edge.qx;
          furnQy = edge.qy;
        } else if (edge.d < furn2D) {
          furn2D = edge.d;
          furn2Qx = edge.qx;
          furn2Qy = edge.qy;
        }
      }
    }
    const oppose = (ax, ay, bx, by, da, db) => {
      if (!(da < PERSON_WIDTH && db < PERSON_WIDTH && da + db < PERSON_WIDTH)) return false;
      const lx = ax - px;
      const ly = ay - py;
      const rx = bx - px;
      const ry = by - py;
      const ll = Math.hypot(lx, ly) || 1;
      const rr = Math.hypot(rx, ry) || 1;
      return (lx * rx + ly * ry) / (ll * rr) <= -0.35;
    };
    // только стена↔шкаф: стык двух шкафов в ряду — не pinch (иначе клинит шов)
    if (oppose(wallQx, wallQy, furnQx, furnQy, wallD, furnD)) return true;
    return false;
  }

  /** Ближайшие точки двух отрезков. s/t — параметры на [0,1]. */
  function closestSegSeg(ax, ay, bx, by, cx, cy, dx, dy) {
    const ux = bx - ax;
    const uy = by - ay;
    const vx = dx - cx;
    const vy = dy - cy;
    const wx = ax - cx;
    const wy = ay - cy;
    const aa = ux * ux + uy * uy;
    const bb = ux * vx + uy * vy;
    const cc = vx * vx + vy * vy;
    const dd = ux * wx + uy * wy;
    const ee = vx * wx + vy * wy;
    const denom = aa * cc - bb * bb;
    let s;
    let t;
    if (denom < 1e-12) {
      s = 0;
      t = cc > 1e-12 ? Math.max(0, Math.min(1, ee / cc)) : 0;
    } else {
      s = Math.max(0, Math.min(1, (bb * ee - cc * dd) / denom));
      t = cc > 1e-12 ? (bb * s + ee) / cc : 0;
      if (t < 0) {
        t = 0;
        s = aa > 1e-12 ? Math.max(0, Math.min(1, -dd / aa)) : 0;
      } else if (t > 1) {
        t = 1;
        s = aa > 1e-12 ? Math.max(0, Math.min(1, (bb - dd) / aa)) : 0;
      }
    }
    const px = ax + s * ux;
    const py = ay + s * uy;
    const qx = cx + t * vx;
    const qy = cy + t * vy;
    return { dist: Math.hypot(px - qx, py - qy), px, py, qx, qy };
  }

  /**
   * Грань шкафа, которая сходится со стеной ближе чем на ширину человека.
   * Встык соосные фасады (зазор < 4 см) — стык ряда, не щель.
   * Такую грань не продлеваем за торец: продолжение — несуществующая стена.
   */
  function furnFaceMeetsGap(glide) {
    const poly = glide?.poly;
    if (!poly || poly.kind !== "furn-wall" || !glide.tx) return false;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.55) continue;
      const tx = (b[0] - a[0]) / len;
      const ty = (b[1] - a[1]) / len;
      if (Math.abs(tx * glide.tx + ty * glide.ty) < 0.85) continue;
      for (const wall of colliders) {
        if (skip(wall) || !isWallPoly(wall)) continue;
        for (let k = 0; k < wall.length; k++) {
          const c = wall[k];
          const d = wall[(k + 1) % wall.length];
          const wlen = Math.hypot(d[0] - c[0], d[1] - c[1]);
          if (wlen < 0.35) continue;
          const hit = closestSegSeg(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]);
          if (hit.dist >= PERSON_WIDTH) continue;
          // Встык соосные шкафы раньше отсекали hit.dist<4см как «стык ряда».
          // Для стены вплотную к фасаду как раз нужен детект: иначе клинит стык.
          return true;
        }
      }
    }
    return false;
  }

  /** Точка уже за торцом фасада, который упирается в узкую щель. */
  function pastFurnGapEnd(glide, qx, qy) {
    if (!furnFaceMeetsGap(glide)) return false;
    const poly = glide.poly;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.55) continue;
      const tx = (b[0] - a[0]) / len;
      const ty = (b[1] - a[1]) / len;
      if (Math.abs(tx * glide.tx + ty * glide.ty) < 0.85) continue;
      const s = (qx - a[0]) * tx + (qy - a[1]) * ty;
      return s < -0.02 || s > len + 0.02;
    }
    return false;
  }

  function syncColliders() {
    if (!airborne) {
      colliders = obstacles;
    } else {
      const extra = [];
      for (const poly of obstacles) {
        if (poly.kind === "fence") continue;
        if (usingHouseWalls && poly.kind === "wall") continue;
        extra.push(poly);
      }
      colliders = (usingHouseWalls ? jumpWallPolys : []).concat(extra);
    }
    // маски пересобираем только при смене obstacles (start/setObstacles), не каждый кадр
  }

  /** Центроид полигона (для выбора наружной нормали). */
  function polyCentroid(poly) {
    let cx = 0;
    let cy = 0;
    const n = poly.length || 1;
    for (let i = 0; i < poly.length; i++) {
      cx += poly[i][0];
      cy += poly[i][1];
    }
    return [cx / n, cy / n];
  }

  /**
   * Грань, в которую упрётся ход без скольжения (луч wish).
   * У угла closestEdge врёт — берём первую пересечённую offset-плоскость GAP_SLIDE.
   */
  function faceHitAlongWish(px, py, wx, wy, maxDist = 1.2) {
    const wlen = Math.hypot(wx, wy);
    if (wlen < 1e-8) return null;
    const vx = wx / wlen;
    const vy = wy / wlen;
    let best = null;
    let bestT = Infinity;
    let bestInto = 0;
    for (const poly of colliders) {
      if (skip(poly)) continue;
      if (!isWallPoly(poly) && poly.kind !== "furn-wall") continue;
      if (pointInPoly(px, py, poly)) continue;
      const [cx, cy] = polyCentroid(poly);
      const gap = poly.kind === "furn-wall" ? GAP_FURN_SLIDE : GAP_MIN;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        const edx = b[0] - a[0];
        const edy = b[1] - a[1];
        const edgeLen = Math.hypot(edx, edy);
        // торец стены (~толщина) не рельс; фасад шкафа короче — ок.
        // 0.70: короткие простенки/косяки 0.7–0.85 м иначе freeWalk стопорится.
        // Длинный параллелограмм шкафа: торец не рельс (как стена).
        const minE = poly.kind === "furn-wall"
          ? ((poly.maxEdge || 0) >= 0.9
            ? Math.max(0.7, poly.maxEdge * 0.55)
            : 0.55)
          : 0.70;
        if (edgeLen < minE) continue;
        const tx = edx / edgeLen;
        const ty = edy / edgeLen;
        // нормаль в комнату (от тела полигона)
        let nx = -ty;
        let ny = tx;
        if ((cx - a[0]) * nx + (cy - a[1]) * ny > 0) {
          nx = -nx;
          ny = -ny;
        }
        const into = vx * nx + vy * ny;
        const pd = (px - a[0]) * nx + (py - a[1]) * ny;
        const s0 = (px - a[0]) * tx + (py - a[1]) * ty;
        // Угол шкафа: wish уже вдоль бока в проём, игрок в зазоре.
        // Обычный «луч не в грань» тут оставлял упор в вершину.
        const alongGap = poly.kind === "furn-wall"
          && pd > 0.01 && pd < GAP_FURN_SLIDE + 0.06
          && Math.abs(vx * tx + vy * ty) > 0.45
          && s0 > 0.08 && s0 < edgeLen - 0.08;
        if (into > -0.02 && !alongGap) continue;
        const acceptFace = (tHit, sHit) => {
          // за торцом сегмента не рельс (иначе перпендикуляр у внешнего угла перехватывает ход)
          if (sHit < -0.02 || sHit > edgeLen + 0.02) return;
          // при равном t (угол: обе грани «уже упор») — у кого сильнее удар wish
          if (tHit > bestT + 1e-4) return;
          if (tHit >= bestT - 1e-4 && into >= bestInto - 1e-4) return;
          bestT = tHit;
          bestInto = into;
          const along = Math.max(0, Math.min(edgeLen, sHit));
          const qx = a[0] + along * tx;
          const qy = a[1] + along * ty;
          best = {
            poly,
            edge: {
              d: Math.abs(pd - gap),
              qx, qy, tx: edx, ty: edy,
              atVertex: along < CORNER_ZONE || edgeLen - along < CORNER_ZONE,
              nearVertex: along < CORNER_ZONE || edgeLen - along < CORNER_ZONE
                || sHit < 0 || sHit > edgeLen,
              along,
              sRaw: sHit,
              edgeLen,
            },
            nx, ny, tx, ty, d: pd,
          };
        };
        // уже в полосе упора этой грани (после freeStep fail) — t=0
        // s0 строго на сегменте: -0.12 цепляло торец перпендикуляра у внешнего угла
        if (pd > 0.01 && pd <= gap + 0.08 && s0 >= -0.02 && s0 <= edgeLen + 0.02) {
          acceptFace(0, s0);
          continue;
        }
        // пересечение с offset-плоскостью A+N*gap + T*s
        const ox = a[0] + nx * gap;
        const oy = a[1] + ny * gap;
        const rx = ox - px;
        const ry = oy - py;
        const det = -vx * ty + vy * tx;
        if (Math.abs(det) < 1e-10) continue;
        const tHit = (rx * (-ty) + ry * tx) / det;
        const sHit = (vx * ry - vy * rx) / det;
        if (tHit < -0.02 || tHit > maxDist) continue;
        acceptFace(tHit, sHit);
      }
    }
    return best;
  }

  /** Ближайшая длинная стена/шкаф — «рельс» скольжения. */
  function glideInfo(px, py, sx = 0, sy = 0) {
    const wish = Math.hypot(sx, sy);
    const wx = wish > 1e-8 ? sx / wish : 0;
    const wy = wish > 1e-8 ? sy / wish : 0;
    // главное: грань по линии хода без скольжения (угол → правильная сторона)
    if (wish > 1e-8) {
      const hit = faceHitAlongWish(px, py, wx, wy, RAIL_ENGAGE + 0.85);
      if (hit) return hit;
    }
    let best = null;
    let bestScore = -Infinity;
    for (const poly of colliders) {
      if (skip(poly)) continue;
      if (!isWallPoly(poly) && poly.kind !== "furn-wall") continue;
      if (pointInPoly(px, py, poly)) continue;
      const edge = closestEdge(px, py, poly);
      if (edge.d > GAP + 0.55) continue;
      const len = Math.hypot(edge.tx, edge.ty) || 1;
      const tx = edge.tx / len;
      const ty = edge.ty / len;
      let nx = -ty;
      let ny = tx;
      if ((px - edge.qx) * nx + (py - edge.qy) * ny < 0) {
        nx = -nx;
        ny = -ny;
      }
      const align = wish > 1e-8 ? Math.abs(tx * wx + ty * wy) : 0.5;
      const into = wish > 1e-8 ? wx * nx + wy * ny : 0;
      const elen = Math.min(edge.edgeLen, 5);
      const score = elen * 2.4
        + align * 1.4
        - edge.d * 1.6
        + (edge.d < GAP + 0.12 ? 1.8 : 0)
        + (into < -0.05 ? 2.2 : 0)
        + (poly.kind === "furn-wall" ? 0.1 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = { poly, edge, nx, ny, tx, ty, d: edge.d };
      }
    }
    return best;
  }

  /** Дистанция до плоскости рельса (не closestEdge — уступ на той же стене иначе клинит). */
  function planeDist(px, py, glide) {
    return (px - glide.edge.qx) * glide.nx + (py - glide.edge.qy) * glide.ny;
  }

  /** Насколько poly выступает в комнату от плоскости glide (м). */
  function polyProtrusion(poly, glide) {
    let maxD = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const depth = (poly[i][0] - glide.edge.qx) * glide.nx
        + (poly[i][1] - glide.edge.qy) * glide.ny;
      if (depth > maxD) maxD = depth;
    }
    return maxD;
  }

  /** Крупная стена комнаты (не наличник): торец толщины нельзя пропускать как «щель». */
  function isStructuralWall(poly) {
    return isWallPoly(poly) && poly.maxEdge != null && poly.maxEdge >= 1.5;
  }

  /**
   * Грань A сходится с гранью B ближе чем maxDist.
   * prefer* — только рёбра A вдоль рельса; requireParallel — только соосные
   * пары (соосная щель). Без parallel — ещё T-стык стена↔фасад.
   */
  function facesMeetClose(polyA, polyB, maxDist, preferTx, preferTy, requireParallel) {
    if (!polyA?.length || !polyB?.length) return false;
    const prefer = Math.hypot(preferTx || 0, preferTy || 0) > 1e-8;
    for (let i = 0; i < polyA.length; i++) {
      const a = polyA[i];
      const b = polyA[(i + 1) % polyA.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.55) continue;
      const tx = (b[0] - a[0]) / len;
      const ty = (b[1] - a[1]) / len;
      if (prefer && Math.abs(tx * preferTx + ty * preferTy) < 0.85) continue;
      for (let k = 0; k < polyB.length; k++) {
        const c = polyB[k];
        const d = polyB[(k + 1) % polyB.length];
        const wlen = Math.hypot(d[0] - c[0], d[1] - c[1]);
        if (wlen < 0.35) continue;
        if (requireParallel) {
          const ux = (d[0] - c[0]) / wlen;
          const uy = (d[1] - c[1]) / wlen;
          if (Math.abs(tx * ux + ty * uy) < 0.85) continue;
        }
        const hit = closestSegSeg(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]);
        if (hit.dist < maxDist) return true;
      }
    }
    return false;
  }

  /**
   * Стена у корпуса (скользим вдоль шкафа) — bump: и соосная щель, и T-стык.
   * Иначе после handoff стена снова клинит фасад.
   */
  function wallInFurnGap(poly, glide) {
    if (!isWallPoly(poly) || glide?.poly?.kind !== "furn-wall" || !glide.tx) return false;
    return facesMeetClose(glide.poly, poly, PERSON_WIDTH, glide.tx, glide.ty, false);
  }

  /**
   * Шкаф у грани стены (скользим вдоль стены) — bump только при соосной щели.
   * T-стык (стена в фасад) не bump: нужен handoff, иначе soft→pushOut качели.
   */
  function furnInWallGap(poly, glide) {
    if (poly?.kind !== "furn-wall" || !isWallPoly(glide?.poly) || !glide.tx) return false;
    return facesMeetClose(glide.poly, poly, PERSON_WIDTH, glide.tx, glide.ty, true);
  }

  /**
   * Соседняя стена/шкаф — продолжение рельса: выступ грани <10 см и щель <10 см.
   * Стена↔стена, шкаф↔шкаф, стена↔шкаф — одинаково; шов не обрывает скольжение.
   * Не дверной проём: вдоль рельса сосед должен быть внахлёст или с зазором ≤10 см.
   */
  function railSeamContinue(glide, poly) {
    if (!glide || !poly || poly === glide.poly) return false;
    if (!isWallPoly(poly) && poly.kind !== "furn-wall") return false;
    // стена↔стена / шкаф↔шкаф / стена↔шкаф: выступ+щель <10 см.
    // У дверей щель ≥ OPENING_MIN (~0.7 м) — не шов. Ложный «шов» на
    // дальнем конце длинной грани отсекает hasCoplanarContinuation по точке.
    const pr = polyProtrusion(poly, glide);
    if (!(pr < RAIL_SEAM + 0.02)) return false;
    const el = glide.edge.edgeLen || 0;
    const ox = glide.edge.qx;
    const oy = glide.edge.qy;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const edgeLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (edgeLen < 0.45) continue;
      const tx = (b[0] - a[0]) / edgeLen;
      const ty = (b[1] - a[1]) / edgeLen;
      if (Math.abs(tx * glide.tx + ty * glide.ty) < 0.85) continue;
      let nx = -ty;
      let ny = tx;
      const [cx, cy] = polyCentroid(poly);
      if ((cx - a[0]) * nx + (cy - a[1]) * ny > 0) {
        nx = -nx;
        ny = -ny;
      }
      if (nx * glide.nx + ny * glide.ny < 0.85) continue;
      const pd = (a[0] - ox) * glide.nx + (a[1] - oy) * glide.ny;
      if (Math.abs(pd) > RAIL_SEAM + 0.02) continue;
      // внахлёст или щель ≤10 см вдоль рельса (не дверной проём)
      const s0 = (a[0] - ox) * glide.tx + (a[1] - oy) * glide.ty;
      const s1 = (b[0] - ox) * glide.tx + (b[1] - oy) * glide.ty;
      const sMin = Math.min(s0, s1);
      const sMax = Math.max(s0, s1);
      const gapAlong = sMin > el ? sMin - el : (sMax < 0 ? -sMax : 0);
      if (gapAlong > RAIL_SEAM + 0.02) continue;
      const hit = closestSegSeg(
        ox, oy,
        ox + glide.tx * Math.max(el, 0.01),
        oy + glide.ty * Math.max(el, 0.01),
        a[0], a[1], b[0], b[1],
      );
      if (hit.dist < RAIL_SEAM + 0.02) return true;
    }
    return false;
  }

  /**
   * Мелкий уступ / узкая щель относительно рельса: soft его не чувствует.
   * Вдоль шкафов торец стены в зоне BUMP_SLIP — bump (не сбрасывать рельс).
   */
  function isSlideBump(poly, glide) {
    if (!glide || !poly || poly === glide.poly) return false;
    // шов рельса (выступ+щель <10 см) — не граница, в т.ч. стена↔шкаф
    if (railSeamContinue(glide, poly)) return true;
    const pr = polyProtrusion(poly, glide);
    const alongFurn = glide.poly?.kind === "furn-wall";
    // Щель стена↔шкаф в обе стороны: игнорируем «вторую» сторону стыка.
    if (alongFurn && isWallPoly(poly) && wallInFurnGap(poly, glide)) return true;
    if (isWallPoly(glide.poly) && poly.kind === "furn-wall" && furnInWallGap(poly, glide)) return true;
    if (isWallPoly(poly)) {
      // (стена у шкафа уже обработана выше)
      const edge = closestEdge(
        glide.edge.qx + glide.nx * GAP_SLIDE,
        glide.edge.qy + glide.ny * GAP_SLIDE,
        poly,
      );
      // Торец стены у шкафа: даже при большом выступе в плоскость рельса —
      // не упор (иначе стык стена→шкаф качает туда-сюда и клинит).
      if (alongFurn && isThinEndEdge(edge.edgeLen, poly)) return true;
      // только короткое ребро-торец — уступ; всю стену с minEdge≤15см не глушим
      if (isThinEndEdge(edge.edgeLen, poly) && pr < BUMP_SLIP + 0.2) return true;
      if (alongFurn && edge.edgeLen > 0 && edge.edgeLen < 1.25 && pr < BUMP_SLIP + 0.25) {
        return true;
      }
      if (alongFurn && pr < BUMP_SLIP + 0.25) return true;
      if (isStructuralWall(poly)) return pr < BUMP_IGNORE;
      return pr < BUMP_SLIP;
    }
    if (pr < BUMP_IGNORE) return true;
    if (poly.maxEdge != null && poly.maxEdge < 1.15 && pr < BUMP_SLIP) return true;
    if (poly.kind !== "furn-wall" && poly.kind !== "car") {
      return pr < BUMP_SLIP;
    }
    if (pr < BUMP_SLIP) return true;
    const edge = closestEdge(
      glide.edge.qx + glide.nx * GAP_SLIDE,
      glide.edge.qy + glide.ny * GAP_SLIDE,
      poly,
    );
    if (edge.edgeLen > 0 && edge.edgeLen < 1.0 && pr < BUMP_SLIP + 0.15) return true;
    if (poly.maxEdge != null && poly.maxEdge < 1.2 && edge.d < GAP + 0.5 && pr < BUMP_SLIP + 0.2) {
      return true;
    }
    return false;
  }

  /** Чужой шкаф в одном ряду / угол / щель — не цеплять при скольжении. */
  function furnSlideIgnore(px, py, poly, glide) {
    if (!glide || poly.kind !== "furn-wall") return false;
    if (poly === glide.poly) return true;
    // внутрь чужого корпуса — не ignore (кроме мелкого bump)
    if (pointInPoly(px, py, poly)) {
      return polyProtrusion(poly, glide) < BUMP_IGNORE + 0.04;
    }
    // скользим вдоль шкафов: любой соседний в зоне BUMP_SLIP — шов/угол
    if (glide.poly?.kind === "furn-wall") {
      const pr = polyProtrusion(poly, glide);
      if (pr < BUMP_SLIP + 0.15) return true;
    }
    const pr = polyProtrusion(poly, glide);
    if (pr < BUMP_SLIP) return true;
    const edge = closestEdge(px, py, poly);
    if (edge.nearVertex || edge.atVertex) return true;
    if (edge.edgeLen > 0 && edge.edgeLen < 1.25) return true;
    if (edge.along < 0.55 || (edge.edgeLen > 0 && edge.edgeLen - edge.along < 0.55)) return true;
    const elen = Math.hypot(edge.tx, edge.ty) || 1;
    const etx = edge.tx / elen;
    const ety = edge.ty / elen;
    if (Math.abs(etx * glide.tx + ety * glide.ty) > 0.8) return true;
    if (edge.d < BUMP_IGNORE && pr < BUMP_SLIP + 0.1) return true;
    return false;
  }

  /**
   * Soft у рельса: шкаф держит GAP_MIN (10 см), без доп. клина на углах/«ручках».
   * true = для soft достаточно проверки; false = обычный clearance.
   */
  function furnSoftSlip(px, py, poly, glide) {
    if (!glide || poly.kind !== "furn-wall") return false;
    if (poly === glide.poly) return true;
    if (pointInPoly(px, py, poly)) return false;
    // снаружи ≥ GAP_MIN — не цеплять угол/PAD как hard GAP
    return closestEdge(px, py, poly).d >= GAP_MIN;
  }

  /** Угол/торец шкафа — для preferRail / jamb (когда hard ещё клинит). */
  function furnCornerSlip(px, py, poly, glide) {
    if (!glide || poly.kind !== "furn-wall") return false;
    if (pointInPoly(px, py, poly)) return false;
    const edge = closestEdge(px, py, poly);
    if (edge.d > GAP_FURN_SLIDE + 0.2) return false;
    if (edge.nearVertex || edge.atVertex) return true;
    if (edge.along < 0.55 || (edge.edgeLen > 0 && edge.edgeLen - edge.along < 0.55)) return true;
    const elen = Math.hypot(edge.tx, edge.ty) || 1;
    const etx = edge.tx / elen;
    const ety = edge.ty / elen;
    const railAlign = Math.abs(etx * glide.tx + ety * glide.ty);
    if (edge.edgeLen > 0 && edge.edgeLen < 1.35 && railAlign < 0.7) return true;
    // фасад вдоль рельса в зоне контакта («ручки»)
    if (railAlign > 0.65 && edge.d < GAP_FURN_SLIDE + 0.1) return true;
    return false;
  }

  /** Плоскость рельса за торцом сегмента — дочистить угол шкафа в нише. */
  function extendGlidePastEnd(locked, px, py) {
    if (!locked) return null;
    const pd = planeDist(px, py, locked);
    if (pd < GAP_MIN * 0.5 || pd > RAIL_ENGAGE + 0.2) return null;
    const ox = locked.edge.qx;
    const oy = locked.edge.qy;
    const t = (px - ox) * locked.tx + (py - oy) * locked.ty;
    const projX = ox + locked.tx * t;
    const projY = oy + locked.ty * t;
    const edgeNow = locked.poly ? closestEdge(px, py, locked.poly) : null;
    // ещё у стены или чуть за торцом (dist до полигона растёт)
    if (edgeNow && edgeNow.d < 0.75) {
      return {
        ...locked,
        d: pd,
        edge: {
          ...locked.edge,
          qx: projX,
          qy: projY,
          d: pd,
          atVertex: !!(edgeNow.atVertex || edgeNow.nearVertex),
          nearVertex: !!(edgeNow.atVertex || edgeNow.nearVertex),
        },
      };
    }
    return null;
  }

  /** Держать длинную грань рельса; closestEdge у бугорка иначе перехватывает торец. */
  function refreshGlideOnPoly(poly, px, py, preferTx = 0, preferTy = 0) {
    if (!poly || pointInPoly(px, py, poly)) return null;
    const prefer = Math.hypot(preferTx, preferTy) > 1e-8;
    let best = null;
    let bestScore = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const edx = b[0] - a[0];
      const edy = b[1] - a[1];
      const edgeLen = Math.hypot(edx, edy) || 0;
      if (edgeLen < 1e-8) continue;
      const elen2 = edx * edx + edy * edy;
      const raw = ((px - a[0]) * edx + (py - a[1]) * edy) / elen2;
      const t = Math.max(0, Math.min(1, raw));
      const qx = a[0] + t * edx;
      const qy = a[1] + t * edy;
      const d = Math.hypot(px - qx, py - qy);
      if (d > GAP + 0.65) continue;
      const tx = edx / edgeLen;
      const ty = edy / edgeLen;
      let nx = -ty;
      let ny = tx;
      if ((px - qx) * nx + (py - qy) * ny < 0) {
        nx = -nx;
        ny = -ny;
      }
      const align = prefer ? Math.abs(tx * preferTx + ty * preferTy) : 0.5;
      // длина + совпадение с прежним направлением важнее близости к торцу
      const score = Math.min(edgeLen, 5) * 2.6
        + align * 3.2
        - d * 0.9
        + (edgeLen > 1.0 ? 1.5 : 0);
      if (score > bestScore) {
        bestScore = score;
        const along = t * edgeLen;
        best = {
          poly,
          edge: {
            d,
            qx,
            qy,
            tx: edx,
            ty: edy,
            atVertex: raw <= 0 || raw >= 1,
            nearVertex: raw <= 0 || raw >= 1
              || along < CORNER_ZONE
              || edgeLen - along < CORNER_ZONE,
            along,
            edgeLen,
          },
          nx,
          ny,
          tx,
          ty,
          d,
        };
      }
    }
    return best;
  }

  /** Блокирует ли шаг короткий торец/угол — тогда soft-обход важнее hard. */
  function blockedByJamb(nx, ny) {
    for (const poly of colliders) {
      if (skip(poly)) continue;
      const inside = pointInPoly(nx, ny, poly);
      const edge = closestEdge(nx, ny, poly);
      const gap = clearance(poly, edge);
      if (!inside && edge.d >= gap) continue;
      if (edge.nearVertex || edge.atVertex) return true;
      if (edge.edgeLen > 0 && edge.edgeLen < 1.05) return true;
    }
    return false;
  }

  function maxBumpOut(glide) {
    let maxD = 0;
    for (const poly of colliders) {
      if (skip(poly) || poly === glide.poly) continue;
      if (!isSlideBump(poly, glide)) continue;
      const pr = polyProtrusion(poly, glide);
      if (pr > maxD) maxD = pr;
    }
    return maxD;
  }

  /**
   * Раньше — отдельная soft-коллизия по полигонам (рельсы/GAP/шкафы).
   * Ход уже только по маске: soft ≡ hard, иначе отладка и хвосты расходятся
   * («в туре непроходимо, в модели движения проходимо»).
   */
  function blockedSoft(px, py, _glide = null) {
    return blocked(px, py);
  }

  function blocked(px, py) {
    const [lx, ly] = worldToWalk(px, py);
    return activeNavMask().blocked(lx, ly);
  }

  function segmentClearMask(px, py, qx, qy) {
    const [lx0, ly0] = worldToWalk(px, py);
    const [lx1, ly1] = worldToWalk(qx, qy);
    return activeNavMask().segmentClear(lx0, ly0, lx1, ly1);
  }

  function insideAnyWall(px, py) {
    for (const poly of colliders) {
      if (skip(poly) || !isWallPoly(poly)) continue;
      if (pointInPoly(px, py, poly)) return true;
    }
    return false;
  }

  /** Последняя свободная точка — якорь, чтобы не выкинуть сквозь тонкую стену на улицу. */
  let lastFreeX = 0;
  let lastFreeY = 0;
  let hasLastFree = false;
  /** Знак хода вдоль рельса — когда смотришь почти в стену, tangential wish≈0. */
  let lastAlongSign = 1;
  /** Сторона wish вдоль шкафа и сколько уже прошли в эту сторону (не отскакивать от дальней стены). */
  let railPreferSign = 0;
  let railPreferTravel = 0;
  /** Угол шкаф+стена: держим свободную сторону, пока не отпустим грань. 0 — не держим. */
  let railEscape = 0;
  /** Полигон, с которого только что ушли handoff L→L — не прыгать обратно. */
  let cornerHandoffFrom = null;
  let cornerHandoffTravel = 0;
  /** Последний рельс (для freeWalk после сброса на внешнем угле — не врезаться wish в стену). */
  let lastRailTx = 1;
  let lastRailTy = 0;
  let lastRailNx = 0;
  let lastRailNy = -1;
  /** true только после реального rememberRail — иначе wrap/peel по дефолту клинит. */
  let hasLastRail = false;
  /** Последний вектор выхода с рельса — ловить ping-pong 0.32 у стыка в коридор. */
  let lastRailExitDx = 0;
  let lastRailExitDy = 0;
  let lastRailAlong = 0;
  let lastRailEdgeLen = 0;
  /** Остаток принудительного шага «от стены» в коридор после торца. */
  let cornerPeelLeft = 0;
  /** Остаток peel из внутреннего L (биссектриса) — без проверки «коридор». */
  let lCornerPeelLeft = 0;
  /** Пока true — wish в старую грань не уводит мимо угла наружу. */
  let forceCorridorPeel = false;
  /** Не больше одного peel за кадр (slide режет кадр на SLIDE_CHUNK). */
  let corridorPeelThisFrame = false;
  /**
   * Режим скольжения (между кадрами): пока не встретим крупное препятствие
   * или не отойдём от стены — мелкие уступы/углы/щели направление не сбрасывают.
   * Скорость = проекция wish на (tx,ty).
   */
  let activeSlide = null;


  function rememberRail(glide) {
    if (!glide) return;
    lastRailTx = glide.tx;
    lastRailTy = glide.ty;
    lastRailNx = glide.nx;
    lastRailNy = glide.ny;
    hasLastRail = true;
    if (glide.sign) lastAlongSign = glide.sign;
    if (glide.edge) {
      lastRailAlong = glide.edge.along ?? 0;
      lastRailEdgeLen = glide.edge.edgeLen ?? 0;
    }
  }

  /** До ближайшего торца грани (не зависит от знака — headOn его крутит). */
  function lastRailRemain() {
    if (!(lastRailEdgeLen > 1e-8)) return 0;
    return Math.min(
      Math.max(0, lastRailAlong),
      Math.max(0, lastRailEdgeLen - lastRailAlong),
    );
  }

  /** Wish без компоненты «в стену» — только для обхода внешнего угла. */
  function peelWishFromWall(dx, dy) {
    const into = dx * lastRailNx + dy * lastRailNy;
    if (into >= -1e-8) return [dx, dy];
    return [dx - lastRailNx * into, dy - lastRailNy * into];
  }

  /**
   * Внешний угол после рельса: шаг «вдоль + wish», а не микроползти
   * pickSlide по мёртвой грани (иначе SE-угол ~0.10/кадр).
   */
  function tryCornerWrapStep(px, py, wx, wy, stepLen) {
    if (!hasLastRail) return null;
    const nlen = Math.hypot(lastRailNx, lastRailNy);
    if (nlen < 0.5 || !(stepLen > 1e-8)) return null;
    // середина длинной грани: оба направления вдоль свободны — не wrap
    // (иначе лобовой упор уйдёт в обход вместо beginSlideMode)
    const aheadPos = freeStepOk(
      px, py, px + lastRailTx * 0.28, py + lastRailTy * 0.28,
    );
    const aheadNeg = freeStepOk(
      px, py, px - lastRailTx * 0.28, py - lastRailTy * 0.28,
    );
    if (aheadPos && aheadNeg) return null;
    const ax = lastRailTx * lastAlongSign;
    const ay = lastRailTy * lastAlongSign;
    // вдоль рельса за угол — только если wish в soft/упор (проход за шкафом)
    const wishHit = !freeStepOk(
      px, py, px + wx * Math.max(stepLen, 0.2), py + wy * Math.max(stepLen, 0.2),
    );
    const cands = [
      ...(wishHit ? [
        [ax, ay],
        [ax * 1.1, ay * 1.1],
        [ax * 0.85 + wx * 0.2, ay * 0.85 + wy * 0.2],
      ] : []),
      [ax * 0.65 + wx, ay * 0.65 + wy],
      [ax * 0.4 + wx, ay * 0.4 + wy],
      [ax + wx, ay + wy],
      [wx * 0.85 + ax * 0.45, wy * 0.85 + ay * 0.45],
      [-ax * 0.65 + wx, -ay * 0.65 + wy],
      [-ax * 0.4 + wx, -ay * 0.4 + wy],
      [ax * 0.5 + lastRailNx, ay * 0.5 + lastRailNy],
      [lastRailNx, lastRailNy],
      [wx, wy],
    ];
    for (const [cx, cy] of cands) {
      const cl = Math.hypot(cx, cy);
      if (cl < 1e-6) continue;
      const ux = cx / cl;
      const uy = cy / cl;
      for (const k of [1, 0.78, 0.55]) {
        const qx = px + ux * stepLen * k;
        const qy = py + uy * stepLen * k;
        if (freeStepOk(px, py, qx, qy)) return [qx, qy];
      }
    }
    return null;
  }

  /** Стык стена→шкаф: длинный соосный фасад шкафа рядом (кейс C). */
  function slidingFurnContinuation(px, py) {
    for (const c of faceCandidates(px, py, {
      pdMin: 0.01, pdMax: GAP_SLIDE + 0.14,
    })) {
      if (c.poly?.kind !== "furn-wall") continue;
      if (c.edge.edgeLen < 1.0) continue;
      if (c.nx * lastRailNx + c.ny * lastRailNy < 0.85) continue;
      if (c.s < -0.05 || c.s > c.edge.edgeLen + 0.05) continue;
      const endDist = Math.min(c.s, Math.max(0, c.edge.edgeLen - c.s));
      if (endDist < 0.25) continue;
      return true;
    }
    return false;
  }

  /** Впереди вдоль lastRail ещё есть длинная соосная грань (не торец в коридор). */
  function coplanarFaceAhead(px, py, ax, ay) {
    const qx = px + ax * 0.22;
    const qy = py + ay * 0.22;
    for (const c of faceCandidates(qx, qy, {
      pdMin: 0.01, pdMax: GAP_SLIDE + 0.1,
    })) {
      if (!isWallPoly(c.poly) && c.poly?.kind !== "furn-wall") continue;
      if (c.edge.edgeLen < 0.7) continue;
      if (c.nx * lastRailNx + c.ny * lastRailNy < 0.85) continue;
      if (Math.abs(c.tx * lastRailTx + c.ty * lastRailTy) < 0.85) continue;
      if (c.s < -0.05 || c.s > c.edge.edgeLen + 0.05) continue;
      // свой же торец не «продолжение» — иначе угол в коридор никогда не peel
      const endDist = Math.min(c.s, Math.max(0, c.edge.edgeLen - c.s));
      if (endDist < CORNER_ZONE + 0.12) continue;
      return true;
    }
    return false;
  }

  /**
   * Остаток wish после сброса рельса. Min 0.32 только на внешнем углу
   * (иначе у стыка в коридор — ping-pong east↔west ровно на 0.32).
   */
  function railExitWish(px, py, remX, remY, wx, wy) {
    // L-handoff: выход с рельса вдоль от угла, не wish в карман
    if (cornerHandoffFrom && railEscape && hasLastRail && cornerHandoffTravel < 1.35) {
      const left = Math.max(0.32, Math.hypot(remX, remY));
      return [lastRailTx * railEscape * left, lastRailTy * railEscape * left];
    }
    const wlen = Math.hypot(wx, wy);
    const ux = wlen > 1e-8 ? wx / wlen : remX;
    const uy = wlen > 1e-8 ? wy / wlen : remY;
    let left = Math.hypot(remX, remY);
    if (hasLastRail) {
      const aheadTravel = freeStepOk(
        px, py,
        px + lastRailTx * lastAlongSign * 0.28,
        py + lastRailTy * lastAlongSign * 0.28,
      );
      // внешний угол / тупик по ходу — min шаг обхода; стык в коридор — нет
      if (!aheadTravel || lastRailRemain() < CORNER_ZONE) {
        left = Math.max(0.32, left);
      }
    }
    let [dx, dy] = wishAfterRailExit(px, py, ux * left, uy * left, ux, uy);
    const el = Math.hypot(lastRailExitDx, lastRailExitDy);
    // разворот относительно прошлого выхода — уйти от стены в коридор, не назад
    if (el > 0.08 && dx * lastRailExitDx + dy * lastRailExitDy < -0.12 * el * (Math.hypot(dx, dy) || 1)) {
      const alts = [
        [lastRailNx * left, lastRailNy * left],
        [lastRailNx * left * 0.7 + ux * left * 0.4, lastRailNy * left * 0.7 + uy * left * 0.4],
        [ux * left, uy * left],
      ];
      for (const [cx, cy] of alts) {
        const cl = Math.hypot(cx, cy);
        if (cl < 1e-6) continue;
        if (cx * lastRailExitDx + cy * lastRailExitDy < 0) continue;
        if (freeStepOk(px, py, px + cx, py + cy)
          || freeStepOk(px, py, px + cx * 0.7, py + cy * 0.7)) {
          dx = cx;
          dy = cy;
          break;
        }
      }
    }
    const fl = Math.hypot(dx, dy);
    if (fl > 1e-8) {
      for (const k of [1, 0.75, 0.5, 0.35]) {
        if (freeStepOk(px, py, px + dx * k, py + dy * k)) {
          dx *= k;
          dy *= k;
          break;
        }
      }
    }
    lastRailExitDx = dx;
    lastRailExitDy = dy;
    return [dx, dy];
  }

  /**
   * После сброса рельса: если впереди дверь/проём в стене — полный wish;
   * иначе (внешний угол) — вдоль плоскости, без «в стену».
   */
  function wishAfterRailExit(px, py, dx, dy, wx = 0, wy = 0) {
    const wlen = Math.hypot(wx, wy);
    const ux = wlen > 1e-8 ? wx / wlen : dx;
    const uy = wlen > 1e-8 ? wy / wlen : dy;
    const intoWall = -(ux * lastRailNx + uy * lastRailNy);
    const len = Math.hypot(dx, dy) || 0;
    if (!(len > 1e-8)) return [0, 0];
    const ax = lastRailTx * lastAlongSign;
    const ay = lastRailTy * lastAlongSign;
    // рельс кончился впереди (внешний угол / проём): не толкать вдоль
    // плоскости в тупик GAP×GAP — обход угла (вдоль+wish), затем от стены
    const aheadClear = freeStepOk(px, py, px + ax * 0.28, py + ay * 0.28);
    if (!aheadClear) {
      const candidates = [
        [ax * 0.65 * len + ux * len, ay * 0.65 * len + uy * len],
        [ax * 0.4 * len + ux * len, ay * 0.4 * len + uy * len],
        [dx, dy],
        [dx + lastRailNx * len * 0.55, dy + lastRailNy * len * 0.55],
        [ux * len + lastRailNx * len * 0.4, uy * len + lastRailNy * len * 0.4],
        [lastRailNx * len, lastRailNy * len],
        peelWishFromWall(dx, dy),
      ];
      for (const [cx, cy] of candidates) {
        const cl = Math.hypot(cx, cy);
        if (cl < 1e-6) continue;
        const sx = cx / cl;
        const sy = cy / cl;
        if (freeStepOk(px, py, px + sx * 0.28, py + sy * 0.28)
          || freeStepOk(px, py, px + sx * 0.45, py + sy * 0.45)) {
          return [sx * len, sy * len];
        }
      }
    }
    // wish в корпус/фасад — не отдавать сырой wish: freeStepOk вдоль грани
    // снова сажает на рельс и гонит обратно в T-стык.
    if (intoWall > 0.12) {
      if (aheadClear) {
        // торец → коридор: от стены, не вдоль в soft/пинг-понг
        const awayOk = freeStepOk(
          px, py, px + lastRailNx * 0.3, py + lastRailNy * 0.3,
        );
        const atEnd = lastRailRemain() < CORNER_ZONE + 0.2;
        const noFace = !coplanarFaceAhead(px, py, ax, ay);
        if (awayOk && (atEnd || noFace)) {
          const turn = [
            [lastRailNx * len, lastRailNy * len],
            [ax * 0.35 * len + lastRailNx * len, ay * 0.35 * len + lastRailNy * len],
            [ax * len, ay * len],
          ];
          for (const [cx, cy] of turn) {
            const cl = Math.hypot(cx, cy);
            if (cl < 1e-6) continue;
            const sx = cx / cl;
            const sy = cy / cl;
            if (freeStepOk(px, py, px + sx * 0.28, py + sy * 0.28)
              || freeStepOk(px, py, px + sx * 0.4, py + sy * 0.4)) {
              return [sx * len, sy * len];
            }
          }
        }
        return [ax * len, ay * len];
      }
      // тупик у внешнего угла при упоре в грань — сразу wrap, не «от стены»
      {
        const wrap = tryCornerWrapStep(px, py, ux, uy, Math.min(0.45, Math.max(0.28, len)));
        if (wrap) {
          const wx2 = wrap[0] - px;
          const wy2 = wrap[1] - py;
          const wl = Math.hypot(wx2, wy2) || 1;
          return [wx2 / wl * len, wy2 / wl * len];
        }
      }
      if (freeStepOk(px, py, px + lastRailNx * 0.3, py + lastRailNy * 0.3)) {
        return [lastRailNx * len, lastRailNy * len];
      }
      const [fdx, fdy] = peelWishFromWall(dx, dy);
      if (Math.hypot(fdx, fdy) > 1e-6) return [fdx, fdy];
      return [ax * len, ay * len];
    }
    const [fdx, fdy] = peelWishFromWall(dx, dy);
    if (Math.hypot(fdx, fdy) > 1e-6) return [fdx, fdy];
    return [ax * len, ay * len];
  }

  function rememberFree(px, py) {
    if (insideAnyWall(px, py)) return;
    // Только hard-free: soft-карман у наружной грани (d≈3 см) иначе становится якорем «за стеной».
    if (blocked(px, py)) return;
    lastFreeX = px;
    lastFreeY = py;
    hasLastFree = true;
  }

  /**
   * Отрезок пересекает толщу стены / корпус — soft-проекция иначе
   * ставит точку по другую сторону тонкой стены (не inside) → хозблок / улица.
   */
  function segmentCrossesSolid(ax, ay, bx, by, glide = null, soft = false) {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len < 1e-8) return false;
    const samples = Math.max(3, Math.min(12, Math.ceil(len / 0.04)));
    for (let i = 1; i < samples; i++) {
      const t = i / samples;
      const x = ax + dx * t;
      const y = ay + dy * t;
      for (const poly of colliders) {
        if (skip(poly)) continue;
        if (!pointInPoly(x, y, poly)) continue;
        if (soft && glide) {
          // свой объём — любой заход внутрь = туннель (торец гостиной)
          if (poly === glide.poly) return true;
          // стены не туннелим даже в bump-щели (T-стык шкаф↔стена)
          if (isWallPoly(poly)) return true;
          if (isSlideBump(poly, glide)) continue;
          // шкаф: углы AABB не режут soft-сегмент (финиш/blockedSoft решают)
          if (poly.kind === "furn-wall") continue;
        }
        if (isWallPoly(poly) || poly.kind === "furn-wall") return true;
      }
    }
    return false;
  }

  /**
   * Выход из полигона: нормали рёбер наружу + якорь lastFree.
   * Ближайшее ребро у тонкой стены часто наружная грань → выкидывало на улицу / в нишу.
   */
  function safeExitFromPoly(px, py, poly, gap) {
    let cx = 0;
    let cy = 0;
    for (const [x, y] of poly) {
      cx += x;
      cy += y;
    }
    const n = poly.length || 1;
    cx /= n;
    cy /= n;
    let best = null;
    let bestScore = -Infinity;
    const tryCand = (qx, qy) => {
      if (pointInPoly(qx, qy, poly) || insideAnyWall(qx, qy)) return;
      for (const other of colliders) {
        if (other === poly || skip(other)) continue;
        if (pointInPoly(qx, qy, other)) return;
      }
      // путь изнутри полигона всегда режет его толщу — segmentCrosses тут нельзя
      // шкаф: не выталкивать на заднюю грань / в щель за корпусом
      if (poly.kind === "furn-wall" && hasLastFree) {
        const lx = lastFreeX - cx;
        const ly = lastFreeY - cy;
        const ex = qx - cx;
        const ey = qy - cy;
        if (lx * ex + ly * ey < 0) return;
      }
      if (inTightPinch(qx, qy)) return;
      let score = 0;
      if (hasLastFree) {
        score -= Math.hypot(qx - lastFreeX, qy - lastFreeY);
      } else {
        score -= Math.hypot(qx - px, qy - py) * 0.25;
      }
      // чуть предпочесть сторону от центра полигона (коридор, не толща)
      score += Math.hypot(qx - cx, qy - cy) * 0.05;
      if (!blocked(qx, qy)) score += 4;
      if (score > bestScore) {
        bestScore = score;
        best = [qx, qy];
      }
    };
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const edx = b[0] - a[0];
      const edy = b[1] - a[1];
      const len = Math.hypot(edx, edy) || 1;
      let nx = -edy / len;
      let ny = edx / len;
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5;
      if ((mx - cx) * nx + (my - cy) * ny < 0) {
        nx = -nx;
        ny = -ny;
      }
      tryCand(mx + nx * (gap + 0.001), my + ny * (gap + 0.001));
      const elen2 = edx * edx + edy * edy;
      const raw = elen2 ? ((px - a[0]) * edx + (py - a[1]) * edy) / elen2 : 0;
      const t = Math.max(0, Math.min(1, raw));
      const qx = a[0] + t * edx;
      const qy = a[1] + t * edy;
      tryCand(qx + nx * (gap + 0.001), qy + ny * (gap + 0.001));
    }
    if (hasLastFree) tryCand(lastFreeX, lastFreeY);
    return best;
  }

  /** Вытолкнуть изнутри. Стена/шкаф — только safeExit (не сквозь тонкую грань). */
  function extractFromInside(px, py) {
    for (let pass = 0; pass < 16; pass++) {
      let moved = false;
      for (const poly of colliders) {
        if (skip(poly)) continue;
        if (!pointInPoly(px, py, poly)) continue;
        const gap = (poly.kind === "furn-wall" ? GAP_FURN_SLIDE : baseGap(poly)) + 0.04;
        const safe = safeExitFromPoly(px, py, poly, gap);
        if (safe) {
          px = safe[0];
          py = safe[1];
          moved = true;
          continue;
        }
        // стена/шкаф: без closestEdge (иначе выкид на заднюю грань / за шкаф)
        if (isWallPoly(poly) || poly.kind === "furn-wall") {
          if (hasLastFree) {
            px = lastFreeX;
            py = lastFreeY;
            moved = true;
          }
          continue;
        }
        const edge = closestEdge(px, py, poly);
        const dist = Math.max(edge.d, 1e-6);
        const nx = px + (edge.qx - px) / dist * (edge.d + gap);
        const ny = py + (edge.qy - py) / dist * (edge.d + gap);
        if (insideAnyWall(nx, ny) || inTightPinch(nx, ny)) continue;
        px = nx;
        py = ny;
        moved = true;
      }
      if (!moved) break;
    }
    return [px, py];
  }

  function pushOutLegacy(px, py) {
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
          const safe = safeExitFromPoly(px, py, poly, Math.max(gap, baseGap(poly)) + 0.02);
          if (safe) {
            px = safe[0];
            py = safe[1];
          } else if (isWallPoly(poly) || poly.kind === "furn-wall") {
            if (hasLastFree) { px = lastFreeX; py = lastFreeY; }
          } else {
            const dist = Math.max(edge.d, 1e-6);
            const push = edge.d + Math.max(gap, baseGap(poly)) + 0.02;
            px += (edge.qx - px) / dist * push;
            py += (edge.qy - py) / dist * push;
          }
        } else if (edge.d < 1e-6) {
          const len = Math.hypot(edge.tx, edge.ty) || 1;
          const qx = px - edge.ty / len * (gap + 0.001);
          const qy = py + edge.tx / len * (gap + 0.001);
          if (!insideAnyWall(qx, qy) && !segmentCrossesSolid(px, py, qx, qy) && !inTightPinch(qx, qy)) {
            px = qx;
            py = qy;
          }
        } else {
          const push = gap - edge.d + 0.001;
          const qx = px + (px - edge.qx) / edge.d * push;
          const qy = py + (py - edge.qy) / edge.d * push;
          if (!insideAnyWall(qx, qy) && !segmentCrossesSolid(px, py, qx, qy) && !inTightPinch(qx, qy)) {
            px = qx;
            py = qy;
          }
        }
      }
      if (!hit) break;
    }
    [px, py] = extractFromInside(px, py);
    if ((insideAnyWall(px, py) || inTightPinch(px, py)) && hasLastFree) {
      px = lastFreeX;
      py = lastFreeY;
    }
    return [px, py];
  }

  function pushOut(px, py) {
    const [lx, ly] = worldToWalk(px, py);
    const [qx, qy] = activeNavMask().pushOut(lx, ly);
    const [ex, ny] = toWorld(qx, qy);
    rememberFree(ex, ny);
    return [ex, ny];
  }

  /** Кандидаты скольжения: оси + проекции на грани + шаг вдоль плоскости рельса. */
  function slideCandidates(px, py, sx, sy, soft = false, lockedGlide = null, faceInto = false) {
    const out = [];
    let glide = null;
    if (soft) {
      glide = lockedGlide || glideInfo(px, py, sx, sy);
    }
    const hit = soft
      ? (qx, qy) => blockedSoft(qx, qy, glide)
      : blocked;
    const stepLen = Math.hypot(sx, sy) || 0;
    const maxSoftReach = stepLen * (faceInto ? 5 : 3.5);
    const add = (qx, qy) => {
      if (!soft || !glide) {
        if (insideAnyWall(qx, qy)) return;
        for (const poly of colliders) {
          if (skip(poly)) continue;
          if (pointInPoly(qx, qy, poly)) return;
        }
      } else {
        // soft: bump ок; шкаф — только не внутрь корпуса; своя стена — сторона комнаты
        for (const poly of colliders) {
          if (skip(poly)) continue;
          if (isSlideBump(poly, glide)) continue;
          if (furnSoftSlip(qx, qy, poly, glide)) continue;
          if (poly === glide.poly) {
            if (planeDist(qx, qy, glide) > 0) continue;
            return;
          }
          if (pointInPoly(qx, qy, poly)) return;
        }
      }
      if (hit(qx, qy)) return;
      if (segmentCrossesSolid(px, py, qx, qy, glide, soft)) return;
      if (soft && stepLen > 1e-8 && Math.hypot(qx - px, qy - py) > maxSoftReach) return;
      out.push([qx, qy]);
    };
    add(px + sx, py);
    add(px, py + sy);
    add(px + sx * 0.7, py + sy * 0.7);
    if (soft && glide) {
      const along = sx * glide.tx + sy * glide.ty;
      const sign = Math.abs(along) > 1e-8
        ? (along >= 0 ? 1 : -1)
        : lastAlongSign;
      const s = sign * (stepLen || 0.025);
      const pd = planeDist(px, py, glide);
      const keep = Math.max(GAP_MIN, pd > 0 ? Math.min(pd, GAP_MIN + 0.08) : GAP_MIN);
      const bumpOut = maxBumpOut(glide);
      for (const extra of [0, 0.06, 0.14, 0.24, Math.max(0, bumpOut + 0.04 - keep)]) {
        const kx = keep + extra;
        const bx = glide.edge.qx + glide.nx * kx;
        const by = glide.edge.qy + glide.ny * kx;
        for (const k of [0.35, 0.7, 1, 1.4, 2]) {
          add(bx + glide.tx * s * k, by + glide.ty * s * k);
        }
      }
    }
    for (const poly of colliders) {
      if (skip(poly)) continue;
      if (soft) {
        if (isSolidBody(poly) || poly.kind === "furn-wall" || isWallPoly(poly)) continue;
      }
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

  /** Принудительный шаг вдоль плоскости рельса (игнор уступов). */
  function emergencyAlong(px, py, glide, sign, stepLen) {
    if (!glide) return null;
    const s = (sign || lastAlongSign) * (stepLen || 0.02);
    const pd = planeDist(px, py, glide);
    const bumpOut = maxBumpOut(glide);
    for (const keep of [
      GAP_SLIDE,
      GAP_SLIDE + 0.05,
      Math.min(GAP_SLIDE + 0.15, bumpOut + 0.06),
      Math.min(GAP_SLIDE + 0.25, bumpOut + 0.15),
    ]) {
      const bx = glide.edge.qx + glide.nx * keep;
      const by = glide.edge.qy + glide.ny * keep;
      for (const k of [1, 0.5, 1.5, 0.25, 2, 2.5]) {
        const qx = bx + glide.tx * s * k;
        const qy = by + glide.ty * s * k;
        if (blockedSoft(qx, qy, glide)) continue;
        if (segmentCrossesSolid(px, py, qx, qy, glide, true)) continue;
        return [qx, qy];
      }
    }
    return null;
  }

  /** pushOut без прилипания к уступам/шкафам на рельсе — иначе soft-шаг откатывается. */
  function pushOutRail(px, py, glide) {
    if (!glide) return pushOut(px, py);
    for (let pass = 0; pass < 8; pass++) {
      let moved = false;
      for (const poly of colliders) {
        if (skip(poly)) continue;
        if (poly === glide.poly || isSlideBump(poly, glide)) continue;
        // шкаф при рельсе: не толкать GAP’ом от углов/ручек — только вытащить изнутри
        if (poly.kind === "furn-wall") {
          if (!pointInPoly(px, py, poly)) continue;
          const gap = GAP_FURN_SLIDE + 0.04;
          const safe = safeExitFromPoly(px, py, poly, gap);
          if (safe) {
            px = safe[0];
            py = safe[1];
            moved = true;
          } else if (hasLastFree) {
            px = lastFreeX;
            py = lastFreeY;
            moved = true;
          }
          continue;
        }
        if (!pointInPoly(px, py, poly)) {
          const edge = closestEdge(px, py, poly);
          const gap = clearance(poly, edge);
          if (edge.d >= gap) continue;
          const push = gap - edge.d + 0.001;
          if (edge.d < 1e-6) continue;
          px += (px - edge.qx) / edge.d * push;
          py += (py - edge.qy) / edge.d * push;
          moved = true;
          continue;
        }
        const gap = baseGap(poly) + 0.04;
        const safe = safeExitFromPoly(px, py, poly, gap);
        if (safe) {
          px = safe[0];
          py = safe[1];
          moved = true;
        } else if (hasLastFree) {
          px = lastFreeX;
          py = lastFreeY;
          moved = true;
        }
      }
      if (!moved) break;
    }
    // прижать к плоскости рельса, не к closestEdge
    const pd = planeDist(px, py, glide);
    if (pd < GAP_SLIDE) {
      const need = GAP_SLIDE - pd;
      px += glide.nx * need;
      py += glide.ny * need;
    }
    return [px, py];
  }

  function pickSlide(px, py, sx, sy, cands, glide = null, faceInto = false) {
    let best = null;
    let bestScore = -Infinity;
    const sn = Math.hypot(sx, sy) || 1;
    for (const [qx, qy] of cands) {
      const mx = qx - px;
      const my = qy - py;
      const wishDot = mx * sx + my * sy;
      // кандидат без составляющей по wish — боковой дрейф, не ход
      if (!faceInto && wishDot <= 1e-9) continue;
      let score = faceInto ? 0 : wishDot;
      if (glide) {
        const alongAmt = mx * glide.tx + my * glide.ty;
        const intoAmt = mx * glide.nx + my * glide.ny;
        // вдоль рельса важнее «в стену» — иначе при тупом угле hard цепляет бугорок
        score += Math.abs(alongAmt) * (faceInto ? 1.2 : 0.55);
        if (alongAmt * lastAlongSign > 0) score += Math.abs(alongAmt) * 0.25;
        if (intoAmt < -0.002) score -= Math.abs(intoAmt) * 2.5;
        if (faceInto) {
          // желаемый ход ≈ в стену: оцениваем проекцию на рельс, не wishDot
          const wishAlong = (sx * glide.tx + sy * glide.ty) / sn;
          score += alongAmt * (Math.abs(wishAlong) > 0.08 ? Math.sign(wishAlong) : lastAlongSign) * 0.4;
        }
      } else if (wishDot < -1e-8) {
        continue;
      }
      if (score > bestScore) {
        bestScore = score;
        best = [qx, qy];
      }
    }
    return best;
  }

  /**
   * Торец стены как временный рельс — только когда длинная грань не нашлась.
   * У свободного конца стены (не у длинной грани) лобовой упор иначе не
   * скользит никак: игрок застревает перед торцом между стеной и шкафом.
   * По торцу доводим до угла; дальше coast/refresh переводят на длинную
   * грань или в свободный ход. Рельс уже активного скольжения не перехватывает:
   * beginSlideMode зовётся только из freeWalk при реальном упоре.
   */
  /**
   * За торцом грани в той же плоскости продолжается другая грань
   * (стена коридора → торец шкафов впритык): стык, а не конец рельса.
   * hasRailSupport такие грани отсекает как «уступ» — здесь они и нужны.
   */
  function hasCoplanarContinuation(px, py, g) {
    // шов выступ+щель <10 см — только если сосед реально кроет ЭТУ точку
    // (иначе шов шкаф↔стена на западе «продолжает» восточный торец стены)
    for (const poly of colliders) {
      if (skip(poly) || poly === g.poly) continue;
      if (!railSeamContinue(g, poly)) continue;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        const edgeLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (edgeLen < 0.45) continue;
        const tx = (b[0] - a[0]) / edgeLen;
        const ty = (b[1] - a[1]) / edgeLen;
        if (Math.abs(tx * g.tx + ty * g.ty) < 0.85) continue;
        let nx = -ty;
        let ny = tx;
        const [cx, cy] = polyCentroid(poly);
        if ((cx - a[0]) * nx + (cy - a[1]) * ny > 0) {
          nx = -nx;
          ny = -ny;
        }
        if (nx * g.nx + ny * g.ny < 0.85) continue;
        const s = (px - a[0]) * tx + (py - a[1]) * ty;
        if (s < -0.15 || s > edgeLen + 0.15) continue;
        const pd = (px - a[0]) * nx + (py - a[1]) * ny;
        if (Math.abs(pd) > RAIL_SEAM + 0.04) continue;
        return true;
      }
    }
    // стена↔стена: узкий допуск (широкий 10 см ловил дубли WALLS у дверей)
    if (!isWallPoly(g.poly)) return false;
    for (const c of faceCandidates(px, py, { pdMin: 0.03, pdMax: 0.22 })) {
      if (c.poly === g.poly || c.edge.edgeLen < 0.55) continue;
      if (!isWallPoly(c.poly)) continue;
      if (Math.abs(c.tx * g.tx + c.ty * g.ty) < 0.85) continue;
      if (c.nx * g.nx + c.ny * g.ny < 0.85) continue;
      if (c.s < -0.05 || c.s > c.edge.edgeLen + 0.05) continue;
      const pdG = planeDist(px, py, g);
      if (Math.abs(c.d - pdG) > 0.04) continue;
      return true;
    }
    return false;
  }

  /**
   * Единый скан граней-кандидатов на рельс вокруг игрока: все грани стен и
   * шкафов с дистанцией pd в заданной полосе. Нормаль — наружу (от центроида),
   * s — проекция на грань без клампа, edge.along/q — с клампом на сегмент.
   * Правила захвата (endFaceGlide/tightAlongGlide/beginSlideMode) — тонкие
   * фильтры поверх этого скана, а не отдельные обходы полигонов.
   */
  function faceCandidates(px, py, { wallsOnly = false, pdMin = 0, pdMax = Infinity } = {}) {
    const out = [];
    for (const poly of colliders) {
      if (skip(poly)) continue;
      if (wallsOnly ? !isWallPoly(poly) : (!isWallPoly(poly) && poly.kind !== "furn-wall")) continue;
      if (pointInPoly(px, py, poly)) continue;
      const [cx, cy] = polyCentroid(poly);
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        const edx = b[0] - a[0];
        const edy = b[1] - a[1];
        const edgeLen = Math.hypot(edx, edy);
        if (edgeLen < 1e-8) continue;
        // шкаф-параллелограмм: короткие торцы не кандидаты в рельс
        if (poly.kind === "furn-wall" && (poly.maxEdge || 0) >= 0.9
          && edgeLen < Math.max(0.7, poly.maxEdge * 0.55)) continue;
        const tx = edx / edgeLen;
        const ty = edy / edgeLen;
        let nx = -ty;
        let ny = tx;
        if ((cx - a[0]) * nx + (cy - a[1]) * ny > 0) {
          nx = -nx;
          ny = -ny;
        }
        const pd = (px - a[0]) * nx + (py - a[1]) * ny;
        if (pd < pdMin || pd > pdMax) continue;
        const s = (px - a[0]) * tx + (py - a[1]) * ty;
        const along = Math.max(0, Math.min(edgeLen, s));
        out.push({
          poly,
          edge: {
            d: pd,
            qx: a[0] + along * tx,
            qy: a[1] + along * ty,
            tx: edx,
            ty: edy,
            atVertex: along < CORNER_ZONE || edgeLen - along < CORNER_ZONE,
            nearVertex: along < CORNER_ZONE || edgeLen - along < CORNER_ZONE,
            along,
            sRaw: s,
            edgeLen,
          },
          nx, ny, tx, ty, d: pd, s,
        });
      }
    }
    return out;
  }

  /** Короткий торец стены как рельс (edgeLen < 0.62): особые правила выхода у угла. */
  function isShortEndRail(glide) {
    return (glide?.edge?.edgeLen ?? 1) < 0.62;
  }

  /**
   * Ход впритирку вдоль длинной грани почти параллельно ей: wish в грань
   * почти не давит (into≈0), faceHitAlongWish такую грань не видит, а шаг
   * свободным ходом уже упёрся (игрок внутри полосы GAP у грани). Без рельса
   * игрок залипает на плоскости соседнего торца у угла. Включаем рельс по
   * грани: snap выведет на GAP, дальше — обычное скольжение вдоль.
   */
  function tightAlongGlide(px, py, wx, wy) {
    let best = null;
    for (const c of faceCandidates(px, py, { pdMin: 0.005, pdMax: GAP_SLIDE + 0.04 })) {
      const minE = c.poly.kind === "furn-wall" ? 0.55 : 0.85;
      if (c.edge.edgeLen < minE) continue;
      if (c.s < -0.02 || c.s > c.edge.edgeLen + 0.02) continue;
      const into = wx * c.nx + wy * c.ny;
      if (into < -0.35 || into > 0.05) continue;
      if (Math.abs(wx * c.tx + wy * c.ty) < 0.3) continue;
      if (!best || c.d < best.d) best = c;
    }
    return best;
  }

  function endFaceGlide(px, py, wx, wy) {
    let best = null;
    for (const c of faceCandidates(px, py, { wallsOnly: true, pdMin: 0.01, pdMax: GAP_SLIDE + 0.04 })) {
      if (c.edge.edgeLen < 0.18 || c.edge.edgeLen > 0.80) continue;
      if (c.s < 0.02 || c.s > c.edge.edgeLen - 0.02) continue;
      if (wx * c.nx + wy * c.ny > -0.12) continue;
      const alongF = wx * c.tx + wy * c.ty;
      // Почти лобовой упор в торец не скользит (нет дрейфа), но если угол
      // в стороне касательной рядом — доводим до угла и уходим за него.
      const dCorner = alongF >= 0 ? c.edge.edgeLen - c.s : c.s;
      if (Math.abs(alongF) < 0.10 && !(Math.abs(alongF) >= 0.03 && dCorner <= 0.12)) continue;
      if (!best || c.d < best.d) best = c;
    }
    return best;
  }

  /**
   * ВКЛЮЧЕНИЕ скольжения — только по реальному упору:
   * уже стоим у грани (pd≈GAP, а не прогноз луча на метр), проекция строго
   * внутри реального сегмента (не на продлении за торец/косяк и не у самого
   * торца), wish реально идёт в грань и у него есть касательная составляющая.
   * Продление за край (extendGlidePastEnd/coast) режим НЕ включает —
   * оно работает только внутри refreshSlideMode при уже активном скольжении.
   *
   * Захват рельса — три правила по приоритету (грани берёт faceCandidates):
   * 1) длинная грань по wish (faceHitAlongWish); у торца сегмента допустима,
   *    если за ним соосное продолжение другой грани (стык, не проём);
   * 2) торец стены 0.18–0.60 (endFaceGlide) — короткий рельс до угла;
   * 3) длинная грань впритирку при почти параллельном wish (tightAlongGlide).
   */
  function beginSlideMode(px, py, wx, wy) {
    railPreferSign = 0;
    railPreferTravel = 0;
    // после L-handoff не сбрасывать сторону: freeWalk→begin иначе снова в угол
    if (!(cornerHandoffFrom && cornerHandoffTravel < 1.0 && railEscape)) {
      railEscape = 0;
    }
    // maxDist≈0: только грань, в которую уже упёрлись (t=0 в faceHitAlongWish)
    let g = faceHitAlongWish(px, py, wx, wy, 0.02);
    if (!g) {
      let end = endFaceGlide(px, py, wx, wy) || tightAlongGlide(px, py, wx, wy);
      if (!end) return null;
      // короткий торец длинной стены (косяк/выступ): лучше длинная грань того же поли
      if (isWallPoly(end.poly) && end.edge.edgeLen < 0.65 && (end.poly.maxEdge ?? 0) >= 1.5) {
        let bestLong = null;
        for (const c of faceCandidates(px, py, { wallsOnly: true, pdMin: 0.01, pdMax: GAP_SLIDE + 0.06 })) {
          if (c.poly !== end.poly || c.edge.edgeLen < 1.0) continue;
          if (c.s < -0.02 || c.s > c.edge.edgeLen + 0.02) continue;
          if (wx * c.nx + wy * c.ny > -0.05) continue;
          if (!bestLong || c.d < bestLong.d) bestLong = c;
        }
        if (bestLong) end = bestLong;
      }
      const alongEnd = wx * end.tx + wy * end.ty;
      const signEnd = alongEnd >= 0 ? 1 : -1;
      lastAlongSign = signEnd;
      const slideEnd = applyShortLEscape(px, py, {
        poly: end.poly,
        tx: end.tx,
        ty: end.ty,
        nx: end.nx,
        ny: end.ny,
        edge: end.edge,
        d: end.d,
        sign: signEnd,
      });
      rememberRail(slideEnd);
      return slideEnd;
    }
    // торец стены не рельс; мелкий выступ/косяк (отдельный тонкий поли) —
    // перехватить длинную грань рядом, иначе slid=false у «ровной стены»
    const minRail = g.poly?.kind === "furn-wall" ? 0.55 : 0.85;
    const thinHit = g.edge.edgeLen < minRail
      || (isWallPoly(g.poly) && isThinEndEdge(g.edge.edgeLen, g.poly));
    if (thinHit) {
      let bestLong = null;
      for (const c of faceCandidates(px, py, { wallsOnly: true, pdMin: 0.01, pdMax: GAP_SLIDE + 0.06 })) {
        if (c.edge.edgeLen < 1.0) continue;
        if (c.s < -0.02 || c.s > c.edge.edgeLen + 0.02) continue;
        // упор в грань ИЛИ ход почти вдоль неё (внешний угол: wish || длинной
        // стороне крыла после тонкого торца — иначе return null и crawl 0.10)
        const intoC = wx * c.nx + wy * c.ny;
        const alongC = Math.abs(wx * c.tx + wy * c.ty);
        if (intoC > -0.2 && !(alongC > 0.45 && intoC < 0.12)) continue;
        if (!bestLong || c.d < bestLong.d) bestLong = c;
      }
      if (!bestLong) {
        // тонкий торец без соседней длинной «в wish» — как при miss:
        // торец до угла / длинная грань впритирку, не полный отказ
        const end = endFaceGlide(px, py, wx, wy) || tightAlongGlide(px, py, wx, wy);
        if (!end) return null;
        const alongEnd = wx * end.tx + wy * end.ty;
        const signEnd = alongEnd >= 0 ? 1 : -1;
        lastAlongSign = signEnd;
        const slideEnd = {
          poly: end.poly,
          tx: end.tx,
          ty: end.ty,
          nx: end.nx,
          ny: end.ny,
          edge: end.edge,
          d: end.d,
          sign: signEnd,
        };
        rememberRail(slideEnd);
        return slideEnd;
      }
      g = bestLong;
    }
    const pd = planeDist(px, py, g);
    // реальный упор: не дальше GAP + один подшаг freeWalk
    if (pd > GAP_SLIDE + 0.04) {  return null; }
    if (pd < 0.01) {  return null; } // глубоко в стене — сначала pushOut
    // проекция — внутри сегмента, не на воображаемом продлении и не у торца;
    // исключение — стык: за торцом в той же плоскости продолжается другая
    // грань (стена коридора → шкаф), тогда упор у торца настоящий
    const sRaw = g.edge.sRaw != null ? g.edge.sRaw : g.edge.along;
    const endMargin = Math.min(0.12, g.edge.edgeLen * 0.15);
    const intoEarly = wx * g.nx + wy * g.ny;
    if (sRaw < endMargin || sRaw > g.edge.edgeLen - endMargin) {
      const toEnd = sRaw < endMargin ? -1 : 1;
      const distEnd = sRaw < endMargin ? sRaw : g.edge.edgeLen - sRaw;
      const probeX = px + g.tx * toEnd * (Math.max(0, distEnd) + 0.2);
      const probeY = py + g.ty * toEnd * (Math.max(0, distEnd) + 0.2);
      // косяк/мелкий выступ: нет соосного продолжения, но упор в длинную стену —
      // рельс по фасаду (иначе slid=false и «стоп у ровной стены»).
      // Длинный фасад шкафа у торца — то же: иначе угол шкафа гасит рельс.
      const jambIntoWall = (isWallPoly(g.poly) || g.poly?.kind === "furn-wall")
        && g.edge.edgeLen >= (g.poly?.kind === "furn-wall" ? 0.55 : 1.5)
        && intoEarly < -0.4;
      if (!hasCoplanarContinuation(probeX, probeY, g) && !jambIntoWall) return null;
    }
    const into = intoEarly;
    const along = wx * g.tx + wy * g.ty;
    // нет движения в грань — нет упора (проход мимо стены режим не включает).
    // Исключение: уже в зазоре шкафа и wish вдоль бока — иначе угол держит перед проёмом.
    const alongGap = g.poly?.kind === "furn-wall"
      && pd < GAP_FURN_SLIDE + 0.06
      && Math.abs(along) > 0.45;
    if (into > -0.12 && !alongGap) {  return null; }
    // почти лобовой: на длинной стене/фасаде шкафа скользим, в т.ч. у косяка.
    // Иначе slid=false у двери/мелкого выступа / угла шкафа перед проходом.
    const headOnWall = Math.abs(along) < 0.28
      && (isWallPoly(g.poly)
        || (g.poly?.kind === "furn-wall" && g.edge.edgeLen >= 0.55))
      && g.edge.edgeLen >= (g.poly?.kind === "furn-wall" ? 0.55 : 1.0);
    if (Math.abs(along) < 0.10 && !headOnWall) {  return null; }
    let sign = Math.abs(along) >= 1e-5
      ? (along >= 0 ? 1 : -1)
      : (lastAlongSign || 1);
    const slide = {
      poly: g.poly,
      tx: g.tx,
      ty: g.ty,
      nx: g.nx,
      ny: g.ny,
      edge: g.edge,
      d: pd,
      sign,
    };
    if (headOnWall) {
      // у косяка стены — от торца; иначе свободная сторона.
      // Короткий фасад шкафа целиком в CORNER_ZONE: не крутить знак от
      // «ближайшего» торца — иначе лесенка вперёд-назад на каждом кадре.
      const alongEdge = g.edge.along ?? 0;
      const len = g.edge.edgeLen ?? 1;
      const distEnd = Math.min(alongEdge, Math.max(0, len - alongEdge));
      const furnHead = g.poly?.kind === "furn-wall";
      if (!furnHead && distEnd < CORNER_ZONE + 0.08) {
        if (alongEdge <= distEnd + 1e-6) sign = 1;
        else sign = -1;
      }
      if (railWayBlocked(px, py, slide, sign, 0.22)
        && !railWayBlocked(px, py, slide, -sign, 0.22)) {
        sign = -sign;
      }
      slide.sign = sign;
    }
    applyShortLEscape(px, py, slide);
    lastAlongSign = slide.sign;
    rememberRail(slide);
    return slide;
  }

  /** Есть ли длинная опора рельса рядом (стена не кончилась / не широкий проём). */
  function hasRailSupport(px, py, glide) {
    for (const poly of colliders) {
      if (skip(poly)) continue;
      if (!isWallPoly(poly) && poly.kind !== "furn-wall") continue;
      // шов <10 см — это опора рельса, не «уступ» (раньше isSlideBump выкидывал соседа)
      const seam = railSeamContinue(glide, poly);
      if (isSlideBump(poly, glide) && !seam) continue;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        const edx = b[0] - a[0];
        const edy = b[1] - a[1];
        const edgeLen = Math.hypot(edx, edy);
        // шов ряда шкафов: короткие фасады (~0.6 м) тоже опора
        if (edgeLen < (seam ? 0.45 : 0.85)) continue;
        const tx = edx / edgeLen;
        const ty = edy / edgeLen;
        if (Math.abs(tx * glide.tx + ty * glide.ty) < 0.85) continue;
        let nx = -ty;
        let ny = tx;
        if ((px - a[0]) * nx + (py - a[1]) * ny < 0) {
          nx = -nx;
          ny = -ny;
        }
        if (nx * glide.nx + ny * glide.ny < 0.85) continue;
        const s = (px - a[0]) * tx + (py - a[1]) * ty;
        if (s < -0.15 || s > edgeLen + 0.15) continue;
        const pd = (px - a[0]) * nx + (py - a[1]) * ny;
        if (pd > 0.01 && pd < RAIL_ENGAGE + 0.35) return true;
      }
    }
    return false;
  }

  /** Впереди по рельсу стена кончилась (внешний угол / обрыв). */
  function railEndedAhead(px, py, glide, sign) {
    const sg = sign || glide.sign || 1;
    // дальняя проба: у торца короткая ещё «на ребре», из‑за этого был ложный «не конец»
    if (!hasRailSupport(
      px + glide.tx * sg * 0.5,
      py + glide.ty * sg * 0.5,
      glide,
    )) {
      return true;
    }
    const edge = glide.edge;
    if (edge && edge.edgeLen > 0.5) {
      const left = edge.along != null
        ? Math.min(edge.along, edge.edgeLen - edge.along)
        : Infinity;
      if ((edge.nearVertex || edge.atVertex || left < 0.4)
        && !hasRailSupport(
          px + glide.tx * sg * 0.65,
          py + glide.ty * sg * 0.65,
          glide,
        )) {
        return true;
      }
    }
    return false;
  }

  /**
   * Проём / внешний угол / поворот: wish или касательная уходят в свободу.
   * Скольжение выкл, движение — freeWalk (не стоп).
   */
  function canEnterOpening(px, py, wx, wy, glide) {
    const along = wx * glide.tx + wy * glide.ty;
    const away = wx * glide.nx + wy * glide.ny;
    const sg = Math.abs(along) > 1e-5 ? (along >= 0 ? 1 : -1) : (glide.sign || 1);
    const ended = railEndedAhead(px, py, glide, sg);

    const probes = [];
    // внешний угол: вдоль бывшего рельса / по wish в открытое
    if (ended) {
      probes.push([wx * 0.25, wy * 0.25], [wx * 0.45, wy * 0.45]);
      probes.push([glide.tx * sg * 0.25, glide.ty * sg * 0.25]);
      probes.push([glide.tx * sg * 0.4, glide.ty * sg * 0.4]);
      probes.push([
        glide.tx * sg * 0.3 + glide.nx * 0.08,
        glide.ty * sg * 0.3 + glide.ny * 0.08,
      ]);
    }
    // уход от стены в комнату/двор
    if (away > 0.18) {
      probes.push([wx * 0.22, wy * 0.22], [wx * 0.4, wy * 0.4]);
    }
    // ход «в стену», но впереди проём (дверь): шаг по wish свободен
    const intoWall = wx * glide.nx + wy * glide.ny;
    if (intoWall < -0.25) {
      probes.push([wx * 0.22, wy * 0.22], [wx * 0.38, wy * 0.38]);
    }
    // поворот: вперёд + от стены
    if (ended || away > 0.1) {
      probes.push([
        glide.tx * sg * 0.22 + glide.nx * 0.2,
        glide.ty * sg * 0.22 + glide.ny * 0.2,
      ]);
    }
    for (const [dx, dy] of probes) {
      if (freeStepOk(px, py, px + dx, py + dy)) return true;
    }
    return false;
  }

  /** Широкий проём / внешний угол — выйти из скольжения (ход продолжается). */
  function largeOpeningOnRail(px, py, glide, sign, wx = 0, wy = 0) {
    // короткий торец: «проём» впереди — это его угол, до него доводит сам рельс;
    // у самого угла (≤3 см) отпускаем в штатную логику внешнего угла
    if (isShortEndRail(glide) && glide.poly) {
      const ce = closestEdge(px, py, glide.poly);
      if (ce && ce.edgeLen < 0.62 && ce.edgeLen > 1e-8) {
        const sg0 = sign || glide.sign || 1;
        const toB = (glide.tx * ce.tx + glide.ty * ce.ty) * sg0 >= 0;
        const distEnd = toB ? ce.edgeLen - ce.along : ce.along;
        if (distEnd > 0.03) return false;
      }
    }
    const sg = sign || glide.sign || 1;
    // wish ушёл в проём поперёк рельса (дверь при скольжении вдоль стены)
    if ((wx * glide.nx + wy * glide.ny) < -0.25
      && canEnterOpening(px, py, wx, wy, glide)) {
      return true;
    }
    if (railEndedAhead(px, py, glide, sg) && canEnterOpening(px, py, wx, wy, glide)) {
      return true;
    }
    const away = wx * glide.nx + wy * glide.ny;
    if (away > 0.35 && canEnterOpening(px, py, wx, wy, glide)) return true;
    let gapRun = 0;
    for (let dist = 0.08; dist <= OPENING_MIN + 0.15; dist += 0.08) {
      const x = px + glide.tx * sg * dist;
      const y = py + glide.ty * sg * dist;
      if (hasRailSupport(x, y, glide)) {
        gapRun = 0;
        continue;
      }
      gapRun += 0.08;
      if (gapRun >= 0.2 && canEnterOpening(px, py, wx, wy, glide)) return true;
      if (gapRun < OPENING_MIN) continue;
      const ox = x + glide.nx * (GAP_SLIDE + 0.25);
      const oy = y + glide.ny * (GAP_SLIDE + 0.25);
      if (!blocked(ox, oy) && !insideAnyWall(ox, oy)) return true;
      if (canEnterOpening(px, py, wx, wy, glide)) return true;
      return false;
    }
    return false;
  }

  function refreshSlideMode(px, py, wx, wy) {
    if (!activeSlide) return null;
    // держим зафиксированное направление рельса — не перехватывать короткие торцы
    let next = refreshGlideOnPoly(
      activeSlide.poly, px, py, activeSlide.tx, activeSlide.ty,
    );
    if (next) {
      // только грани, соосные с locked rail
      if (Math.abs(next.tx * activeSlide.tx + next.ty * activeSlide.ty) < 0.8) {
        next = null;
      } else {
        if (next.tx * activeSlide.tx + next.ty * activeSlide.ty < 0) {
          next.tx = -next.tx;
          next.ty = -next.ty;
        }
        next.nx = activeSlide.nx;
        next.ny = activeSlide.ny;
        next.tx = activeSlide.tx;
        next.ty = activeSlide.ty;
        next.d = planeDist(px, py, next);
      }
    }
    if (!next) next = extendGlidePastEnd(activeSlide, px, py);
    // шов рельса (<10 см выступ/щель): даже если same-poly refresh ещё
    // держит торец (nearVertex), переходим на соседа — иначе клиним у стыка
    {
      const along0 = next?.edge?.along;
      const el0 = next?.edge?.edgeLen ?? 0;
      const atRailEnd = !next
        || !!next.edge?.nearVertex
        || !!next.edge?.atVertex
        || (along0 != null && el0 > 0.5
          && (along0 < 0.12 || along0 > el0 - 0.12));
      if (atRailEnd) {
        let bestHandoff = null;
        let bestScore = -Infinity;
        for (const poly of colliders) {
          if (skip(poly) || poly === activeSlide.poly) continue;
          if (!isWallPoly(poly) && poly.kind !== "furn-wall") continue;
          if (!railSeamContinue(activeSlide, poly)) continue;
          const hand = refreshGlideOnPoly(poly, px, py, activeSlide.tx, activeSlide.ty);
          if (!hand || hand.edge.edgeLen < 0.45) continue;
          const alignT = hand.tx * activeSlide.tx + hand.ty * activeSlide.ty;
          const alignN = hand.nx * activeSlide.nx + hand.ny * activeSlide.ny;
          if (Math.abs(alignT) < 0.85 || alignN < 0.85) continue;
          const pdH = planeDist(px, py, hand);
          if (pdH < 0.01 || pdH > RAIL_ENGAGE + 0.35) continue;
          if (Math.abs(pdH - planeDist(px, py, activeSlide)) > RAIL_SEAM + 0.04) continue;
          // сосед должен продолжать ход: вдоль рельса впереди/внахлёст
          const sMid = (hand.edge.along ?? 0);
          const score = hand.edge.edgeLen - Math.abs(pdH - GAP_SLIDE) * 2
            + Math.min(sMid, hand.edge.edgeLen - sMid) * 0.05;
          if (score > bestScore) {
            bestScore = score;
            bestHandoff = hand;
          }
        }
        if (bestHandoff) {
          if (bestHandoff.tx * activeSlide.tx + bestHandoff.ty * activeSlide.ty < 0) {
            bestHandoff.tx = -bestHandoff.tx;
            bestHandoff.ty = -bestHandoff.ty;
          }
          bestHandoff.nx = activeSlide.nx;
          bestHandoff.ny = activeSlide.ny;
          bestHandoff.tx = activeSlide.tx;
          bestHandoff.ty = activeSlide.ty;
          next = bestHandoff;
        }
      }
    }
    // опоры нет — но щель узкая: продолжаем locked-плоскость
    if (!next) {
      const pd0 = planeDist(px, py, activeSlide);
      if (pd0 > 0.01 && pd0 < RAIL_ENGAGE + 0.45 && !furnFaceMeetsGap(activeSlide)) {
        const t = (px - activeSlide.edge.qx) * activeSlide.tx
          + (py - activeSlide.edge.qy) * activeSlide.ty;
        next = {
          poly: activeSlide.poly,
          edge: {
            ...activeSlide.edge,
            qx: activeSlide.edge.qx + activeSlide.tx * t,
            qy: activeSlide.edge.qy + activeSlide.ty * t,
            d: pd0,
            nearVertex: true,
            atVertex: false,
          },
          nx: activeSlide.nx,
          ny: activeSlide.ny,
          tx: activeSlide.tx,
          ty: activeSlide.ty,
          d: pd0,
        };
      }
    }
    // короткий фасад у L: не отпускать рельс (иначе freeWalk→длинная и ping-pong)
    if (!next && (activeSlide.edge?.edgeLen ?? 0) < 1.35
      && internalCornerWallNear(px, py, activeSlide)) {
      const pd0 = Math.max(GAP_SLIDE, planeDist(px, py, activeSlide));
      const t = (px - activeSlide.edge.qx) * activeSlide.tx
        + (py - activeSlide.edge.qy) * activeSlide.ty;
      next = {
        poly: activeSlide.poly,
        edge: {
          ...activeSlide.edge,
          qx: activeSlide.edge.qx + activeSlide.tx * t,
          qy: activeSlide.edge.qy + activeSlide.ty * t,
          d: pd0,
          nearVertex: true,
          atVertex: false,
        },
        nx: activeSlide.nx,
        ny: activeSlide.ny,
        tx: activeSlide.tx,
        ty: activeSlide.ty,
        d: pd0,
      };
    }
    if (!next) {  return null; }
    const pd = planeDist(px, py, next);
    const away = wx * next.nx + wy * next.ny;
    const alongWish = wx * next.tx + wy * next.ty;
    const sg = Math.abs(alongWish) > 1e-5
      ? (alongWish >= 0 ? 1 : -1)
      : activeSlide.sign;
    const shortEndRail = isShortEndRail(next);
    const atInternalL = !!internalCornerWallNear(px, py, next);
    // короткий фасад у L: не сбрасывать рельс в «проём» — иначе freeWalk→длинная
    // стена и ping-pong. Держим до handoff/escape.
    const holdShortL = atInternalL && (next.edge?.edgeLen ?? 0) < 1.35;
    if (!holdShortL) {
      // явный уход в комнату
      if (away > 0.65) {  return null; }
      // широкий проём — сброс; узкую щель пропускаем
      if (pd > RAIL_ENGAGE + 0.15 && largeOpeningOnRail(px, py, next, sg, wx, wy)) {  return null; }
      if (away > 0.45 && canEnterOpening(px, py, wx, wy, next)) {  return null; }
      // wish в проём поперёк рельса — не тащим виртуальную рельсу через дверь;
      // короткий торец не бросаем: свободное продолжение вдоль него — путь к углу.
      if (!shortEndRail && !atInternalL && (wx * next.nx + wy * next.ny) < -0.25
        && canEnterOpening(px, py, wx, wy, next)) {  return null; }
      if (pd > RAIL_ENGAGE + 0.55 && !hasRailSupport(px, py, next)
        && canEnterOpening(px, py, wx, wy, next)) {
        return null;
      }
    }
    if (Math.abs(alongWish) > 1e-5) lastAlongSign = sg;
    return {
      poly: next.poly || activeSlide.poly,
      tx: activeSlide.tx,
      ty: activeSlide.ty,
      nx: activeSlide.nx,
      ny: activeSlide.ny,
      edge: next.edge,
      d: pd,
      sign: sg,
    };
  }

  /** Крупное препятствие на пути рельса — сбрасывает режим скольжения. */
  function largeBlockOnRail(ax, ay, bx, by, glide) {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len < 1e-8) return false;
    const samples = Math.max(2, Math.min(10, Math.ceil(len / 0.04)));
    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      const x = ax + dx * t;
      const y = ay + dy * t;
      // глубоко в свою плоскость
      if (planeDist(x, y, glide) < GAP_SLIDE * 0.25) return true;
      for (const poly of colliders) {
        if (skip(poly) || poly === glide.poly) continue;
        if (isWallPoly(poly) && pointInPoly(x, y, poly)) return true;
        if (isSlideBump(poly, glide)) continue;
        const pr = polyProtrusion(poly, glide);
        // малые в зоне 10 см / до BUMP_SLIP — не «большое»
        if (pr < BUMP_SLIP) continue;
        if (poly.kind === "furn-wall") {
          if (furnSlideIgnore(x, y, poly, glide)) continue;
          if (furnBlocksPoint(x, y, poly, GAP_SLIDE * 0.45)) return true;
          continue;
        }
        if (poly.kind === "car") {
          if (pointInPoly(x, y, poly)) return true;
          if (closestEdge(x, y, poly).d < GAP_SLIDE * 0.45) return true;
          continue;
        }
        if (!isWallPoly(poly)) continue;
        const edge = closestEdge(x, y, poly);
        // тонкий торец (≤15 см) — НЕ большое препятствие
        if (isThinEndEdge(edge.edgeLen, poly)) continue;
        if (poly.minEdge != null && poly.minEdge <= THIN_END) continue;
        if (glide.poly?.kind === "furn-wall" && pr < BUMP_SLIP) continue;
        if (edge.edgeLen < 1.05 && !isStructuralWall(poly)) continue;
        if (glide.poly?.kind === "furn-wall" && edge.edgeLen < 1.05) continue;
        if (isStructuralWall(poly) && edge.d < GAP_SLIDE && pr >= BUMP_SLIP) return true;
        if (edge.d < GAP_SLIDE * 0.4 && pr >= BUMP_SLIP) return true;
      }
    }
    return false;
  }

  function snapToRail(px, py, glide) {
    const pd = planeDist(px, py, glide);
    // держим ровно GAP_SLIDE (10 см) от плоскости — рабочая дистанция скольжения
    const keep = GAP_SLIDE;
    let qx = px + glide.nx * (keep - pd);
    let qy = py + glide.ny * (keep - pd);
    // у торца snap не должен затащить внутрь стены
    if (glide.poly && pointInPoly(qx, qy, glide.poly)) {
      qx = px;
      qy = py;
      if (pd < keep) {
        qx = px + glide.nx * (keep - pd);
        qy = py + glide.ny * (keep - pd);
      }
      if (pointInPoly(qx, qy, glide.poly) && hasLastFree) {
        return [lastFreeX, lastFreeY, keep];
      }
    }
    return [qx, qy, keep];
  }

  function railPointClear(qx, qy, glide) {
    if (glide?.poly && pointInPoly(qx, qy, glide.poly)) return false;
    for (const poly of colliders) {
      if (skip(poly) || poly === glide?.poly) continue;
      if (!isWallPoly(poly) && poly.kind !== "car") continue;
      // bump-щель не разрешает заходить внутрь стены (T-стык иначе туннелит)
      if (pointInPoly(qx, qy, poly)) return false;
      if (isSlideBump(poly, glide)) continue;
    }
    return !blockedSoft(qx, qy, glide);
  }

  /**
   * Шаг вдоль плоскости рельса за торцом грани: soft (выступы/торцы),
   * без largeBlock — только реальное тело / жёсткий упор.
   */
  function tryCoastStep(px, py, glide, alongStep) {
    const [sx0, sy0, keep] = snapToRail(px, py, glide);
    if (glide?.poly && pointInPoly(sx0, sy0, glide.poly)) return null;
    const sg = Math.sign(alongStep) || glide.sign || 1;
    const candidates = [];
    for (const extra of [0, 0.04, 0.08, 0.14, 0.22, 0.32]) {
      const kx = keep + extra;
      const bx = glide.edge.qx + glide.nx * kx;
      const by = glide.edge.qy + glide.ny * kx;
      candidates.push([sx0 + glide.tx * alongStep, sy0 + glide.ty * alongStep]);
      candidates.push([bx + glide.tx * alongStep, by + glide.ty * alongStep]);
      candidates.push([bx + glide.tx * alongStep * 0.5, by + glide.ty * alongStep * 0.5]);
    }
    for (const [qx, qy] of candidates) {
      if (insideAnyWall(qx, qy)) continue;
      if (glide.poly && pointInPoly(qx, qy, glide.poly)) continue;
      // soft: мелкие выступы/торцы не стопорят
      if (blockedSoft(qx, qy, glide)) continue;
      if (segmentCrossesSolid(px, py, qx, qy, glide, true)) continue;
      // впереди реальное препятствие (не bump) — не лезем
      if (coastHitsObstacle(px, py, qx, qy, glide)) continue;
      return [qx, qy];
    }
    const emergency = emergencyAlong(px, py, glide, sg, Math.abs(alongStep));
    if (emergency
      && !insideAnyWall(emergency[0], emergency[1])
      && !blockedSoft(emergency[0], emergency[1], glide)
      && !coastHitsObstacle(px, py, emergency[0], emergency[1], glide)) {
      return emergency;
    }
    return null;
  }

  /** Жёсткое препятствие на линии coast (стена/шкаф не-bump). */
  function coastHitsObstacle(ax, ay, bx, by, glide) {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len < 1e-8) return false;
    const samples = Math.max(2, Math.min(8, Math.ceil(len / 0.03)));
    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      const x = ax + dx * t;
      const y = ay + dy * t;
      if (planeDist(x, y, glide) < GAP_SLIDE * 0.2) return true;
      for (const poly of colliders) {
        if (skip(poly) || poly === glide.poly) continue;
        if (pointInPoly(x, y, poly)) {
          if (isWallPoly(poly)) return true;
          if (!isSlideBump(poly, glide)) return true;
          continue;
        }
        if (isSlideBump(poly, glide)) continue;
        if (poly.kind === "furn-wall") {
          if (furnSlideIgnore(x, y, poly, glide)) continue;
          if (furnBlocksPoint(x, y, poly, GAP_SLIDE * 0.5)) return true;
          continue;
        }
        if (!isWallPoly(poly) && poly.kind !== "car") continue;
        const edge = closestEdge(x, y, poly);
        if (isThinEndEdge(edge.edgeLen, poly)) continue;
        if (poly.minEdge != null && poly.minEdge <= THIN_END) continue;
        // стена позади плоскости рельса — не препятствие на обходе угла
        if (isWallPoly(poly) && polyProtrusion(poly, glide) < BUMP_IGNORE) continue;
        if (edge.d < GAP_SLIDE * 0.45 && polyProtrusion(poly, glide) >= BUMP_SLIP) return true;
      }
    }
    return false;
  }

  /**
   * Конец рельса → ещё RAIL_COAST вдоль плоскости в свободу (внешний угол).
   * Возвращает [x,y,coasted]; coasted=0 если сразу препятствие.
   */
  function coastPastRailEnd(px, py, glide, sign, budget = RAIL_COAST) {
    // У стыка стена–шкаф не продлеваем рельс в щель; на свободном торце фасада —
    // обычный coast в комнату (иначе freeWalk с GAP шкафа даёт moved=0).
    if (furnFaceMeetsGap(glide)) {
      let wallNear = false;
      for (const wall of colliders) {
        if (skip(wall) || !isWallPoly(wall)) continue;
        if (closestEdge(px, py, wall).d < PERSON_WIDTH) {
          wallNear = true;
          break;
        }
      }
      if (wallNear) return [px, py, 0];
    }
    const sg = sign || glide.sign || 1;
    let left = Math.max(0, glide.coastLeft != null ? glide.coastLeft : budget);
    if (left < 1e-6) return [px, py, 0];
    const coastGlide = {
      ...glide,
      edge: {
        ...glide.edge,
        nearVertex: true,
        atVertex: false,
      },
    };
    let x = px;
    let y = py;
    let coasted = 0;
    const step = 0.025;
    while (left > 1e-6) {
      const aStep = sg * Math.min(step, left);
      const moved = tryCoastStep(x, y, coastGlide, aStep);
      if (!moved) break;
      x = moved[0];
      y = moved[1];
      const used = Math.abs(aStep);
      left -= used;
      coasted += used;
      // обновить проекцию точки рельса вдоль плоскости
      const t = (x - coastGlide.edge.qx) * coastGlide.tx
        + (y - coastGlide.edge.qy) * coastGlide.ty;
      coastGlide.edge = {
        ...coastGlide.edge,
        qx: coastGlide.edge.qx + coastGlide.tx * t,
        qy: coastGlide.edge.qy + coastGlide.ty * t,
      };
    }
    if (glide.coastLeft != null || coasted > 0) glide.coastLeft = left;
    return [x, y, coasted];
  }

  function tryRailStep(px, py, glide, alongStep) {
    const [sx0, sy0, keep] = snapToRail(px, py, glide);
    if (glide?.poly && pointInPoly(sx0, sy0, glide.poly)) {
      // snap утащил внутрь у торца — оставить снаружи
      return null;
    }
    const candidates = [];
    const extras = [
      0, 0.04, 0.08, 0.12, 0.18, 0.28,
      Math.max(0, Math.min(BUMP_SLIP, maxBumpOut(glide) + 0.04) - keep),
    ];
    for (const extra of extras) {
      const kx = keep + extra;
      const bx = glide.edge.qx + glide.nx * kx;
      const by = glide.edge.qy + glide.ny * kx;
      candidates.push([sx0 + glide.tx * alongStep, sy0 + glide.ty * alongStep]);
      candidates.push([bx + glide.tx * alongStep, by + glide.ty * alongStep]);
      candidates.push([bx + glide.tx * alongStep * 0.5, by + glide.ty * alongStep * 0.5]);
      candidates.push([bx + glide.tx * alongStep * 1.25, by + glide.ty * alongStep * 1.25]);
    }
    for (const [qx, qy] of candidates) {
      if (pastFurnGapEnd(glide, qx, qy)) continue;
      if (!railPointClear(qx, qy, glide)) continue;
      if (largeBlockOnRail(px, py, qx, qy, glide)) continue;
      if (segmentCrossesSolid(px, py, qx, qy, glide, true)) continue;
      return [qx, qy];
    }
    const emergency = emergencyAlong(px, py, glide, Math.sign(alongStep) || glide.sign, Math.abs(alongStep));
    if (emergency
      && !pastFurnGapEnd(glide, emergency[0], emergency[1])
      && railPointClear(emergency[0], emergency[1], glide)
      && !largeBlockOnRail(px, py, emergency[0], emergency[1], glide)) {
      return emergency;
    }
    // конец грани: добрать до RAIL_COAST вдоль плоскости, если впереди свобода
    const sg = Math.sign(alongStep) || glide.sign || 1;
    const ended = railEndedAhead(px, py, glide, sg)
      || !!(glide.edge?.nearVertex || glide.edge?.atVertex);
    if (ended) {
      // в щель у стены не продлеваем; свободный торец фасада — можно
      if (furnFaceMeetsGap(glide)) {
        let wallNear = false;
        for (const wall of colliders) {
          if (skip(wall) || !isWallPoly(wall)) continue;
          if (closestEdge(px, py, wall).d < PERSON_WIDTH) {
            wallNear = true;
            break;
          }
        }
        if (wallNear) return null;
      }
      if (glide.coastLeft == null) glide.coastLeft = RAIL_COAST;
      if (glide.coastLeft > 1e-6) {
        const coastStep = sg * Math.min(Math.abs(alongStep), glide.coastLeft);
        const coasted = tryCoastStep(px, py, glide, coastStep);
        if (coasted) {
          glide.coastLeft -= Math.abs(coastStep);
          return coasted;
        }
      }
    }
    return null;
  }

  /** Сторона рельса на 6 см упирается в стену/корпус — шаг туда не начнётся. */
  function railWayBlocked(px, py, glide, sign, dist = 0.06) {
    const s = (sign || 1) * dist;
    const [sx, sy] = snapToRail(px, py, glide);
    const qx = sx + glide.tx * s;
    const qy = sy + glide.ty * s;
    if (!railPointClear(qx, qy, glide)) return true;
    if (largeBlockOnRail(sx, sy, qx, qy, glide)) return true;
    if (segmentCrossesSolid(sx, sy, qx, qy, glide, true)) return true;
    return false;
  }

  /**
   * Упор почти в нормаль длинной стены: проекция wish вдоль мала → «стою».
   * Перекладываем ход в скольжение вдоль грани.
   * У косяка (nearVertex): тоже, но знак — от торца в длинную часть, иначе стоп.
   */
  function boostAlongIntoWall(px, py, glide, along, dx, dy) {
    const dist = Math.hypot(dx, dy);
    if (!(dist > 1e-8) || !glide || !isWallPoly(glide.poly)) return along;
    if ((glide.edge?.edgeLen ?? 0) < 1.0) return along;
    if (furnFaceMeetsGap(glide)) return along;
    const intoU = -(dx * glide.nx + dy * glide.ny) / dist;
    const alongU = along / dist;
    if (intoU < 0.42 || Math.abs(alongU) >= 0.68) return along;
    const alongEdge = glide.edge?.along ?? 0;
    const len = glide.edge?.edgeLen ?? 1;
    const distEnd = Math.min(alongEdge, Math.max(0, len - alongEdge));
    // у торца рядом со шкафом — не форсим (ломает стык коридор→W10)
    if (distEnd < CORNER_ZONE + 0.15) {
      for (const poly of colliders) {
        if (skip(poly) || poly.kind !== "furn-wall") continue;
        if (closestEdge(px, py, poly).d < PERSON_WIDTH + 0.2) return along;
      }
    }
    let wishSign = Math.abs(along) > 1e-5
      ? (along >= 0 ? 1 : -1)
      : (glide.sign || lastAlongSign || 1);
    const ux = dx / dist;
    const uy = dy / dist;
    // косяк без шкафа: разворот только если wish в заблокированный торец.
    // Проём / конец стены впереди — не разворачивать и не бустить (иначе
    // микрошаги 0.02 у двери/угла: «цепляет»).
    if (distEnd < CORNER_ZONE + 0.1) {
      const intoJamb = (alongEdge <= distEnd + 1e-6 && wishSign < 0)
        || (len - alongEdge <= distEnd + 1e-6 && wishSign > 0);
      if (intoJamb) {
        const railAhead = hasRailSupport(
          px + glide.tx * wishSign * 0.35,
          py + glide.ty * wishSign * 0.35,
          glide,
        );
        if (!railAhead
          || railEndedAhead(px, py, glide, wishSign)
          || canEnterOpening(px, py, ux, uy, glide)
          || largeOpeningOnRail(px, py, glide, wishSign, ux, uy)) {
          return 0;
        }
        if (railWayBlocked(px, py, glide, wishSign, 0.22)
          && !railWayBlocked(px, py, glide, -wishSign, 0.22)) {
          wishSign = -wishSign;
        }
      } else {
        wishSign = railStepSign(px, py, glide, Math.abs(along) > 1e-5 ? along : wishSign);
      }
    } else {
      wishSign = railStepSign(px, py, glide, Math.abs(along) > 1e-5 ? along : wishSign);
    }
    return wishSign * dist * 0.92;
  }

  /**
   * Знак шага вдоль рельса. Угол шкаф+стена: сторона wish сразу в стену,
   * а вдоль неё ещё не шли — скользим в свободную сторону. Если уже прошли
   * по wish и упёрлись в торец — знак не переворачиваем, это стоп.
   */
  function railStepSign(px, py, glide, along) {
    const wishSign = Math.abs(along) > 1e-5
      ? (along >= 0 ? 1 : -1)
      : (glide.sign || lastAlongSign || 1);
    if (wishSign !== railPreferSign) {
      railPreferSign = wishSign;
      railPreferTravel = 0;
      // повернулся вдоль свободной стороны — больше не держим разворот
      if (railEscape && wishSign === railEscape) railEscape = 0;
    }
    // после handoff / L-escape держим сторону, пока не прошли достаточно
    if (railEscape) {
      const hold = cornerHandoffFrom ? 2.2 : 0.55;
      if (railPreferTravel > hold) railEscape = 0;
      else return railEscape;
    }
    if (glide.poly?.kind !== "furn-wall") {
      // короткий фасад у L: wish в длинную стену — скользим от угла по короткой
      const el = glide.edge?.edgeLen ?? 0;
      if (el > 0.7 && el < 1.35) {
        const corner = internalCornerWallNear(px, py, glide);
        if (corner && corner.edge.edgeLen > el + 0.5) {
          const towardPerp = glide.tx * corner.nx + glide.ty * corner.ny;
          const awaySign = towardPerp >= 0 ? -1 : 1;
          if (wishSign !== awaySign
            && (railWayBlocked(px, py, glide, wishSign, 0.22)
              || corner.d < GAP_SLIDE + 0.16)) {
            railEscape = awaySign;
            railPreferSign = awaySign;
            railPreferTravel = 0;
            return railEscape;
          }
        }
      }
      return wishSign;
    }
    // Узкая щель / T-стык: если wish в толщу стены — свободная сторона вдоль фасада.
    // railEscape держим: короткий look-ahead после шага «не видит» стену и
    // сброс снова гонит в T-стык (moved=0).
    if (furnFaceMeetsGap(glide)) {
      if (railWayBlocked(px, py, glide, wishSign, 0.25)
        && !railWayBlocked(px, py, glide, -wishSign, 0.25)) {
        railEscape = -wishSign;
        return railEscape;
      }
      return wishSign;
    }
    // не разворачивать в первые ~20 см хода: soft у угла шкафа мигает
    // railWayBlocked и даёт лесенку вперёд↔назад
    if (railPreferTravel < 0.22
      && railWayBlocked(px, py, glide, wishSign, 0.18)
      && !railWayBlocked(px, py, glide, -wishSign, 0.18)) {
      railEscape = -wishSign;
      return railEscape;
    }
    return wishSign;
  }

  /**
   * Внутренний L-угол: перпендикулярная стена в GAP рядом.
   * railWayBlocked может быть false (soft), а tryRailStep уже не проходит.
   */
  /**
   * Внутренний L: упор wish в карман, рельс не двигает —
   * шаг по биссектрисе наружных нормалей в свободный квадрант.
   */
  function tryLCornerBisectorPeel(px, py, dist, wx, wy) {
    let n1x = 0;
    let n1y = 0;
    let n2x = 0;
    let n2y = 0;
    let len1 = 0;
    let found = 0;
    for (const c of faceCandidates(px, py, {
      wallsOnly: true, pdMin: 0.02, pdMax: GAP_SLIDE + 0.22,
    })) {
      if (skip(c.poly) || c.edge.edgeLen < 0.85) continue;
      if (c.s < -0.35 || c.s > c.edge.edgeLen + 0.35) continue;
      if (found === 0) {
        n1x = c.nx;
        n1y = c.ny;
        len1 = c.edge.edgeLen;
        found = 1;
        continue;
      }
      if (Math.abs(c.nx * n1x + c.ny * n1y) > 0.4) continue;
      // нужен явный L: одна грань коротковата или обе «в упор» wish
      const into1 = wx * n1x + wy * n1y;
      const into2 = wx * c.nx + wy * c.ny;
      if (into1 > -0.2 || into2 > -0.2) continue;
      if (len1 > 1.4 && c.edge.edgeLen > 1.4) continue;
      n2x = c.nx;
      n2y = c.ny;
      found = 2;
      break;
    }
    if (found < 2) return null;
    let bx = n1x + n2x;
    let by = n1y + n2y;
    const bl = Math.hypot(bx, by);
    if (bl < 0.25) return null;
    bx /= bl;
    by /= bl;
    const step = Math.max(0.3, dist);
    for (const k of [1, 0.7, 0.45]) {
      const qx = px + bx * step * k;
      const qy = py + by * step * k;
      if (freeStepOk(px, py, qx, qy)) {
        activeSlide = null;
        cornerHandoffFrom = null;
        cornerHandoffTravel = 0;
        railEscape = 0;
        lastRailNx = bx;
        lastRailNy = by;
        hasLastRail = true;
        lCornerPeelLeft = Math.max(lCornerPeelLeft, 2.6);
        rememberFree(qx, qy);
        return [qx, qy];
      }
    }
    return null;
  }

  /** Короткий фасад у длинной стены: знак ОТ угла + railEscape. */
  function applyShortLEscape(px, py, slide) {
    if (!slide || !isWallPoly(slide.poly)) return slide;
    if ((slide.edge?.edgeLen ?? 0) >= 1.35) return slide;
    const corner = internalCornerWallNear(px, py, slide);
    if (!corner || corner.edge.edgeLen <= (slide.edge?.edgeLen ?? 0) + 0.5) return slide;
    const towardPerp = slide.tx * corner.nx + slide.ty * corner.ny;
    const away = towardPerp >= 0 ? -1 : 1;
    slide.sign = away;
    railEscape = away;
    railPreferSign = away;
    railPreferTravel = 0;
    lastAlongSign = away;
    return slide;
  }

  function internalCornerWallNear(px, py, glide) {
    if (!glide || !isWallPoly(glide.poly)) return null;
    let best = null;
    let bestScore = -Infinity;
    for (const c of faceCandidates(px, py, {
      wallsOnly: true, pdMin: 0.02, pdMax: GAP_SLIDE + 0.35,
    })) {
      if (skip(c.poly)) continue;
      // тот же полигон L (две грани одного контура) — нельзя отбрасывать
      if (c.poly === glide.poly
        && Math.abs(c.tx * glide.tx + c.ty * glide.ty) > 0.85) continue;
      if (c.edge.edgeLen < 0.7) continue;
      if (Math.abs(c.nx * glide.nx + c.ny * glide.ny) > 0.4) continue;
      const turn = Math.abs(c.tx * glide.nx + c.ty * glide.ny);
      if (turn < 0.7) continue;
      // у подхода к L проекция часто за торцом длинной грани — не отбрасывать
      if (c.s < -0.85 || c.s > c.edge.edgeLen + 0.85) continue;
      const score = c.edge.edgeLen + turn * 2 - Math.abs(c.d - GAP_SLIDE) * 3;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  }

  /** Грань шкафа, в которую уже упёрлись. */
  function furnContactGlide(px, py, wx, wy) {
    let best = null;
    let bestScore = -Infinity;
    for (const c of faceCandidates(px, py, { pdMin: 0.01, pdMax: GAP_FURN_SLIDE + 0.14 })) {
      if (c.poly?.kind !== "furn-wall" || c.edge.edgeLen < 0.55) continue;
      const along = Math.abs(wx * c.tx + wy * c.ty);
      const score = along - Math.abs(c.d - GAP_FURN_SLIDE) * 2;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    if (!best) return null;
    const along = wx * best.tx + wy * best.ty;
    return {
      poly: best.poly,
      tx: best.tx,
      ty: best.ty,
      nx: best.nx,
      ny: best.ny,
      edge: best.edge,
      d: best.d,
      sign: along >= 0 ? 1 : -1,
    };
  }

  /**
   * Конец стены у шкафа: рельс стены упирается в корпус и дёргается.
   * Переходим на фасад, свободная сторона выбирается в railStepSign.
   * T-стык (стена в фасад): handoff даже без railWayBlocked — иначе soft
   * подпускает в GAP, а hard pushOut выкидывает назад (качели).
   */
  function handoffWallEndToFurn(px, py, wx, wy, glide) {
    if (!glide || !isWallPoly(glide.poly)) return glide;
    if (!(glide.edge?.nearVertex || glide.edge?.atVertex)) return glide;
    const along = wx * glide.tx + wy * glide.ty;
    const sign = Math.abs(along) > 1e-5 ? (along >= 0 ? 1 : -1) : (glide.sign || 1);
    const furn = furnContactGlide(px, py, wx, wy);
    if (!furn) return glide;
    const blockedAhead = railWayBlocked(px, py, glide, sign, 0.2);
    const nearFace = furn.d < GAP_FURN_SLIDE + 0.08;
    if (!blockedAhead && !nearFace) return glide;
    railPreferSign = 0;
    railPreferTravel = 0;
    railEscape = 0;
    return furn;
  }

  /**
   * Внутренний угол в коридор: торец текущей стены → длинная перпендикулярная
   * грань (касательная ≈ нормаль старого рельса). Иначе exit+freeWalk пинг-понгит.
   * Внешний угол шкафа: та же логика на соседнюю грань того же корпуса —
   * соскользнуть в проход за углом, а не стоп у nearVertex.
   */
  function handoffWallCornerToWall(px, py, wx, wy, glide) {
    const glideIsFurn = glide?.poly?.kind === "furn-wall";
    if (!glide || (!isWallPoly(glide.poly) && !glideIsFurn)) return glide;
    const alongEdge = glide.edge?.along ?? 0;
    const edgeLen = glide.edge?.edgeLen ?? 0;
    const sg = glide.sign || lastAlongSign || 1;
    const remain = sg >= 0
      ? Math.max(0, edgeLen - alongEdge)
      : Math.max(0, alongEdge);
    const distEnd = Math.min(alongEdge, Math.max(0, edgeLen - alongEdge));
    const cornerNear = !glideIsFurn
      && distEnd <= CORNER_ZONE + 0.12
      && !!internalCornerWallNear(px, py, glide);
    // шкаф: только торец ПО ХОДУ (remain). nearVertex на коротком фасаде
    // истинный по всей длине → handoff каждый кадр и лесенка вдоль корпуса.
    const nearEnd = glideIsFurn
      ? (remain <= Math.min(0.20, edgeLen * 0.32 + 0.04)
        || railEndedAhead(px, py, glide, sg)
        || railWayBlocked(px, py, glide, sg, 0.18))
      : (!!(glide.edge?.nearVertex || glide.edge?.atVertex)
        || remain <= CORNER_ZONE + 0.28
        || railEndedAhead(px, py, glide, sg)
        || railWayBlocked(px, py, glide, sg, 0.18)
        || cornerNear);
    if (!nearEnd) return glide;

    let best = null;
    let bestScore = -Infinity;
    // stub ~0.74 м у внешнего угла: раньше 0.85 отбрасывал handoff → crawl/peel
    const handoffPd = railWayBlocked(px, py, glide, sg, 0.22)
      ? GAP_SLIDE + 0.22
      : GAP_SLIDE + 0.08;
    for (const c of faceCandidates(px, py, {
      // стены: только wall; шкаф: фасады (в т.ч. соседняя грань корпуса)
      wallsOnly: !glideIsFurn, pdMin: 0.02, pdMax: handoffPd,
    })) {
      if (skip(c.poly)) continue;
      if (glideIsFurn && c.poly?.kind !== "furn-wall") continue;
      // L из одного контура: две перпендикулярные грани одного poly
      if (c.poly === glide.poly
        && Math.abs(c.tx * glide.tx + c.ty * glide.ty) > 0.85) continue;
      if (c.edge.edgeLen < 0.55) continue;
      // не соосное продолжение — нужен поворот
      if (Math.abs(c.nx * glide.nx + c.ny * glide.ny) > 0.45) continue;
      const turn = Math.abs(c.tx * glide.nx + c.ty * glide.ny);
      if (turn < 0.65) continue;
      if (c.s < -0.08 || c.s > c.edge.edgeLen + 0.08) continue;
      const intoNew = wx * c.nx + wy * c.ny;
      if (intoNew > 0.35) continue;
      // сразу после L-handoff не прыгать обратно на прежнюю грань
      if (cornerHandoffFrom && c.poly === cornerHandoffFrom && cornerHandoffTravel < 1.35) {
        continue;
      }
      // близость важнее длины: иначе 5 м стена перебивает метровый торец.
      // Свой корпус шкафа — бонус: внешний угол → соседняя грань в проход.
      const score = turn * 2 + Math.min(c.edge.edgeLen, 2.5)
        - Math.abs(c.d - GAP_SLIDE) * 12
        + (glideIsFurn && c.poly === glide.poly ? 4 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    if (!best) return glide;
    // с короткой грани не уходить на длинную заранее (d ещё большой).
    // В двойном GAP (настоящий угол) — можно, иначе ping-pong на торце.
    if (edgeLen < 1.35 && best.edge.edgeLen > edgeLen + 0.5
      && distEnd > CORNER_ZONE && best.d > GAP_SLIDE + 0.06) {
      return glide;
    }
    // короткая грань у L: всегда сначала уходим по короткой ОТ перпендикуляра.
    // Handoff на длинную даёт soft-блок и нулевой freeWalk escape.
    if (edgeLen < 1.35 && best.edge.edgeLen > edgeLen + 0.5) {
      const towardPerp = glide.tx * best.nx + glide.ty * best.ny;
      const awayOnShort = towardPerp >= 0 ? -1 : 1;
      railEscape = awayOnShort;
      railPreferSign = awayOnShort;
      railPreferTravel = 0;
      glide.sign = awayOnShort;
      lastAlongSign = awayOnShort;
      return glide;
    }
    // уходим от ближайшего торца новой грани (угол L), не по wish в карман
    const alongNew = Math.max(0, Math.min(best.edge.edgeLen, best.s));
    let useSign = alongNew <= best.edge.edgeLen - alongNew ? 1 : -1;
    const fromShortL = edgeLen < 1.35 && best.edge.edgeLen > edgeLen + 0.5;
    // длинная → перпендикуляр (stub/дверь/T): wish часто в карман L —
    // форсим сторону ОТ старой стены вдоль новой грани.
    // Шкаф снаружи: longToPerp иначе тянет назад по нормали — берём wish в проход.
    const longToPerp = !glideIsFurn
      && edgeLen >= 1.35
      && Math.abs(best.nx * glide.nx + best.ny * glide.ny) < 0.45;
    const awayOnNew = (best.tx * glide.nx + best.ty * glide.ny) >= 0 ? 1 : -1;
    if (longToPerp) {
      useSign = awayOnNew;
    } else if (!fromShortL) {
      // wish / soft-block — только вне L с короткой: иначе снова в торец
      const wishAlong = wx * best.tx + wy * best.ty;
      if (Math.abs(wishAlong) > 0.2) {
        const wSign = wishAlong >= 0 ? 1 : -1;
        const trial = {
          poly: best.poly, tx: best.tx, ty: best.ty,
          nx: best.nx, ny: best.ny, edge: best.edge, d: best.d, sign: wSign,
        };
        if (!railWayBlocked(px, py, trial, wSign, 0.2)) useSign = wSign;
      }
      const trial = {
        poly: best.poly, tx: best.tx, ty: best.ty,
        nx: best.nx, ny: best.ny, edge: best.edge, d: best.d, sign: useSign,
      };
      if (railWayBlocked(px, py, trial, useSign, 0.2)
        && !railWayBlocked(px, py, trial, -useSign, 0.2)) {
        useSign = -useSign;
      }
    }
    const slide = {
      poly: best.poly,
      tx: best.tx,
      ty: best.ty,
      nx: best.nx,
      ny: best.ny,
      edge: best.edge,
      d: best.d,
      sign: useSign,
    };
    cornerHandoffFrom = glide.poly;
    cornerHandoffTravel = 0;
    railPreferSign = useSign;
    railPreferTravel = 0;
    // держим сторону поворота: иначе wish снова смотрит в L и кадр прыгает назад
    railEscape = useSign;
    rememberRail(slide);
    return slide;
  }

  /**
   * Угол шкафа, за которым по wish сразу пусто (проём).
   * Шаг 2.5 см упирается в зазор вершины, хотя на 20–30 см впереди свободно.
   * Корпус и стены не прорезаем — только зазор угла.
   */
  function furnCornerOpening(px, py, wx, wy) {
    const wlen = Math.hypot(wx, wy);
    if (wlen < 1e-8) return null;
    const ux = wx / wlen;
    const uy = wy / wlen;
    let atCorner = false;
    let edgeTx = 0;
    let edgeTy = 0;
    let towardEnd = 0;
    for (const poly of colliders) {
      if (skip(poly) || poly.kind !== "furn-wall") continue;
      const edge = closestEdge(px, py, poly);
      if (edge.d > GAP_FURN_SLIDE + 0.08) continue;
      const endD = edge.edgeLen
        ? Math.min(edge.along, Math.max(0, edge.edgeLen - edge.along))
        : Infinity;
      if (edge.nearVertex || edge.atVertex || endD < CORNER_ZONE) {
        atCorner = true;
        const el = Math.hypot(edge.tx, edge.ty) || 1;
        edgeTx = edge.tx / el;
        edgeTy = edge.ty / el;
        // к ближайшему торцу грани — обойти угол в проход
        towardEnd = (edge.along <= (edge.edgeLen - edge.along)) ? -1 : 1;
        break;
      }
    }
    if (!atCorner) return null;
    const throughSolid = (qx, qy) => {
      const dx = qx - px;
      const dy = qy - py;
      const len = Math.hypot(dx, dy);
      const n = Math.max(2, Math.ceil(len / 0.04));
      for (let i = 1; i < n; i++) {
        const x = px + dx * (i / n);
        const y = py + dy * (i / n);
        for (const poly of colliders) {
          if (skip(poly)) continue;
          if (pointInPoly(x, y, poly)) return true;
          if (isWallPoly(poly) && wallBlocksPoint(x, y, poly, GAP_MIN)) return true;
        }
      }
      return false;
    };
    // wish прямо / вдоль грани к торцу / диагональ за угол (wish в soft у вершины)
    const dirs = [
      [ux, uy],
      [edgeTx * towardEnd, edgeTy * towardEnd],
      [edgeTx * towardEnd * 0.7 + ux * 0.5, edgeTy * towardEnd * 0.7 + uy * 0.5],
      [edgeTx * towardEnd * 0.45 + ux * 0.85, edgeTy * towardEnd * 0.45 + uy * 0.85],
      [-edgeTx * towardEnd * 0.5 + ux, -edgeTy * towardEnd * 0.5 + uy],
    ];
    for (const [dx, dy] of dirs) {
      const dl = Math.hypot(dx, dy);
      if (dl < 1e-6) continue;
      const vx = dx / dl;
      const vy = dy / dl;
      for (const dist of [0.18, 0.24, 0.30, 0.36, 0.45]) {
        const qx = px + vx * dist;
        const qy = py + vy * dist;
        if (blocked(qx, qy) || insideAnyWall(qx, qy)) continue;
        if (throughSolid(qx, qy)) continue;
        return [qx, qy, dist];
      }
    }
    return null;
  }

  function freeStepOk(px, py, qx, qy) {
    // Только маска: старый segmentCrossesSolid/pointInPoly по шкафам давал
    // другую проходимость, чем mask.move (кухня и т.п.).
    if (blocked(qx, qy)) return false;
    return segmentClearMask(px, py, qx, qy);
  }

  /**
   * Впереди по рельсу длинный фасад шкафа (стык C). Смотрим до ~1 м —
   * coplanarFaceAhead на 0.22 м не видит шкаф, пока remain стены ~0.4 м.
   */
  function furnFaceAheadAlongRail(px, py) {
    if (!hasLastRail) return false;
    const ax = lastRailTx * (lastAlongSign || 1);
    const ay = lastRailTy * (lastAlongSign || 1);
    for (const dist of [0.25, 0.45, 0.7, 1.0]) {
      const qx = px + ax * dist;
      const qy = py + ay * dist;
      for (const c of faceCandidates(qx, qy, {
        pdMin: 0.01, pdMax: GAP_SLIDE + 0.14,
      })) {
        if (c.poly?.kind !== "furn-wall") continue;
        if (c.edge.edgeLen < 0.7) continue;
        if (c.nx * lastRailNx + c.ny * lastRailNy < 0.85) continue;
        if (Math.abs(c.tx * lastRailTx + c.ty * lastRailTy) < 0.85) continue;
        if (c.s < -0.15 || c.s > c.edge.edgeLen + 0.15) continue;
        return true;
      }
    }
    return false;
  }

  /** Торец в коридор, а не стык стена→шкаф (C) / продолжение грани. */
  function allowCorridorPeel(px, py) {
    if (!hasLastRail) return false;
    if (slidingFurnContinuation(px, py)) return false;
    if (furnFaceAheadAlongRail(px, py)) return false;
    const ax = lastRailTx * (lastAlongSign || 1);
    const ay = lastRailTy * (lastAlongSign || 1);
    if (coplanarFaceAhead(px, py, ax, ay)) return false;
    return true;
  }

  /**
   * Peel по нормали ведёт в узкий коридор (стены с боков), а не в открытую
   * гостиную через дверь (P1).
   */
  /**
   * Сколько боковых длинных стен (⊥ lastRail n) у точки.
   * minEdge≥1.5 отсекает короткие косяки двери (P1).
   */
  function countSideWalls(px, py, minEdge = 1.5) {
    let sideHits = 0;
    for (const side of [-1, 1]) {
      const sx = px + lastRailTx * side * 0.55;
      const sy = py + lastRailTy * side * 0.55;
      for (const c of faceCandidates(sx, sy, {
        wallsOnly: true, pdMin: 0.02, pdMax: 0.7,
      })) {
        if (c.edge.edgeLen < minEdge) continue;
        if (Math.abs(c.nx * lastRailNx + c.ny * lastRailNy) > 0.55) continue;
        sideHits += 1;
        break;
      }
    }
    return sideHits;
  }

  /**
   * Peel по нормали ведёт в узкий коридор, а не во двор (SE) и не в
   * просторную комнату через дверь (P1).
   * Двор: боковые фасады крыла видны, но впереди по +n открыто далеко.
   * Коридор: впереди по +n вскоре противоположная стена (~1.3–2.2 м).
   */
  function peelTargetIsCorridor(px, py) {
    for (const dist of [1.0, 0.75]) {
      const qx = px + lastRailNx * dist;
      const qy = py + lastRailNy * dist;
      if (!freeStepOk(px, py, qx, qy)) continue;
      if (countSideWalls(qx, qy, 1.5) < 2) continue;
      let opposite = false;
      for (const ahead of [1.35, 1.75, 2.25]) {
        const ax = px + lastRailNx * ahead;
        const ay = py + lastRailNy * ahead;
        if (!freeStepOk(px, py, ax, ay)) {
          opposite = true;
          break;
        }
      }
      if (opposite) return true;
    }
    return false;
  }

  /**
   * Правила peel/скольжения (кратко, чтобы не ломать рабочие кейсы):
   * 1) Упор в длинную грань → slide вдоль (beginSlideMode / railStepSign).
   * 2) Внешний угол двора (SE K/P2/S) → wrap/handoff на соседнюю грань,
   *    НЕ forceCorridorPeel (двор ≠ коридор).
   * 3) forceCorridorPeel только: гостиная → узкий коридор за торцом
   *    (wish в стену, remain у торца, peelTargetIsCorridor, не стык шкафа C,
   *    не вдоль коридора J, не дверь P1).
   * 4) Стык стена→шкаф C: slidingFurnContinuation / furnFaceAhead — держим рельс.
   */
  function shouldForceCorridorPeel(px, py, wx, wy) {
    if (!allowCorridorPeel(px, py)) return false;
    const intoR = -(wx * lastRailNx + wy * lastRailNy);
    if (intoR < 0.35) return false;
    if (!freeStepOk(px, py, px + lastRailNx * 0.3, py + lastRailNy * 0.3)) {
      return false;
    }
    // вдоль коридора (J): wish почти по касательной — не peel через торец
    const alongWish = wx * lastRailTx + wy * lastRailTy;
    if (Math.abs(alongWish) > 0.55) return false;
    // только у торца длинной грани
    if (lastRailRemain() > CORNER_ZONE + 0.22) return false;
    return peelTargetIsCorridor(px, py);
  }

  /** Один шаг peel в коридор (нормаль lastRail). Wish игнорируется. */
  function tryCorridorPeelStep(px, py) {
    if (!forceCorridorPeel || !hasLastRail || corridorPeelThisFrame) return null;
    if (cornerPeelLeft < 1e-6) cornerPeelLeft = 1.05;
    if (cornerPeelLeft <= 0.05) {
      cornerPeelLeft = 0;
      forceCorridorPeel = false;
      return null;
    }
    // стык шкафа мог появиться после commit — не уводить на север
    if (!allowCorridorPeel(px, py)) {
      forceCorridorPeel = false;
      cornerPeelLeft = 0;
      return null;
    }
    const peelBudget = Math.max(0.28, Math.min(0.4, cornerPeelLeft));
    for (const dist of [peelBudget, 0.32, 0.24, 0.18]) {
      const qx = px + lastRailNx * dist;
      const qy = py + lastRailNy * dist;
      if (!freeStepOk(px, py, qx, qy)) continue;
      rememberFree(qx, qy);
      cornerPeelLeft = Math.max(0, cornerPeelLeft - dist);
      corridorPeelThisFrame = true;
      if (cornerPeelLeft <= 0.05) {
        cornerPeelLeft = 0;
        forceCorridorPeel = false;
      }
      return [qx, qy];
    }
    return null;
  }

  /** Дожать кадр свободным ходом (после сброса рельса на проёме). */
  function freeWalk(px, py, fdx, fdy) {
    // внутренний L: peel по биссектрисе, пока не отойдём от кармана
    if (lCornerPeelLeft > 0.05 && hasLastRail) {
      // не больше ~кадра за вызов — иначе 1.2 м за раз и wish снова в угол
      const step = Math.min(lCornerPeelLeft, 0.4);
      const qx = px + lastRailNx * step;
      const qy = py + lastRailNy * step;
      if (freeStepOk(px, py, qx, qy)) {
        lCornerPeelLeft -= step;
        rememberFree(qx, qy);
        return [qx, qy];
      }
      lCornerPeelLeft = 0;
    }
    // торец → коридор: peel ДО wish. Иначе после 1–2 шагов на север
    // wish на юг свободен и уносит мимо угла обратно в комнату.
    if (forceCorridorPeel && hasLastRail && cornerPeelLeft > 0.05) {
      if (!allowCorridorPeel(px, py)) {
        forceCorridorPeel = false;
        cornerPeelLeft = 0;
      } else {
        const peeled = tryCorridorPeelStep(px, py);
        if (peeled) return peeled;
        // уже peel в этом кадре или north blocked — не wish мимо торца
        return [px, py];
      }
    }
    let remX = fdx;
    let remY = fdy;
    let usedCornerOpen = false;
    for (let guard = 0; guard < 8; guard++) {
      const fdist = Math.hypot(remX, remY);
      if (fdist < 1e-9) break;
      const fwx = remX / fdist;
      const fwy = remY / fdist;
      const steps = Math.max(1, Math.ceil(fdist / 0.025));
      const sx = remX / steps;
      const sy = remY / steps;
      let opened = false;
      for (let i = 0; i < steps; i++) {
        rememberFree(px, py);
        [px, py] = extractFromInside(px, py);
        const nx = px + sx;
        const ny = py + sy;
        if (freeStepOk(px, py, nx, ny)) {
          px = nx;
          py = ny;
          rememberFree(px, py);
          remX = sx * (steps - i - 1);
          remY = sy * (steps - i - 1);
          continue;
        }
        // soft-карман у грани (дверь/торец): сначала вытолкнуть, иначе
        // pickSlide ползёт по 2–3 см и кадр «стоит».
        if (blockedSoft(px, py) && !activeSlide && hasLastRail) {
          const [ox0, oy0] = [px, py];
          [px, py] = pushOut(px, py);
          for (const d of [0.12, 0.2, 0.28]) {
            const qx = px + lastRailNx * d;
            const qy = py + lastRailNy * d;
            if (!insideAnyWall(qx, qy) && !blocked(qx, qy)) {
              px = qx;
              py = qy;
              if (!blockedSoft(px, py)) break;
            }
          }
          if (Math.hypot(px - ox0, py - oy0) > 1e-5) {
            rememberFree(px, py);
            if (freeStepOk(px, py, px + sx, py + sy)) {
              px += sx;
              py += sy;
              rememberFree(px, py);
              remX = sx * (steps - i - 1);
              remY = sy * (steps - i - 1);
              continue;
            }
          }
        }
        // Упор обрабатывает только beginSlideMode (реальный контакт с гранью).
        // Никакой проекции на запомненную/продлённую рельсу здесь: она сносила
        // ход влево/вправо у дверей и не давала режиму включиться по упору.
        activeSlide = beginSlideMode(px, py, fwx, fwy);
        if (!activeSlide) {
          const stepLen = Math.hypot(sx, sy) || 0.025;
          // внешний угол: beginSlide отказал (торец/nearVertex) — обойти, не
          // ползти pickSlide по мёртвой грани (~0.10/кадр)
          const wrap = tryCornerWrapStep(
            px, py, fwx, fwy, Math.max(stepLen, 0.28),
          );
          if (wrap) {
            px = wrap[0];
            py = wrap[1];
            rememberFree(px, py);
            remX = sx * (steps - i - 1);
            remY = sy * (steps - i - 1);
            continue;
          }
          const hardCands = slideCandidates(px, py, sx, sy, false, null, false);
          const hard = pickSlide(px, py, sx, sy, hardCands, null, false);
          if (hard) {
            const movedLen = Math.hypot(hard[0] - px, hard[1] - py);
            // после реального рельса — отсечь микроползти у внешнего угла;
            // до первого рельса микросдвиг нужен, иначе стоп у короткого простенка
            const minAccept = hasLastRail
              ? Math.max(0.12, stepLen * 0.45)
              : stepLen * 0.35;
            if (movedLen >= minAccept) {
              px = hard[0];
              py = hard[1];
              rememberFree(px, py);
            }
          } else if (!usedCornerOpen) {
            const open = furnCornerOpening(px, py, fwx, fwy);
            if (open) {
              usedCornerOpen = true;
              px = open[0];
              py = open[1];
              rememberFree(px, py);
            }
          }
          remX = sx * (steps - i - 1);
          remY = sy * (steps - i - 1);
          continue;
        }
        {
          const [sxr, syr] = snapToRail(px, py, activeSlide);
          px = sxr;
          py = syr;
        }
        activeSlide = handoffWallEndToFurn(px, py, fwx, fwy, activeSlide);
        activeSlide = handoffWallCornerToWall(px, py, fwx, fwy, activeSlide);
        const rest = steps - i;
        let along = (sx * rest) * activeSlide.tx + (sy * rest) * activeSlide.ty;
        along = boostAlongIntoWall(px, py, activeSlide, along, sx * rest, sy * rest);
        // L-handoff: форсируем ход от угла, не wish в карман
        if (cornerHandoffFrom && railEscape && (activeSlide.edge?.edgeLen ?? 0) > 1.5) {
          along = railEscape * Math.max(Math.abs(along), Math.hypot(sx * rest, sy * rest) * 0.9);
        }
        if (Math.abs(along) <= 1e-8) {
          const sg = activeSlide.sign || lastAlongSign || 1;
          const nearEnd = !!(activeSlide.edge?.nearVertex || activeSlide.edge?.atVertex)
            || railEndedAhead(px, py, activeSlide, sg);
          if (nearEnd && (canEnterOpening(px, py, fwx, fwy, activeSlide)
            || largeOpeningOnRail(px, py, activeSlide, sg, fwx, fwy)
            || railEndedAhead(px, py, activeSlide, sg))) {
            activeSlide = null;
            if (cornerHandoffFrom && railEscape && hasLastRail) {
              const step = Math.hypot(sx * rest, sy * rest) || 0.3;
              remX = lastRailTx * railEscape * step;
              remY = lastRailTy * railEscape * step;
            } else {
              const [pxw, pyw] = railExitWish(
                px, py, sx * rest, sy * rest, fwx, fwy,
              );
              remX = pxw;
              remY = pyw;
            }
            opened = true;
            break;
          }
        }
        if (Math.abs(along) > 1e-8) {
          const aSteps = Math.max(1, Math.ceil(Math.abs(along) / 0.025));
          const stepSign = railStepSign(px, py, activeSlide, along);
          activeSlide.sign = stepSign;
          lastAlongSign = stepSign;
          const aStep = stepSign * Math.abs(along) / aSteps;
          for (let j = 0; j < aSteps; j++) {
            const sgPre = activeSlide.sign;
            const nearPre = !!(activeSlide.edge?.nearVertex || activeSlide.edge?.atVertex)
              || railEndedAhead(px, py, activeSlide, sgPre);
            if (nearPre && !hasRailSupport(
              px + activeSlide.tx * sgPre * 0.3,
              py + activeSlide.ty * sgPre * 0.3,
              activeSlide,
            )) {
              activeSlide = null;
              const rem = (aSteps - j) / aSteps;
              const [pxw, pyw] = railExitWish(
                px, py, sx * rest * Math.max(0.35, rem), sy * rest * Math.max(0.35, rem),
                fwx, fwy,
              );
              remX = pxw;
              remY = pyw;
              opened = true;
              break;
            }
            // Сначала шаг по рельсе: проверка «проём» до шага срабатывала за
            // 0,4 м до конца сегмента и зацикливала включение/сброс без хода.
            // Выход в проём — ниже, только когда шаг по рельсе не удался.
            const moved = tryRailStep(px, py, activeSlide, aStep);
            if (!moved) {
              rememberRail(activeSlide);
              const sg0 = activeSlide.sign;
              const ended0 = railEndedAhead(px, py, activeSlide, sg0)
                || !!(activeSlide.edge?.nearVertex || activeSlide.edge?.atVertex);
              // Щель стена–шкаф: не стопорить на торце, сразу в свободный ход.
              if (ended0 && furnFaceMeetsGap(activeSlide)) {
                activeSlide = null;
                const rem = (aSteps - j) / aSteps;
                const [pxw, pyw] = railExitWish(
                  px, py, sx * rest * rem, sy * rest * rem, fwx, fwy,
                );
                remX = pxw;
                remY = pyw;
                opened = true;
                break;
              }
              if (ended0) {
                const [cx, cy, coasted] = coastPastRailEnd(px, py, activeSlide, sg0);
                if (coasted > 1e-5) {
                  px = cx;
                  py = cy;
                  rememberFree(px, py);
                  if ((activeSlide.coastLeft ?? 0) <= 1e-5) {
                    activeSlide = null;
                    const rem = (aSteps - j) / aSteps;
                    const [pxw, pyw] = railExitWish(
                      px, py, sx * rest * rem, sy * rest * rem, fwx, fwy,
                    );
                    remX = pxw;
                    remY = pyw;
                    opened = true;
                    break;
                  }
                  continue;
                }
              }
              if (canEnterOpening(px, py, fwx, fwy, activeSlide)
                || ended0
                || largeOpeningOnRail(px, py, activeSlide, sg0, fwx, fwy)) {
                activeSlide = null;
                const rem = (aSteps - j) / aSteps;
                const [pxw, pyw] = railExitWish(
                  px, py, sx * rest * rem, sy * rest * rem, fwx, fwy,
                );
                remX = pxw;
                remY = pyw;
                opened = true;
                break;
              }
              if (largeBlockOnRail(
                px, py,
                px + activeSlide.tx * aStep,
                py + activeSlide.ty * aStep,
                activeSlide,
              )) {
                activeSlide = null;
              }
              remX = 0;
              remY = 0;
              break;
            }
            px = moved[0];
            py = moved[1];
            if (activeSlide.sign === railPreferSign) railPreferTravel += Math.abs(aStep);
            if (cornerHandoffFrom) cornerHandoffTravel += Math.abs(aStep);
            rememberFree(px, py);
            // торец / внешний угол: впереди по рельсу тупик — сразу в проём,
            // не жевать кадр микросдвигами 0.02 (ощущение «цепляет»)
            {
              const sg = activeSlide.sign;
              const nearEnd = !!(activeSlide.edge?.nearVertex || activeSlide.edge?.atVertex)
                || railEndedAhead(px, py, activeSlide, sg);
              if (nearEnd && railWayBlocked(px, py, activeSlide, sg, 0.14)
                && (canEnterOpening(px, py, fwx, fwy, activeSlide)
                  || largeOpeningOnRail(px, py, activeSlide, sg, fwx, fwy)
                  || railEndedAhead(px, py, activeSlide, sg))) {
                activeSlide = null;
                const rem = (aSteps - j - 1) / aSteps;
                const [pxw, pyw] = railExitWish(
                  px, py, sx * rest * Math.max(0.35, rem), sy * rest * Math.max(0.35, rem),
                  fwx, fwy,
                );
                remX = pxw;
                remY = pyw;
                opened = true;
                break;
              }
            }
            remX = sx * rest * ((aSteps - j - 1) / aSteps);
            remY = sy * rest * ((aSteps - j - 1) / aSteps);
          }
        } else {
          remX = 0;
          remY = 0;
        }
        if (opened) break;
        break;
      }
      if (!opened) break;
    }
    const [ox, oy] = [px, py];
    [px, py] = activeSlide ? pushOutRail(px, py, activeSlide) : pushOut(px, py);
    if (Math.hypot(px - ox, py - oy) > 0.45 && hasLastFree) {
      px = lastFreeX;
      py = lastFreeY;
    }
    rememberFree(px, py);
    return [px, py];
  }

  /**
   * Ход кадра — растровая маска пола (tour-nav-mask): свободно / скольжение
   * по касательной / стоп. Рельсы и швы объектов больше не участвуют.
   */
  let lastMaskSlid = false;
  function cameraSdf(px, py) {
    const mask = activeNavMask();
    if (!mask) return 1;
    const [lx, ly] = worldToWalk(px, py);
    return mask.sampleSdf(lx, ly);
  }

  function cameraFree(px, py) {
    return cameraSdf(px, py) >= 0.108;
  }

  /**
   * Боковой ход у шкафа: маска на косяке за один шаг уводит камеру на несколько
   * сантиметров к стеклу, и отражение прыгает. Заранее ищем свободный пол
   * и подходим к нему коротким боковым шагом, без остановки и без скачка.
   */
  function strafeFollow(fromE, fromN, wishDx, wishDy, dt, allowLat) {
    const wishLen = Math.hypot(wishDx, wishDy);
    if (wishLen < 1e-6) return [fromE, fromN];
    const wx = wishDx / wishLen;
    const wy = wishDy / wishLen;
    const px = -wy;
    const py = wx;
    // Смотрим дальше одного кадра: иначе у косяка ход сначала встаёт, потом прыгает.
    const looks = [0.10, 0.18, 0.28, 0.40, 0.54, 0.72, 0.90, 1.10];
    let need = 0;
    let blockAt = 0;
    const sideFree = (look, ox, oy, far) => (
      cameraFree(fromE + ox, fromN + oy)
      && cameraFree(fromE + wx * look + ox, fromN + wy * look + oy)
      && (!far || cameraFree(fromE + wx * (look + 0.36) + ox, fromN + wy * (look + 0.36) + oy))
    );
    for (const look of looks) {
      if (cameraFree(fromE + wx * look, fromN + wy * look)) continue;
      let found = false;
      let lookNeed = 0;
      // Сначала ищем сторону, где ход вдоль шкафа продолжается.
      // Короткий сдвиг от зеркала у косяка тоже свободен, но дальше упирается
      // в стену напротив, и боковой ход встаёт.
      for (const far of [true, false]) {
        for (let off = 0.01; off <= 0.70; off += 0.01) {
          for (const side of [1, -1]) {
            const ox = px * off * side;
            const oy = py * off * side;
            if (sideFree(look, ox, oy, far)) {
              lookNeed = off * side;
              found = true;
              break;
            }
          }
          if (found) break;
        }
        if (found) break;
      }
      if (!found) {
        let along = 0;
        for (let t = wishLen; t >= 0.003; t -= 0.003) {
          if (cameraFree(fromE + wx * t, fromN + wy * t)) {
            along = t;
            break;
          }
        }
        strafeAlongCap = along;
        return [fromE + wx * along, fromN + wy * along];
      }
      // Берём самый тесный сдвиг на всём взгляде вперёд, не первый маленький.
      // Иначе у косяка сдвиг сначала мелкий, потом скачет, и ход встаёт.
      if (blockAt <= 1e-4) blockAt = look;
      if (Math.abs(lookNeed) > Math.abs(need)) need = lookNeed;
    }
    // Сдвиг считаем по оставшемуся пути до косяка. Медленный сдвиг не успевает
    // выйти на свободный пол, ход встаёт, и стопы волочатся, а в зеркале это рывок.
    let lat = 0;
    if (allowLat && blockAt > 1e-4) {
      const frames = Math.max(1, blockAt / Math.max(wishLen, 0.012));
      const wantLat = need / frames;
      const latCap = Math.min(0.016, Math.max(0.008, Math.abs(wantLat)));
      const want = Math.max(-latCap, Math.min(latCap, need));
      // Сдвиг набираем постепенно. Скачок с 8 мм на 2 см за кадр в зеркале читается дрожью.
      const rise = Math.abs(want) + 1e-6 < Math.abs(strafeLat) ? 0.008 : 0.005;
      if (want > strafeLat) strafeLat = Math.min(want, strafeLat + rise);
      else strafeLat = Math.max(want, strafeLat - rise);
      lat = strafeLat;
    } else if (!allowLat || blockAt <= 1e-4) {
      strafeLat *= 0.5;
      if (Math.abs(strafeLat) < 0.001) strafeLat = 0;
      lat = allowLat ? strafeLat : 0;
    }
    const freeAlong = (shift) => {
      let best = 0;
      for (let t = wishLen; t >= 0.003; t -= 0.003) {
        if (cameraFree(fromE + wx * t + px * shift, fromN + wy * t + py * shift)) {
          best = t;
          break;
        }
      }
      return best;
    };
    let along = freeAlong(lat);
    // Если вдоль почти не пускает, чуть сильнее уходим на свободный пол.
    // Скачок сразу на два сантиметра в зеркале читается рывком.
    if (allowLat && blockAt > 1e-4 && along < wishLen * 0.72) {
      const wider = Math.max(lat - 0.006, Math.min(lat + 0.006, need));
      const capped = Math.max(-0.018, Math.min(0.018, wider));
      const widerAlong = freeAlong(capped);
      if (widerAlong > along + 0.004) {
        lat = capped;
        along = widerAlong;
        strafeLat = lat;
      }
    }
    // Боком без хода вдоль не шагать: чистый сдвиг к стеклу в зеркале читается рывком.
    if (along < 0.004 && allowLat && Math.abs(need) > 1e-4) {
      const side = Math.sign(need);
      for (let t = Math.min(0.008, Math.abs(need)); t >= 0.004; t -= 0.002) {
        const shiftedAlong = freeAlong(side * t);
        if (shiftedAlong >= 0.006) {
          lat = side * t;
          along = shiftedAlong;
          break;
        }
      }
    }
    strafeAlongCap = along;
    const nx = fromE + wx * along + px * lat;
    const ny = fromN + wy * along + py * lat;
    if (!cameraFree(nx, ny)) return [fromE, fromN];
    return [nx, ny];
  }

  function slide(px, py, dx, dy) {
    corridorPeelThisFrame = false;
    activeSlide = null;
    const mask = activeNavMask();
    const [lx, ly] = worldToWalk(px, py);
    const [dlx, dly] = worldDeltaToWalk(dx, dy);
    const r = mask.move(lx, ly, dlx, dly);
    lastMaskSlid = !!r.slid;
    const [ex, ny] = toWorld(r.x, r.y);
    rememberFree(ex, ny);
    return [ex, ny];
  }

  const BODY_SAMPLES = [
    [0, 0.28, 0.22],
    [0.22, 0.22, 0.12],
    [-0.22, 0.22, 0.12],
    [0.26, 0.30, 0.12],
    [-0.26, 0.30, 0.12],
    [0.18, 0.40, 0.12],
    [-0.18, 0.40, 0.12],
    [0, 0.42, 0.12],
    // Куртка в стойке уходит до ~30 см за корень, корень на 28 см за камерой.
    [0, 0.56, 0.10],
  ];

  // Проход уже тела (стена и остров кухни ~0.69 м): камеру маска пускает, а запас плеч
  // нигде не набрать. Нехватку прощаем, иначе ход встаёт у входа в проход.
  const BODY_SLACK_MAX = 0.12;
  let bodySlack = 0;

  /** На сколько проход уже тела: лучший запас при сдвиге камеры поперёк взгляда. */
  function passSlack(px, py) {
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const sx = Math.cos(yaw);
    const sz = -Math.sin(yaw);
    const mask = activeNavMask();
    let best = -Infinity;
    for (let o = -0.30; o <= 0.3001; o += 0.03) {
      const cx = px + sx * o;
      const cy = py + sz * o;
      if (cameraSdfAt(cx, cy) < 0.10) continue;
      let m = Infinity;
      for (const [side, back, want] of BODY_SAMPLES) {
        const [lx, ly] = worldToWalk(cx - fx * back + sx * side, cy - fz * back + sz * side);
        const v = mask.sampleSdf(lx, ly) - want;
        if (v >= 0 || v >= m) continue;
        const [glx, gly] = mask.sampleGrad(lx, ly);
        const gx = glx * bx + gly * by;
        const gy = glx * bz + gly * bw;
        const gl = Math.hypot(gx, gy);
        // Стена спереди или за спиной — не теснота прохода: спину в неё не пускаем.
        if (gl < 1e-5 || Math.abs(gx * sx + gy * sz) < 0.5 * gl) continue;
        m = v;
      }
      best = Math.max(best, m);
      if (best >= 0) return 0;
    }
    if (best === -Infinity) return 0;
    // Сантиметр сверху: иначе миллиметровый уход от середины щели будит отвод, и камера прыгает вбок.
    return Math.min(BODY_SLACK_MAX, -best + 0.01);
  }

  /** Запас тела и направление наружу. Глубокая точка у угла даёт шумный градиент — её не берём. */
  function bodyPush(px, py) {
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const sx = Math.cos(yaw);
    const sz = -Math.sin(yaw);
    const mask = activeNavMask();
    let margin = Infinity;
    const dirs = [];
    for (const [side, back, want] of BODY_SAMPLES) {
      const x = px - fx * back + sx * side;
      const y = py - fz * back + sz * side;
      const [lx, ly] = worldToWalk(x, y);
      const sdf = mask.sampleSdf(lx, ly);
      const m = sdf - want + bodySlack;
      if (m < margin) margin = m;
      if (m >= 0) continue;
      const [glx, gly] = mask.sampleGrad(lx, ly);
      const wx = glx * bx + gly * by;
      const wy = glx * bz + gly * bw;
      const gl = Math.hypot(wx, wy);
      if (gl < 0.2) continue;
      dirs.push([wx / gl, wy / gl]);
    }
    let gx = 0;
    let gy = 0;
    let bestGain = -Infinity;
    const probe = 0.03;
    for (const [dx, dy] of dirs) {
      let next = Infinity;
      for (const [side, back, want] of BODY_SAMPLES) {
        const x = px + dx * probe - fx * back + sx * side;
        const y = py + dy * probe - fz * back + sz * side;
        const [lx, ly] = worldToWalk(x, y);
        next = Math.min(next, mask.sampleSdf(lx, ly) - want + bodySlack);
      }
      const gain = next - margin;
      if (gain > bestGain) {
        bestGain = gain;
        gx = dx;
        gy = dy;
      }
    }
    if (!dirs.length && margin < 0) {
      const [lx, ly] = worldToWalk(px - fx * 0.28, py - fz * 0.28);
      const [glx, gly] = mask.sampleGrad(lx, ly);
      gx = glx * bx + gly * by;
      gy = glx * bz + gly * bw;
    }
    return { margin, gx, gy };
  }

  function cameraSdfAt(px, py) {
    const [lx, ly] = worldToWalk(px, py);
    return activeNavMask().sampleSdf(lx, ly);
  }

  function cameraGradAt(px, py) {
    const [lx, ly] = worldToWalk(px, py);
    const [gx, gy] = activeNavMask().sampleGrad(lx, ly);
    return [gx * bx + gy * by, gx * bz + gy * bw];
  }

  /** Софи стоит сзади камеры: корпус, плечи и ноги держать от стены вместе с камерой. */
  function keepBodyClear(px, py) {
    let x = px;
    let y = py;
    for (let i = 0; i < 10; i++) {
      const push = bodyPush(x, y);
      if (!(push.margin < 0)) break;
      const startM = push.margin;
      const cands = [];
      const plen = Math.hypot(push.gx, push.gy);
      if (plen > 1e-5) cands.push([push.gx / plen, push.gy / plen]);
      const [cgx, cgy] = cameraGradAt(x, y);
      const cgl = Math.hypot(cgx, cgy);
      // Если прямой выход упирает камеру в её стену, пробуем вдоль стены и наружу от камеры.
      if (cgl > 0.2) {
        const nx = cgx / cgl;
        const ny = cgy / cgl;
        cands.push([nx, ny], [-ny, nx], [ny, -nx]);
      }
      let best = null;
      // У стены короткий шаг иногда чуть ухудшает худшую точку, а через 20–40 см спина уже выходит.
      const steps = startM < -0.08
        ? [0.02, 0.04, 0.08, 0.16, 0.28, 0.40]
        : [Math.min(0.06, Math.max(0.012, -startM + 0.01))];
      for (const [dx, dy] of cands) {
        for (let step of steps) {
          let nx = x + dx * step;
          let ny = y + dy * step;
          while (step > 0.008 && cameraSdfAt(nx, ny) < 0.10) {
            step *= 0.5;
            nx = x + dx * step;
            ny = y + dy * step;
          }
          if (cameraSdfAt(nx, ny) < 0.10) continue;
          const m = bodyMargin(nx, ny);
          // Шаг, который запас тела не улучшает, не брать: иначе камера уходит не туда и ход встаёт.
          if (!(m > startM + 0.001)) continue;
          if (!best || m > best.m + 0.002 || (Math.abs(m - best.m) <= 0.002 && step < best.step)) {
            best = { x: nx, y: ny, m, step };
          }
        }
      }
      if (!best) break;
      x = best.x;
      y = best.y;
    }
    if (cameraSdfAt(x, y) < 0.10) return pushOut(x, y);
    return [x, y];
  }

  function rearClear(px, py) {
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const sx = Math.cos(yaw);
    const sz = -Math.sin(yaw);
    const mask = activeNavMask();
    for (const [side, back, want] of BODY_SAMPLES) {
      if (back < 0.40) continue;
      const x = px - fx * back + sx * side;
      const y = py - fz * back + sz * side;
      const [lx, ly] = worldToWalk(x, y);
      if (mask.sampleSdf(lx, ly) + bodySlack < Math.min(want, 0.10)) return false;
    }
    return true;
  }

  function bodyMargin(px, py, slack = bodySlack) {
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const sx = Math.cos(yaw);
    const sz = -Math.sin(yaw);
    const mask = activeNavMask();
    let margin = Infinity;
    for (const [side, back, want] of BODY_SAMPLES) {
      const x = px - fx * back + sx * side;
      const y = py - fz * back + sz * side;
      const [lx, ly] = worldToWalk(x, y);
      margin = Math.min(margin, mask.sampleSdf(lx, ly) - want);
    }
    return margin + slack;
  }

  /** Худшая точка тела и направление наружу, в свободу. */
  function worstBodyClear(px, py) {
    return bodyPush(px, py);
  }

  /**
   * У косяка нога подходит к шкафу раньше камеры.
   * Заранее чуть отводим ход от стены, иначе камера либо встаёт, либо прыгает вбок.
   */
  function easeBodyWish(px, py, dx, dy) {
    const worst = worstBodyClear(px, py);
    // Пока тело не зашло в запас, ход вдоль шкафа не отводим: иначе камера уезжает от зеркала и упирается.
    if (!(worst.margin < -0.01)) return [dx, dy];
    const gl = Math.hypot(worst.gx, worst.gy);
    if (gl < 1e-5) return [dx, dy];
    let ax = worst.gx / gl;
    let ay = worst.gy / gl;
    const wish = Math.hypot(dx, dy);
    if (wish > 1e-5) {
      // Назад против хода не отводить: иначе у косяка шаг туда-сюда и отражение дрожит.
      const back = ax * dx + ay * dy;
      if (back < 0) {
        ax -= (back * dx) / (wish * wish);
        ay -= (back * dy) / (wish * wish);
      }
    }
    const al = Math.hypot(ax, ay);
    if (al < 1e-4) return [dx, dy];
    const away = Math.min(0.012, Math.max(0.003, (0.07 - worst.margin) * 0.22));
    return [dx + (ax / al) * away, dy + (ay / al) * away];
  }

  /** Отвод камеры от шкафа: градиент ноги у косяка смотрит назад, и ход встаёт. */
  function nudgeCameraAway(px, py, cap) {
    const mask = activeNavMask();
    const [lx, ly] = worldToWalk(px, py);
    const [glx, gly] = mask.sampleGrad(lx, ly);
    const gx = glx * bx + gly * by;
    const gy = glx * bz + gly * bw;
    const gl = Math.hypot(gx, gy);
    if (gl < 1e-5) return [px, py];
    return pushOut(px + (gx / gl) * cap, py + (gy / gl) * cap);
  }

  /** Резкий поворот шага укорачиваем: полный уход вбок за кадр в зеркале — рывок. */
  function softenWalkTurn(fromX, fromY, toX, toY, wishX, wishY) {
    const dx = toX - fromX;
    const dy = toY - fromY;
    const len = Math.hypot(dx, dy);
    const prev = Math.hypot(lastWalkDx, lastWalkDy);
    const wish = Math.hypot(wishX, wishY);
    // Шаг поперёк хода у шкафа не длиннее пары сантиметров: иначе отражение прыгает.
    const strafeHeld = held.has("ArrowLeft") || held.has("KeyA") || held.has("ArrowRight") || held.has("KeyD");
    if (strafeHeld && wish > 1e-4 && len > 0.02) {
      const wx = wishX / wish;
      const wy = wishY / wish;
      const along = dx * wx + dy * wy;
      let px = dx - wx * along;
      let py = dy - wy * along;
      const perp = Math.hypot(px, py);
      if (perp > 0.018) {
        px *= 0.018 / perp;
        py *= 0.018 / perp;
        const capX = fromX + wx * Math.max(0, along) + px;
        const capY = fromY + wy * Math.max(0, along) + py;
        const [nx, ny] = slide(fromX, fromY, capX - fromX, capY - fromY);
        const rx = nx - fromX;
        const ry = ny - fromY;
        const rAlong = rx * wx + ry * wy;
        const rPerp = Math.hypot(rx - wx * rAlong, ry - wy * rAlong);
        // slide снова уводит вбок по углу — оставляем короткий шаг, иначе рывок.
        if (rPerp > 0.02) {
          const [sx, sy] = pushOut(capX, capY);
          const sdx = sx - fromX;
          const sdy = sy - fromY;
          const sAlong = sdx * wx + sdy * wy;
          const sPerp = Math.hypot(sdx - wx * sAlong, sdy - wy * sAlong);
          if (sPerp <= 0.025 && sAlong >= -1e-4) return [sx, sy];
          // Короткий шаг не прошёл — вдоль хода всё равно шагнуть, иначе камера встаёт и отражение дёргается.
          const step = Math.min(wish, 0.028);
          const [ax, ay] = slide(fromX, fromY, wx * step, wy * step);
          if (Math.hypot(ax - fromX, ay - fromY) > 0.002) return [ax, ay];
          // Маска ещё пускает ход по стене. Стоп на месте копит скорость, и следующий кадр прыгает.
          const slideLen = Math.hypot(dx, dy);
          if (slideLen > 0.002) {
            const keep = Math.min(0.018, slideLen);
            return [fromX + dx * (keep / slideLen), fromY + dy * (keep / slideLen)];
          }
          return [fromX, fromY];
        }
        return [nx, ny];
      }
    }
    // Короткий отвод от стены не трогаем: иначе ход у косяка снова упирается и встаёт.
    if (len < 0.025 || prev < 0.012) return [toX, toY];
    const dot = (dx * lastWalkDx + dy * lastWalkDy) / (len * prev);
    if (dot >= 0.78) return [toX, toY];
    const keep = Math.min(len, prev + 0.02);
    let sx = (lastWalkDx / prev) * keep;
    let sy = (lastWalkDy / prev) * keep;
    let ax = dx - sx;
    let ay = dy - sy;
    const add = Math.hypot(ax, ay);
    if (add > 0.012) {
      ax *= 0.012 / add;
      ay *= 0.012 / add;
    }
    const [nx, ny] = slide(fromX, fromY, sx + ax, sy + ay);
    return [nx, ny];
  }

  function settleBodyClear(slidE, slidN, dirX, dirY) {
    let [e, n] = keepBodyClear(slidE, slidN);
    let cx = e - slidE;
    let cy = n - slidN;
    const inside = bodyMargin(slidE, slidN);
    const clearDir = Math.hypot(dirX, dirY);
    // На ходу не откатывать шаг назад: у зеркала это рывок.
    // Если спина уже в стене, наружу всё же отводим, иначе корпус так и остаётся внутри.
    if (clearDir > 1e-5 && inside >= -0.02) {
      const back = (cx * dirX + cy * dirY) / clearDir;
      if (back < 0) {
        cx -= (back * dirX) / clearDir;
        cy -= (back * dirY) / clearDir;
      }
    }
    // Больше сантиметра за кадр у шкафа в зеркале читается рывком.
    // Если спина уже глубоко в стене, отвод длиннее: иначе после разворота корпус полсекунды торчит в стене.
    const strafeNow = held.has("KeyA") || held.has("KeyD") || held.has("ArrowLeft") || held.has("ArrowRight");
    const clearCap = inside < -0.08 ? (strafeNow ? 0.02 : 0.045) : 0.012;
    const clearLen = Math.hypot(cx, cy);
    if (clearLen > clearCap) {
      cx *= clearCap / clearLen;
      cy *= clearCap / clearLen;
    }
    return [slidE + cx, slidN + cy, Math.hypot(cx, cy)];
  }

  /** Камера может подойти к стене на 10 см, а спина Софи стоит на 28 см сзади. */
  function clipWishByBody(px, py, dx, dy) {
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return [dx, dy];
    const start = bodyMargin(px, py);
    const end = bodyMargin(px + dx, py + dy);
    // Свободный шаг не режем.
    if (end >= -0.004) return [dx, dy];
    // Вдоль стены запас почти не хуже — ход оставляем, камеру потом чуть отодвинем.
    if (end >= start - 0.006) return [dx, dy];
    // Плечо у шкафа может быть на сантиметр ближе запаса. Если спина ещё свободна,
    // боковой ход не обрываем: иначе у зеркала шаг встаёт.
    if (end >= -0.10 && rearClear(px + dx, py + dy)) return [dx, dy];
    const worst = worstBodyClear(px, py);
    const gl = Math.hypot(worst.gx, worst.gy);
    if (gl > 1e-5) {
      const into = (dx * worst.gx + dy * worst.gy) / gl;
      // Шаг не идёт в стену — оставляем ход вдоль неё.
      if (into > -0.002) return [dx, dy];
    }
    let lo = 0;
    let hi = 1;
    let best = 0;
    // Из свободного пола внутрь не пускаем. Если уже внутри — дальше внутрь тоже нет.
    const floor = start >= -0.004 ? -0.004 : start;
    for (let i = 0; i < 7; i++) {
      const t = (lo + hi) * 0.5;
      if (bodyMargin(px + dx * t, py + dy * t) >= floor) {
        best = t;
        lo = t;
      } else {
        hi = t;
      }
    }
    return [dx * best, dy * best];
  }

  function slideOnce(px, py, dx, dy) {
    rememberFree(px, py);
    [px, py] = extractFromInside(px, py);
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-9) {
      activeSlide = null;
      [px, py] = pushOut(px, py);
      rememberFree(px, py);
      return [px, py];
    }
    const wx = dx / dist;
    const wy = dy / dist;

    if (activeSlide) {
      activeSlide = refreshSlideMode(px, py, wx, wy);
      // refresh сбросил на проёме — не стоим, идём свободно
      if (!activeSlide) {
        // тот же угол в коридор, что и exitKind=opening: не отдать сырой wish
        // мимо торца. Стык стена–шкаф: coplanarFaceAhead к торцу видит шкаф.
        if (hasLastRail) {
          const intoR = -(wx * lastRailNx + wy * lastRailNy);
          const awayR = freeStepOk(
            px, py, px + lastRailNx * 0.3, py + lastRailNy * 0.3,
          );
          if (awayR && shouldForceCorridorPeel(px, py, wx, wy)) {
            forceCorridorPeel = true;
            cornerPeelLeft = Math.max(cornerPeelLeft, 1.2);
            const plen = Math.max(0.4, dist);
            return freeWalk(px, py, lastRailNx * plen, lastRailNy * plen);
          }
        }
        return freeWalk(px, py, dx, dy);
      }
    }

    // не в режиме: свободный ход; скольжение — только когда упёрлись.
    // После L-handoff оставшиеся chunk'и slide() не должны снова гнать wish в угол.
    if (!activeSlide) {
      if (cornerHandoffFrom && railEscape && hasLastRail && cornerHandoffTravel < 1.15) {
        const step = Math.hypot(dx, dy);
        const [nx, ny] = freeWalk(
          px, py,
          lastRailTx * railEscape * step,
          lastRailTy * railEscape * step,
        );
        cornerHandoffTravel += Math.hypot(nx - px, ny - py);
        return [nx, ny];
      }
      return freeWalk(px, py, dx, dy);
    }

    // Режим скольжения: скорость = проекция wish на рельс.
    // Знак (в том числе разворот от угла шкаф+стена) — после snap, в цикле шага.
    let along = dx * activeSlide.tx + dy * activeSlide.ty;
    const away = dx * activeSlide.nx + dy * activeSlide.ny;
    if (away > 0.25) {
      const peelAmt = Math.min(away, dist);
      const peelX = px + activeSlide.nx * peelAmt;
      const peelY = py + activeSlide.ny * peelAmt;
      if (freeStepOk(px, py, peelX, peelY)) {
        activeSlide = null;
        px = peelX;
        py = peelY;
        rememberFree(px, py);
        // проём/уход: остаток wish — свободный ход, не стоп
        const rem = Math.max(0, dist - peelAmt);
        return freeWalk(px, py, wx * rem, wy * rem);
      }
    }

    {
      const [sx, sy] = snapToRail(px, py, activeSlide);
      px = sx;
      py = sy;
    }
    activeSlide = handoffWallEndToFurn(px, py, wx, wy, activeSlide);
    activeSlide = handoffWallCornerToWall(px, py, wx, wy, activeSlide);
    along = dx * activeSlide.tx + dy * activeSlide.ty;
    along = boostAlongIntoWall(px, py, activeSlide, along, dx, dy);
    if (cornerHandoffFrom && railEscape && (activeSlide.edge?.edgeLen ?? 0) > 1.5) {
      along = railEscape * Math.max(Math.abs(along), dist * 0.9);
    }

    /** 'opening' — сброс рельса + freeWalk; 'block' — стоп всего; null — держим рельс */
    let exitKind = null;
    let remainFrac = 0;

    if (Math.abs(along) <= 1e-8) {
      const sg = activeSlide.sign || lastAlongSign || 1;
      const nearEnd = !!(activeSlide.edge?.nearVertex || activeSlide.edge?.atVertex)
        || railEndedAhead(px, py, activeSlide, sg);
      if (nearEnd && (canEnterOpening(px, py, wx, wy, activeSlide)
        || largeOpeningOnRail(px, py, activeSlide, sg, wx, wy)
        || railEndedAhead(px, py, activeSlide, sg))) {
        exitKind = "opening";
        remainFrac = 1;
        activeSlide = null;
      }
    }

    if (exitKind == null && Math.abs(along) > 1e-8) {
      const aSteps = Math.max(1, Math.ceil(Math.abs(along) / 0.025));
      const stepSign = railStepSign(px, py, activeSlide, along);
      activeSlide.sign = stepSign;
      lastAlongSign = stepSign;
      const aStep = stepSign * Math.abs(along) / aSteps;
      for (let j = 0; j < aSteps; j++) {
        rememberFree(px, py);
        const sg = activeSlide.sign;
        const nearPre = !!(activeSlide.edge?.nearVertex || activeSlide.edge?.atVertex)
          || railEndedAhead(px, py, activeSlide, sg);
        if (nearPre && !hasRailSupport(
          px + activeSlide.tx * sg * 0.3,
          py + activeSlide.ty * sg * 0.3,
          activeSlide,
        )) {
          exitKind = "opening";
          remainFrac = Math.max(0.35, (aSteps - j) / aSteps);
          activeSlide = null;
          break;
        }
        if (largeOpeningOnRail(px, py, activeSlide, sg, wx, wy)) {
          rememberRail(activeSlide);
          exitKind = "opening";
          remainFrac = (aSteps - j) / aSteps;
          activeSlide = null;
          break;
        }
        let moved = tryRailStep(px, py, activeSlide, aStep);
        // после L-handoff микрошаг ±2 см — не успех, иначе ping-pong у угла.
        // То же у stub впереди (длинная стена → короткий торец): crawl 0.02
        // не даёт handoff/обход в проход за углом.
        if (moved) {
          const md = Math.hypot(moved[0] - px, moved[1] - py);
          const stubAhead = md < 0.06
            && !cornerHandoffFrom
            && (activeSlide.edge?.edgeLen ?? 0) >= 1.35
            && !!internalCornerWallNear(px, py, activeSlide)
            && railWayBlocked(px, py, activeSlide, sg, 0.18);
          if (md < 0.06 && (cornerHandoffFrom || stubAhead)) {
            moved = null;
            if (!railEscape) {
              const ae = activeSlide.edge?.along ?? 0;
              const el = activeSlide.edge?.edgeLen ?? 1;
              railEscape = ae <= el - ae ? 1 : -1;
              railPreferSign = railEscape;
            }
          }
        }
        if (!moved) {
          // внутренний L-угол (часто задний ход): soft-блок перпендикуляра
          // не всегда виден в railWayBlocked — смотрим грань в GAP.
          const corner = internalCornerWallNear(px, py, activeSlide);
          if (corner || (cornerHandoffFrom && railEscape)) {
            // уже после L-handoff и микрошаг — сразу freeWalk вдоль escape
            if (cornerHandoffFrom && railEscape) {
              exitKind = "opening";
              remainFrac = Math.max(0.5, (aSteps - j) / aSteps);
              activeSlide = null;
              break;
            }
            // (1) уйти вдоль текущей стены от угла, если свободно.
            // Не против railEscape — иначе кадр ±1 см на торце.
            if (!railEscape && !railWayBlocked(px, py, activeSlide, -sg, 0.18)) {
              const aStepRev = -sg * Math.abs(along) / aSteps;
              moved = tryRailStep(px, py, activeSlide, aStepRev);
              if (moved) {
                activeSlide.sign = -sg;
                lastAlongSign = -sg;
                px = moved[0];
                py = moved[1];
                continue;
              }
            }
            // (2) handoff на перпендикуляр
            const wishAlong = wx * corner.tx + wy * corner.ty;
            let useSign = Math.abs(wishAlong) > 0.15
              ? (wishAlong >= 0 ? 1 : -1)
              : (corner.tx * activeSlide.nx + corner.ty * activeSlide.ny >= 0 ? 1 : -1);
            const slide = {
              poly: corner.poly,
              tx: corner.tx,
              ty: corner.ty,
              nx: corner.nx,
              ny: corner.ny,
              edge: corner.edge,
              d: corner.d,
              sign: useSign,
            };
            cornerHandoffFrom = activeSlide.poly;
            cornerHandoffTravel = 0;
            railPreferSign = useSign;
            railPreferTravel = 0;
            railEscape = useSign;
            rememberRail(slide);
            activeSlide = slide;
            const aStep2 = useSign * Math.max(0.22, Math.abs(along) / aSteps);
            moved = tryRailStep(px, py, activeSlide, aStep2);
            if (moved && Math.hypot(moved[0] - px, moved[1] - py) >= 0.06) {
              px = moved[0];
              py = moved[1];
              lastAlongSign = useSign;
              continue;
            }
            // (3) сброс в freeWalk — лучше сдвиг, чем moved=0 в углу
            exitKind = "opening";
            remainFrac = Math.max(0.5, (aSteps - j) / aSteps);
            activeSlide = null;
            break;
          }
          rememberRail(activeSlide);
          const ended = railEndedAhead(px, py, activeSlide, sg)
            || !!(activeSlide.edge?.nearVertex || activeSlide.edge?.atVertex);
          // Торец у узкой щели стена–шкаф: фасад не продлеваем, но и не стопорим —
          // выходим в свободный ход мимо угла (щель игнорируем).
          if (ended && furnFaceMeetsGap(activeSlide)) {
            exitKind = "opening";
            remainFrac = Math.max(0.35, (aSteps - j) / aSteps);
            activeSlide = null;
            break;
          }
          // конец рельса: ещё 20 см вдоль плоскости в свободу (внешний угол)
          if (ended) {
            const [cx, cy, coasted] = coastPastRailEnd(px, py, activeSlide, sg);
            if (coasted > 1e-5) {
              px = cx;
              py = cy;
              rememberFree(px, py);
              // бюджет coast исчерпан или упёрлись — дальше свободный ход
              if ((activeSlide.coastLeft ?? 0) <= 1e-5) {
                exitKind = "opening";
                remainFrac = Math.max(0.35, (aSteps - j - 1) / aSteps);
                activeSlide = null;
                break;
              }
              continue;
            }
          }
          const wishFree = freeStepOk(px, py, px + wx * 0.3, py + wy * 0.3)
            || freeStepOk(px, py, px + wx * 0.55, py + wy * 0.55)
            || freeStepOk(
              px, py,
              px + activeSlide.tx * sg * 0.4,
              py + activeSlide.ty * sg * 0.4,
            );
          // проём / свобода вдоль → сброс рельса, ход дальше
          if (ended || wishFree || canEnterOpening(px, py, wx, wy, activeSlide)
            || largeOpeningOnRail(px, py, activeSlide, sg, wx, wy)) {
            exitKind = "opening";
            remainFrac = 1;
            activeSlide = null;
            break;
          }
          if (largeBlockOnRail(
            px, py,
            px + activeSlide.tx * aStep,
            py + activeSlide.ty * aStep,
            activeSlide,
          )) {
            exitKind = "block";
            activeSlide = null;
          }
          break;
        }
        px = moved[0];
        py = moved[1];
        if (activeSlide.sign === railPreferSign) railPreferTravel += Math.abs(aStep);
        if (cornerHandoffFrom) cornerHandoffTravel += Math.abs(aStep);
        {
          const sg = activeSlide.sign;
          const nearEnd = !!(activeSlide.edge?.nearVertex || activeSlide.edge?.atVertex)
            || railEndedAhead(px, py, activeSlide, sg);
          if (nearEnd && railWayBlocked(px, py, activeSlide, sg, 0.14)
            && (canEnterOpening(px, py, wx, wy, activeSlide)
              || largeOpeningOnRail(px, py, activeSlide, sg, wx, wy)
              || railEndedAhead(px, py, activeSlide, sg))) {
            exitKind = "opening";
            remainFrac = Math.max(0.35, (aSteps - j - 1) / aSteps);
            activeSlide = null;
            break;
          }
        }
        const coastLeft = activeSlide.coastLeft;
        const refreshed = refreshSlideMode(
          px, py,
          activeSlide.tx * activeSlide.sign,
          activeSlide.ty * activeSlide.sign,
        );
        if (!refreshed) {
          rememberRail(activeSlide);
          if (furnFaceMeetsGap(activeSlide)) {
            exitKind = "opening";
            remainFrac = Math.max(0.35, (aSteps - j - 1) / aSteps);
            activeSlide = null;
            break;
          }
          // конец грани: coast вдоль плоскости, потом проём
          const [cx, cy, coasted] = coastPastRailEnd(px, py, activeSlide, sg);
          if (coasted > 1e-5) {
            px = cx;
            py = cy;
            rememberFree(px, py);
          }
          exitKind = "opening";
          remainFrac = Math.max(0.35, (aSteps - j - 1) / aSteps);
          activeSlide = null;
          break;
        }
        activeSlide = refreshed;
        if (coastLeft != null) activeSlide.coastLeft = coastLeft;
        rememberRail(activeSlide);
        rememberFree(px, py);
      }
    }

    if (exitKind === "opening") {
      // после L-handoff: раньше peel/wish — иначе снова в карман
      if (cornerHandoffFrom && railEscape && hasLastRail) {
        const step = Math.max(0.35, dist * Math.max(0.5, remainFrac));
        // короткий stub у внешнего угла: T*escape на весь кадр уносит в
        // следующую стену за торцом; добираем вдоль stub, затем −N в проход
        if (lastRailEdgeLen < 1.35) {
          const ax = lastRailTx * railEscape;
          const ay = lastRailTy * railEscape;
          const alongBudget = Math.min(
            step * 0.55,
            Math.max(0.22, lastRailRemain() + 0.18),
          );
          let cx = px;
          let cy = py;
          for (const k of [1, 0.7, 0.45]) {
            const qx = px + ax * alongBudget * k;
            const qy = py + ay * alongBudget * k;
            if (freeStepOk(px, py, qx, qy)) {
              cx = qx;
              cy = qy;
              break;
            }
          }
          const left = Math.max(0.28, step - Math.hypot(cx - px, cy - py));
          // −N stub: от грани наружу → за угол в проход (не wish в карман)
          const ox = -lastRailNx;
          const oy = -lastRailNy;
          for (const k of [1, 0.75, 0.5]) {
            const qx = cx + ox * left * k;
            const qy = cy + oy * left * k;
            if (freeStepOk(cx, cy, qx, qy)) {
              // проход/дверь за углом: держим peel в проём, не wish наружу
              lastRailNx = ox;
              lastRailNy = oy;
              hasLastRail = true;
              lCornerPeelLeft = Math.max(lCornerPeelLeft, 1.5);
              cornerHandoffFrom = null;
              railEscape = 0;
              rememberFree(qx, qy);
              return freeWalk(qx, qy, ox * Math.max(0.25, left * 0.5), oy * Math.max(0.25, left * 0.5));
            }
          }
          const wrap = tryCornerWrapStep(cx, cy, ox, oy, left);
          if (wrap) {
            const wx2 = wrap[0] - cx;
            const wy2 = wrap[1] - cy;
            const wl = Math.hypot(wx2, wy2) || 1;
            lastRailNx = wx2 / wl;
            lastRailNy = wy2 / wl;
            hasLastRail = true;
            lCornerPeelLeft = Math.max(lCornerPeelLeft, 1.5);
            cornerHandoffFrom = null;
            railEscape = 0;
            rememberFree(wrap[0], wrap[1]);
            return freeWalk(wrap[0], wrap[1], lastRailNx * 0.35, lastRailNy * 0.35);
          }
        }
        return freeWalk(
          px, py,
          lastRailTx * railEscape * step,
          lastRailTy * railEscape * step,
        );
      }
      // Угол шкафа: проём по wish, не срез вдоль плоскости рельса.
      const open = furnCornerOpening(px, py, wx, wy);
      if (open) {
        const left = Math.max(0, dist - open[2]);
        return freeWalk(open[0], open[1], wx * left, wy * left);
      }
      // отойти от GAP фасада наружу — иначе freeWalk soft-карман / hard на d=GAP.
      // Шаг по нормали только в коридор (торец). У двери (P1) soft-карман
      // + lastRailN выталкивал в гостиную через проём в фасаде.
      [px, py] = pushOut(px, py);
      if (hasLastRail && peelTargetIsCorridor(px, py)) {
        for (const d of [0.12, 0.2, 0.28, 0.36]) {
          const qx = px + lastRailNx * d;
          const qy = py + lastRailNy * d;
          if (insideAnyWall(qx, qy) || blocked(qx, qy)) continue;
          px = qx;
          py = qy;
          rememberFree(px, py);
          if (!blockedSoft(px, py)) break;
        }
      }
      // дверь/проём — полный wish; внешний угол — вдоль плоскости.
      // SLIDE_CHUNK=2.5 см: rem*dx давал crawl у угла — railExitWish ≥0.32 м.
      const intoExit = -(wx * lastRailNx + wy * lastRailNy);
      const awayExit = freeStepOk(
        px, py, px + lastRailNx * 0.3, py + lastRailNy * 0.3,
      );
      // торец → коридор (не стык стена–шкаф C / не J / не дверь P1)
      if (hasLastRail && awayExit
        && shouldForceCorridorPeel(px, py, wx, wy)) {
        cornerPeelLeft = Math.max(cornerPeelLeft, 1.2);
        forceCorridorPeel = true;
        return freeWalk(
          px, py, lastRailNx * 0.45, lastRailNy * 0.45,
        );
      }
      const [fdx, fdy] = railExitWish(
        px, py,
        wx * dist * Math.max(0.5, remainFrac),
        wy * dist * Math.max(0.5, remainFrac),
        wx, wy,
      );
      return freeWalk(px, py, fdx, fdy);
    }
    if (exitKind === "block") {
      // крупное препятствие впереди — полный стоп
      const [ox, oy] = [px, py];
      [px, py] = pushOut(px, py);
      if (Math.hypot(px - ox, py - oy) > 0.45 && hasLastFree) {
        px = lastFreeX;
        py = lastFreeY;
      }
      rememberFree(px, py);
      return [px, py];
    }

    const [ox, oy] = [px, py];
    [px, py] = activeSlide ? pushOutRail(px, py, activeSlide) : pushOut(px, py);
    if (Math.hypot(px - ox, py - oy) > 0.45 && hasLastFree) {
      px = lastFreeX;
      py = lastFreeY;
    }
    rememberFree(px, py);
    return [px, py];
  }

  function lookDownShift() {
    if (entryFlight || pitch >= LOOK_DOWN_FROM) return 0;
    const span = Math.max(0.05, LOOK_DOWN_FROM - PITCH_MIN);
    const t = Math.min(1, Math.max(0, (LOOK_DOWN_FROM - pitch) / span));
    return LOOK_DOWN_FWD * t * t * (3 - 2 * t);
  }

  function place() {
    const cp = Math.cos(pitch);
    look.set(Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp).multiplyScalar(LOOK);
    let camE = e;
    let camN = n;
    const shift = lookDownShift();
    if (shift > 0.001) {
      const wantE = e + Math.sin(yaw) * shift;
      const wantN = n + Math.cos(yaw) * shift;
      const [pe, pn] = pushOut(wantE, wantN);
      // Камера уходит вперёд, но не в стену: иначе взгляд вниз протыкает перегородку.
      if (Math.hypot(pe - wantE, pn - wantN) < 0.04) {
        camE = pe;
        camN = pn;
      } else {
        camE = e + (pe - e) * 0.35;
        camN = n + (pn - n) * 0.35;
      }
    }
    pos.set(camE, eye, camN);
    camera.position.copy(pos);
    camera.userData.tourEyeE = e;
    camera.userData.tourEyeN = n;
    camera.userData.tourMoving = held.has("ArrowUp") || held.has("KeyW")
      || held.has("ArrowDown") || held.has("KeyS")
      || held.has("ArrowLeft") || held.has("KeyA")
      || held.has("ArrowRight") || held.has("KeyD");
    const strafeKey = held.has("ArrowLeft") || held.has("KeyA")
      || held.has("ArrowRight") || held.has("KeyD");
    const forwardKey = held.has("ArrowUp") || held.has("KeyW")
      || held.has("ArrowDown") || held.has("KeyS");
    // У шкафа камеру отодвигает вдоль взгляда, и шаг на миг похож на ход вперёд.
    // Пока держат ход в сторону, девушка остаётся в боковом шаге.
    camera.userData.tourStrafe = strafeKey && !forwardKey;
    camera.userData.tourForward = forwardKey;
    camera.userData.tourBack = (held.has("ArrowDown") || held.has("KeyS"))
      && !(held.has("ArrowUp") || held.has("KeyW"));
    camera.userData.tourYaw = yaw;
    // Сторону шага берём с клавиши. Сглаженный сдвиг кадра после разворота
    // ещё смотрит в прошлую сторону, и стопы волочатся.
    if (camera.userData.tourStrafe) {
      camera.userData.tourStrafeDir = (held.has("KeyA") || held.has("ArrowLeft")) ? 1 : -1;
    } else if (forwardKey) {
      camera.userData.tourStrafeDir = 0;
    }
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
    const sideOnly = (held.has("ArrowLeft") || held.has("KeyA") || held.has("ArrowRight") || held.has("KeyD"))
      && !(held.has("ArrowUp") || held.has("KeyW") || held.has("ArrowDown") || held.has("KeyS"));
    // Боком держим шаг человека. Ход вперёд остаётся на выбранной скорости.
    const pace = sideOnly ? Math.min(WALK * speed, STRAFE_MPS) : WALK * speed;
    return [fx * pace, fy * pace];
  }

  return {
    get active() { return active; },
    /** Влёт с орбиты — тяжёлый batch/nav лучше после посадки. */
    get entryFlight() { return entryFlight; },
    /** Точная поза для ссылки-воспроизведения (L в экскурсии). */
    getPose() {
      return { east: e, north: n, eye, yaw, pitch, speed };
    },
    /** Сколько коллайдеров kind в текущих obstacles (debug / __house). */
    countObstacles(kind) {
      if (kind == null) return obstacles.length;
      let n = 0;
      for (const p of obstacles) if (p?.kind === kind) n += 1;
      return n;
    },
    /** Отладка/самотест хода: один шаг slide без камеры. */
    debugSlide(px, py, dx, dy) {
      const ox = px;
      const oy = py;
      const [nx, ny] = slide(px, py, dx, dy);
      return {
        x: nx,
        y: ny,
        moved: Math.hypot(nx - ox, ny - oy),
        slid: lastMaskSlid,
        sign: null,
        rail: null,
        blocked: blocked(nx, ny),
      };
    },
    /** Снимок растровой маски (для тестов / ?navMask). */
    debugNavMask() {
      return activeNavMask().snapshot();
    },
    /** SDF в world EN (метры; + свободно, ≤skin — контакт). */
    debugSampleSdf(e, n) {
      const [lx, ly] = worldToWalk(e, n);
      return activeNavMask().sampleSdf(lx, ly);
    },
    /** ∇SDF в world EN (наружу в свободу). */
    debugSampleGrad(e, n) {
      const [lx, ly] = worldToWalk(e, n);
      const [gx, gy] = activeNavMask().sampleGrad
        ? activeNavMask().sampleGrad(lx, ly)
        : [0, 0];
      // walk → world: базис (bx,bz),(by,bw)
      return [gx * bx + gy * by, gx * bz + gy * bw];
    },
    debugResetSlide() {
      activeSlide = null;
      hasLastFree = false;
      lastAlongSign = 1;
      railPreferSign = 0;
      railPreferTravel = 0;
      railEscape = 0;
      cornerHandoffFrom = null;
      cornerHandoffTravel = 0;
      lastRailTx = 1;
      lastRailTy = 0;
      lastRailNx = 0;
      lastRailNy = -1;
      hasLastRail = false;
      lastRailExitDx = 0;
      lastRailExitDy = 0;
      lastRailAlong = 0;
      lastRailEdgeLen = 0;
      cornerPeelLeft = 0;
      lCornerPeelLeft = 0;
      forceCorridorPeel = false;
      corridorPeelThisFrame = false;
    },
    debugBlocked(px, py) {
      return {
        blocked: blocked(px, py),
        soft: blockedSoft(px, py),
        inside: insideAnyWall(px, py),
      };
    },
    debugColliderCount() {
      return colliders.length;
    },
    /** Ближайшие коллайдеры к точке (диагностика упоров). */
    debugNearby(px, py, radius = 2.5) {
      const out = [];
      for (let i = 0; i < colliders.length; i++) {
        const poly = colliders[i];
        if (!poly?.length) continue;
        const edge = closestEdge(px, py, poly);
        const inn = pointInPoly(px, py, poly);
        if (!inn && edge.d > radius) continue;
        out.push({
          i,
          kind: poly.kind || (isWallPoly(poly) ? "wall" : "?"),
          n: poly.length,
          d: +edge.d.toFixed(3),
          inside: inn,
          edgeLen: edge.edgeLen != null ? +edge.edgeLen.toFixed(3) : null,
          along: edge.along != null ? +edge.along.toFixed(3) : null,
          nearVertex: !!edge.nearVertex,
          atVertex: !!edge.atVertex,
          minEdge: poly.minEdge != null ? +poly.minEdge.toFixed(3) : null,
          maxEdge: poly.maxEdge != null ? +poly.maxEdge.toFixed(3) : null,
          merged: !!poly.merged,
          corners: poly.map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]),
        });
      }
      out.sort((a, b) => a.d - b.d);
      return out;
    },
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
      const allExtra = opts.obstacles || [];
      for (const poly of jumpWallPolys) measure(poly);
      airborne = false;
      hasLastFree = false;
      const floorProbe = (opts.ground || groundD2);
      const eye0 = pose.eye != null && Number.isFinite(pose.eye) ? pose.eye : null;
      // Высоко: влёт — EDT на start не строим (0.5–1с longtask = «пропали земля/пол»).
      const floorGuess = floorProbe(pose.east, pose.north) + EYE;
      const willFly = (eye0 != null ? eye0 : floorGuess) > floorGuess + ENTRY_HIGH;
      const prewarmHit = prewarmed && prewarmExtraLen === (allExtra?.length || 0);
      if (willFly && !prewarmHit) {
        // На влёте маска не нужна; полный EDT — applyDeferredNav после посадки.
        deferredNavExtra = allExtra;
        obstacles = (usingHouseWalls ? housePolys : []).concat(
          allExtra.filter((p) => p && (p.kind === "car" || p.kind === "fence" || p.kind === "wall")),
        );
        for (const poly of obstacles) measure(poly);
        syncColliders();
        // без rebuildNavMasks
      } else {
        // Prewarm попал или старт уже на полу — маска готова / строим сразу.
        deferredNavExtra = null;
        obstacles = (usingHouseWalls ? housePolys : []).concat(allExtra);
        for (const poly of obstacles) measure(poly);
        syncColliders();
        if (!prewarmHit) rebuildNavMasks();
        prewarmed = true;
        prewarmExtraLen = allExtra.length;
      }
      [e, n] = pushOut(e, n);
      [e, n] = keepBodyClear(e, n);
      rememberFree(e, n);
      const floor = groundFn(e, n) + EYE;
      // Стартуем с высоты/наклона камеры.
      eye = eye0 != null ? eye0 : floor;
      pitch = pose.pitch != null && Number.isFinite(pose.pitch)
        ? Math.max(PITCH_MIN, Math.min(PITCH_MAX, pose.pitch))
        : -7 * Math.PI / 180;
      speed = 5;
      vx = 0;
      vy = 0;
      bodyClearX = 0;
      bodyClearY = 0;
      lastWalkDx = 0;
      lastWalkDy = 0;
      strafeCoast = false;
      strafeAxisX = 0;
      strafeAxisY = 0;
      strafeAlongCap = 0;
      strafeLat = 0;
      fallV = 0;
      jumpQueued = false;
      held.clear();
      // Высоко: влёт по лучу взгляда; уже у края кровли / у дома — сразу вниз.
      entryFlight = eye > floor + ENTRY_HIGH;
      entrySpeed = ENTRY_V0;
      if (entryFlight && atRoofEdge(e, n)) beginEntryFall(0);
      // Уже смотрим в кровлю/стену в упор — не стартовать полёт сквозь mesh.
      if (entryFlight && typeof rayHitDist === "function") {
        const cp0 = Math.cos(pitch);
        const dx0 = Math.sin(yaw) * cp0;
        const dy0 = Math.sin(pitch);
        const dz0 = Math.cos(yaw) * cp0;
        const hit0 = rayHitDist(e, eye, n, dx0, dy0, dz0, 6);
        if (hit0 != null && hit0 < 1.25) beginEntryFall(0);
      }
      place();
    },
    stop() {
      active = false;
      held.clear();
      vx = 0;
      vy = 0;
      lastWalkDx = 0;
      lastWalkDy = 0;
      strafeCoast = false;
      strafeAxisX = 0;
      strafeAxisY = 0;
      strafeAlongCap = 0;
      strafeLat = 0;
      fallV = 0;
      jumpQueued = false;
      entryFlight = false;
      entrySpeed = 0;
      rayHitDist = null;
      activeSlide = null;
      deferredNavExtra = null;
    },
    setSpeed(v) {
      const n = Math.round(Number(v));
      speed = n >= 1 && n <= 9 ? n : 5;
    },
    /** Есть отложенная мебель в nav — применить после посадки / вне поворота мыши. */
    get navDeferred() { return deferredNavExtra != null; },
    get navPrewarmed() { return prewarmed; },
    /**
     * Фоновый EDT до клика «Экскурсия». Не звать из frame тура.
     * @param {object[]} extra
     * @param {{ keepHouse?: boolean }} [opts]
     */
    prewarmNav(extra = [], opts = {}) {
      if (active) return false;
      usingHouseWalls = opts.keepHouse !== false;
      const list = extra || [];
      obstacles = (usingHouseWalls ? housePolys : []).concat(list);
      for (const poly of obstacles) measure(poly);
      for (const poly of jumpWallPolys) measure(poly);
      syncColliders();
      rebuildNavMasks();
      prewarmed = true;
      prewarmExtraLen = list.length;
      deferredNavExtra = null;
      return true;
    },
    /** Сброс prewarm при смене варианта / мебели. */
    invalidateNavPrewarm() {
      prewarmed = false;
      prewarmExtraLen = -1;
      if (!active) deferredNavExtra = null;
    },
    /**
     * Полный EDT с мебелью. Тяжёлый — только idle/setTimeout, не в rAF перед render.
     * @returns {boolean} true если перестроили
     */
    applyDeferredNav() {
      if (!active || deferredNavExtra == null || entryFlight) return false;
      const extra = deferredNavExtra;
      deferredNavExtra = null;
      obstacles = (usingHouseWalls ? housePolys : []).concat(extra || []);
      for (const poly of obstacles) measure(poly);
      syncColliders();
      rebuildNavMasks();
      prewarmed = true;
      prewarmExtraLen = (extra || []).length;
      [e, n] = pushOut(e, n);
      [e, n] = keepBodyClear(e, n);
      place();
      return true;
    },
    /** Дополнить коллайдеры после ленивого сбора машин/ограждений — без рестарта. */
    setObstacles(extra = []) {
      if (!active) return;
      deferredNavExtra = null;
      obstacles = (usingHouseWalls ? housePolys : []).concat(extra || []);
      for (const poly of obstacles) measure(poly);
      syncColliders();
      rebuildNavMasks();
      prewarmed = true;
      prewarmExtraLen = (extra || []).length;
      [e, n] = pushOut(e, n);
      [e, n] = keepBodyClear(e, n);
      place();
    },
    setMove(code, down) {
      if (!active) return;
      if (down) held.add(code);
      else held.delete(code);
    },
    clearMove() {
      held.clear();
      jumpQueued = false;
      activeSlide = null;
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

      // Влёт: разгон по лучу взгляда, пока не край кровли / удар о крышу-стену.
      if (entryFlight) {
        const cp = Math.cos(pitch);
        entryDir.set(Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp);
        if (entryDir.lengthSq() < 1e-8) entryDir.set(0, -1, 0);
        else entryDir.normalize();
        entrySpeed = Math.min(ENTRY_VMAX, entrySpeed + ENTRY_ACCEL * stepDt);
        let dist = entrySpeed * stepDt;

        // С крышей: не лететь сквозь кровлю (иначе «дом пропал» — камера внутри mesh).
        if (typeof rayHitDist === "function") {
          const hit = rayHitDist(e, eye, n, entryDir.x, entryDir.y, entryDir.z, Math.max(8, dist + 2.5));
          if (hit != null && Number.isFinite(hit)) {
            const stopAt = Math.max(0.35, hit - 0.55);
            if (stopAt <= dist + 0.02) {
              const go = Math.max(0, Math.min(dist, stopAt));
              e += entryDir.x * go;
              n += entryDir.z * go;
              eye += entryDir.y * go;
              beginEntryFall(Math.max(2.2, -entryDir.y * entrySpeed));
              place();
              return true;
            }
            dist = Math.min(dist, stopAt);
          }
        }

        const wasEdge = atRoofEdge(e, n);
        const ne = e + entryDir.x * dist;
        const nn = n + entryDir.z * dist;
        const ny = eye + entryDir.y * dist;
        const nowEdge = atRoofEdge(ne, nn);
        const floorNext = groundFn(ne, nn) + EYE;

        // Край кровли снаружи: НЕ заходить в контур на высоте (под крышей = «дом пропал»).
        // Падаем с текущей точки снаружи, потом заходим пешком.
        if (nowEdge && !wasEdge) {
          beginEntryFall(Math.max(2.5, -entryDir.y * entrySpeed));
          place();
          return true;
        }
        // Уже над домом высоко — только вниз, без горизонтали вглубь объёма.
        if (nowEdge && wasEdge && ny > floorNext + 0.35) {
          eye = ny;
          beginEntryFall(Math.max(2, -entryDir.y * entrySpeed));
          place();
          return true;
        }

        if (ny <= floorNext) {
          e = ne;
          n = nn;
          // Мягкая посадка: не хлопать eye в пол за один кадр.
          const landK = 1 - Math.exp(-EYE_RISE_RATE * stepDt);
          eye += (floorNext - eye) * Math.max(0.35, landK);
          if (eye <= floorNext + 0.02) eye = floorNext;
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
      const k = 1 - Math.exp(-MOVE_ACCEL_RATE * stepDt);
      let ax = (tx - vx) * k;
      let ay = (ty - vy) * k;
      const want = Math.hypot(ax, ay);
      const cap = MOVE_ACCEL_MAX * stepDt;
      if (want > cap && want > 1e-8) {
        ax *= cap / want;
        ay *= cap / want;
      }
      vx += ax;
      vy += ay;
      if (Math.hypot(vx, vy) < 0.025 && Math.hypot(tx, ty) === 0) { vx = 0; vy = 0; }
      let floor = groundFn(e, n) + EYE;
      let above = eye - floor;
      if (jumpQueued) {
        jumpQueued = false;
        if (above < 0.06 && fallV >= -0.05) fallV = -JUMP_V0;
      }
      // Прыжок: забор проходим, окна — сквозь вырезы; только пока в воздухе.
      airborne = fallV < -0.01 || above > 0.08;
      syncColliders();
      const fromE = e;
      const fromN = n;
      const speedNow = Math.hypot(vx, vy);
      if (speedNow > 0.02) {
        bodyClearX = vx;
        bodyClearY = vy;
      }
      let wishDx = vx * stepDt;
      let wishDy = vy * stepDt;
      const driving = Math.hypot(tx, ty) > 0 || Math.hypot(vx, vy) > 0.02;
      // На остановке камеру не отводить: иначе после стопа отражение ещё едет.
      // На боковом ходе отвод тела к зеркалу не подмешивать: у косяка желаемый шаг
      // разворачивается к стеклу, и отражение прыгает на несколько сантиметров.
      const strafeWish = held.has("KeyA") || held.has("KeyD") || held.has("ArrowLeft") || held.has("ArrowRight");
      if (strafeWish && Math.hypot(tx, ty) > 1e-4) {
        const sl = Math.hypot(tx, ty);
        strafeAxisX = tx / sl;
        strafeAxisY = ty / sl;
      }
      bodySlack = Math.max(passSlack(e, n), passSlack(e + wishDx, n + wishDy));
      if (driving && !strafeWish && !strafeCoast) [wishDx, wishDy] = easeBodyWish(e, n, wishDx, wishDy);
      // Боковой ход держим вдоль клавиши. Иначе после обхода косяка скорость
      // остаётся повёрнутой к стеклу, и следующий кадр снова уезжает к зеркалу.
      if ((strafeWish || strafeCoast) && Math.hypot(strafeAxisX, strafeAxisY) > 0.5) {
        const spd = Math.hypot(vx, vy);
        wishDx = strafeAxisX * spd * stepDt;
        wishDy = strafeAxisY * spd * stepDt;
      }
      // Спина Софи ближе к стене, чем камера. Шаг не пускать туда, где корпус уже в стене.
      [wishDx, wishDy] = clipWishByBody(e, n, wishDx, wishDy);
      const strafeFollowOn = (strafeWish || strafeCoast) && Math.hypot(wishDx, wishDy) > 1e-5;
      if (strafeFollowOn) {
        [e, n] = strafeFollow(fromE, fromN, wishDx, wishDy, stepDt, strafeWish);
        rememberFree(e, n);
      } else {
        [e, n] = slide(e, n, wishDx, wishDy);
      }
      // Маска иногда отдаёт шаг длиннее заказа. Лишняя длина в зеркале читается рывком.
      // Боковой обход косяка уже держит длину сам: повторный slide снова кидает камеру к стеклу.
      if (!strafeFollowOn) {
        const wishLen = Math.hypot(wishDx, wishDy);
        const got = Math.hypot(e - fromE, n - fromN);
        if (wishLen > 1e-4 && got > wishLen + 0.004) {
          const [cx, cy] = slide(fromE, fromN, wishDx, wishDy);
          const again = Math.hypot(cx - fromE, cy - fromN);
          if (again <= wishLen + 0.004) {
            e = cx;
            n = cy;
          } else {
            e = fromE + (cx - fromE) * (wishLen / again);
            n = fromN + (cy - fromN) * (wishLen / again);
          }
        }
      }
      // Косяк держит ход, пока нога у шкафа. Чуть отойти и снова шагнуть вдоль.
      const strafeKey = held.has("KeyA") || held.has("KeyD") || held.has("ArrowLeft") || held.has("ArrowRight");
      if (!strafeKey && driving && Math.hypot(e - fromE, n - fromN) < 0.003 && Math.hypot(tx, ty) > 0 && bodyMargin(e, n) < 0.08) {
        const [awayE, awayN] = nudgeCameraAway(e, n, 0.012);
        [e, n] = slide(awayE, awayN, wishDx, wishDy);
        if (Math.hypot(e - fromE, n - fromN) < 0.003) {
          e = awayE;
          n = awayN;
        }
      }
      if (!strafeFollowOn) [e, n] = softenWalkTurn(fromE, fromN, e, n, wishDx, wishDy);
      const slidE = e;
      const slidN = n;
      let applied = 0;
      const strafeHeld = held.has("KeyA") || held.has("KeyD") || held.has("ArrowLeft") || held.has("ArrowRight");
      const forwardHeld = held.has("KeyW") || held.has("KeyS") || held.has("ArrowUp") || held.has("ArrowDown");
      if (strafeHeld) strafeCoast = true;
      if (forwardHeld) strafeCoast = false;
      // Боком у зеркала от стекла каждый кадр не отодвигать: иначе ход вдоль шкафа встаёт.
      // Если спина уже в стене, камеру всё же отвести маленьким шагом: иначе корпус так и остаётся внутри.
      const bodyInside = bodyMargin(e, n) < -0.012;
      if ((driving || bodyInside) && (!(strafeHeld || strafeCoast) || bodyInside)) {
        [e, n, applied] = settleBodyClear(slidE, slidN, bodyClearX, bodyClearY);
      }
      // Если после малого сдвига тело всё ещё в стене, шаг укорачиваем.
      // Назад за прошлую точку не откатываем: иначе в зеркале рывок.
      // Ногу к косяку ближе запаса не подводить: иначе шаг вперёд-назад и отражение дрожит.
      // Боком у шкафа укорочение срывает ход в ползание. Камеру держит маска пола.
      if (bodyMargin(e, n) < -0.02 && !strafeHeld && !strafeCoast) {
        let lo = 0;
        let hi = 1;
        let bestE = fromE;
        let bestN = fromN;
        const [stayE, stayN] = settleBodyClear(fromE, fromN, bodyClearX, bodyClearY);
        // У угла первый сантиметр может не улучшить худшую точку, хотя спина уже выходит.
        // Такой шаг оставляем, иначе камера стоит, а корпус так и остаётся в стене.
        if (bodyMargin(stayE, stayN) >= bodyMargin(fromE, fromN) - 0.004) {
          bestE = stayE;
          bestN = stayN;
        }
        for (let i = 0; i < 7; i++) {
          const t = (lo + hi) * 0.5;
          const [ce, cn] = settleBodyClear(
            fromE + (slidE - fromE) * t,
            fromN + (slidN - fromN) * t,
            bodyClearX,
            bodyClearY,
          );
          if (bodyMargin(ce, cn) >= -0.02) {
            lo = t;
            bestE = ce;
            bestN = cn;
          } else {
            hi = t;
          }
        }
        e = bestE;
        n = bestN;
        if (Math.hypot(tx, ty) < 1e-4) {
          vx *= lo;
          vy *= lo;
        }
      } else if (applied > 1e-4) {
        const nx = (e - slidE) / applied;
        const ny = (n - slidN) / applied;
        const into = vx * nx + vy * ny;
        if (into < 0) {
          vx -= into * nx;
          vy -= into * ny;
        }
      }
      const walked = Math.hypot(e - fromE, n - fromN);
      const asked = Math.hypot(vx * stepDt, vy * stepDt);
      // Упёрлись — скорость не копить: иначе следующий свободный кадр прыгает.
      // Пока клавиша нажата, скорость не гасить из‑за короткого шага у шкафа:
      // иначе ход срывается в ползание и отражение идёт рывками.
      if (Math.hypot(tx, ty) < 1e-4 && asked > 0.02 && walked < asked * 0.45 && walked > 0.004) {
        const k = Math.max(0.55, walked / asked);
        vx *= k;
        vy *= k;
      }
      // У косяка шаг бывает короче заказа. Скорость сажаем постепенно:
      // если сразу уравнять её с коротким шагом, ход срывается в ползание,
      // стопы волочатся, и в зеркале отражение идёт рывками.
      if ((strafeHeld || strafeCoast) && asked > 0.02 && walked + 0.004 < asked) {
        const dtSafe = Math.max(stepDt, 1e-4);
        const got = walked / dtSafe;
        const cur = Math.hypot(vx, vy);
        const next = Math.max(got, cur * 0.86);
        if (cur > 1e-4) {
          vx *= next / cur;
          vy *= next / cur;
        }
      }
      if (strafeFollowOn && Math.hypot(strafeAxisX, strafeAxisY) > 0.5) {
        const spd = Math.hypot(vx, vy);
        vx = strafeAxisX * spd;
        vy = strafeAxisY * spd;
      }
      if (!strafeFollowOn && (strafeHeld || strafeCoast) && Math.hypot(wishDx, wishDy) > 0.008) {
        const wlen = Math.hypot(wishDx, wishDy);
        const wx = wishDx / wlen;
        const wy = wishDy / wlen;
        const dx = e - fromE;
        const dy = n - fromN;
        const along = dx * wx + dy * wy;
        const perp = Math.hypot(dx - wx * along, dy - wy * along);
        // Маска у косяка уводит шаг к стеклу. Такой шаг в зеркале — рывок.
        // Идём только по линии хода и только пока пол под камерой свободен.
        if (perp > 0.015 || along < -0.002 || Math.hypot(dx, dy) > wlen + 0.006) {
          let best = 0;
          for (let i = 1; i <= 8; i++) {
            const t = wlen * (i / 8);
            if (!cameraFree(fromE + wx * t, fromN + wy * t)) break;
            best = t;
          }
          if (best > 0.002) {
            e = fromE + wx * best;
            n = fromN + wy * best;
          } else if (Math.hypot(dx, dy) > 0.002 && along > 0.004) {
            // Прямо уже стена, а маска ещё ведёт вдоль неё. Вбок за кадр не больше сантиметра:
            // иначе у косяка вид прыгает к стеклу, а полная остановка потом срывается рывком.
            // Назад против хода не шагать: иначе у стены камера дёргается туда-сюда.
            const sl = Math.hypot(dx, dy);
            const keep = Math.min(sl, wlen, 0.012);
            const cx = fromE + dx * (keep / sl);
            const cy = fromN + dy * (keep / sl);
            if (cameraFree(cx, cy)) {
              e = cx;
              n = cy;
            } else {
              e = fromE;
              n = fromN;
            }
          } else {
            e = fromE;
            n = fromN;
          }
        }
      }
      lastWalkDx = e - fromE;
      lastWalkDy = n - fromN;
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
        const rise = 1 - Math.exp(-EYE_RISE_RATE * stepDt);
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

export function createTourDaylight(planToWorld, windows = WINDOWS, shift = null, opts = null) {
  const moveX = shift ? shift.x : HOUSE_DX;
  const moveY = shift ? shift.y : 0;
  void opts;
  const group = new THREE.Group();
  group.name = "tour-daylight";
  // Только один набор visible: иначе все варианты × Spot+shadow →
  // MAX_VERTEX_UNIFORM_VECTORS(1024) и MeshLambert/Standard не линкуются.
  group.visible = false;
  const spots = [];
  // Верх проёма по умолчанию (линия перемычек у 3.1*); рама ~6–10 см.
  const HEAD_DEFAULT = 2.45;
  const FRAME_TOP = 0.08;
  for (const win of windows) {
    // Центр проёма по плану; inset — в комнату по нормали (не сдвиг вдоль окна).
    const inset = 0.28;
    const px = win.x + moveX + win.dx * inset;
    const py = win.y + moveY + win.dy * inset;
    const [e, n] = planToWorld(px, py);
    // Цель ближе и у пола — луч сильнее вниз, не вдоль комнаты.
    const [te, tn] = planToWorld(px + win.dx * 2.2, py + win.dy * 2.2);
    const glassH = win.h || 1.2;
    const sill = Number.isFinite(win.sill)
      ? win.sill
      : Math.max(0.35, (Number.isFinite(win.head) ? win.head : HEAD_DEFAULT) - glassH);
    const head = Number.isFinite(win.head) ? win.head : sill + glassH;
    // Верх проёма у перемычки / верхней рамы.
    const spotY = head - Math.min(FRAME_TOP, 0.05);
    // intensity > 0 всегда: иначе свет не в счётчике до первой смены.
    const spot = new THREE.SpotLight(0xfff3dc, 1e-4, 9.5, 0.78, 0.55, 1.4);
    spot.position.set(e, spotY, n);
    // Луч вниз в комнату с верхней части окна/входа.
    spot.target.position.set(te, Math.max(0.12, sill * 0.15), tn);
    // Только слой 1 (комнатный): на слое 0 DoubleSide-фасад ловит луч с изнанки.
    spot.layers.set(1);
    // Днём тень даёт только солнце. Оконный Spot светит, карту не создаём:
    // castShadow после создания не включать — иначе пересборка шейдеров.
    spot.castShadow = false;
    spot.userData.base = 4.0 + win.wide * 2.0;
    // tx/ty/tz — для пула ближайших окон в туре (слот едет на home целиком).
    spot.userData.windowHome = {
      x: e, y: spotY, z: n,
      tx: te, ty: Math.max(0.12, sill * 0.15), tz: tn,
      distance: 9.5,
    };
    group.add(spot, spot.target);
    spots.push(spot);
  }
  return {
    object: group,
    dim() {
      for (const spot of spots) {
        spot.intensity = 0;
        spot.visible = false;
        if (spot.userData._dayDistance == null) spot.userData._dayDistance = spot.distance;
        spot.distance = 0;
        spot.layers.set(31);
      }
    },
    setElevation(el) {
      // Днём заметно; ночью окна полностью гасим (потолок — отдельно в app.js).
      const night = Math.max(0, Math.min(1, (4 - el) / 8));
      // Тот же порог, что nightOn в app (lampK>0.08): иначе спот снова жжёт откос.
      // el < 3.5 держал окна тёмными ещё несколько секунд после того, как ночной набор уже погас.
      if (night > 0.08) {
        for (const spot of spots) {
          spot.intensity = 0;
          spot.visible = false;
          if (spot.userData._dayDistance == null) spot.userData._dayDistance = spot.distance;
          spot.distance = 0;
          spot.layers.set(31);
        }
        return;
      }
      // Слабее прежнего: полный base высвечивал солнечную тень, особенно у горизонта.
      const day = el > 4 ? Math.max(0.12, Math.min(0.32, (el - 4) / 90)) : el > 0 ? 0.07 : 0.02;
      for (const spot of spots) {
        spot.visible = true;
        if (spot.userData._dayDistance != null) spot.distance = spot.userData._dayDistance;
        spot.layers.set(1);
        const next = spot.userData.base * day * (1 - night);
        spot.intensity = Math.max(1e-4, next);
      }
    },
  };
}
