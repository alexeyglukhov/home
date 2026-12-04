/**
 * Растровая 2D-маска пола для экскурсии.
 * Ячейка 3 см (точка); закрашенное = непроходимое (без dilate).
 * Огибание по сглаженной изокривой SDF ≈ NAV_RADIUS (10 см): box-blur поля
 * скругляет углы и узкие места, не «просто 10 см от зубчатой границы».
 * На контакте — касательная; скорость = |wish| · max(0, t̂·ŵ).
 * Угол касательной к wish не больше 90°: против хода в тупике не скользим.
 */

export const NAV_CELL = 0.03;
/** Мин. дистанция до закрашенного (сглаженная изокривая), м. */
export const NAV_RADIUS = 0.10;

/** Подшаги интегрирования внутри одного chunk. */
const MOVE_SUB = 5;
/** Проходов box-blur SDF — скругление изокривой (узкие места / углы). */
const SDF_SMOOTH_PASSES = 5;

/**
 * @param {{ cell?: number, radiusM?: number, pad?: number }} [opts]
 */
export function createNavMask(opts = {}) {
  const cell = opts.cell ?? NAV_CELL;
  /** clearance: sdf ≤ clearance — контакт / нельзя ближе. */
  const clearance = opts.radiusM ?? NAV_RADIUS;
  const pad = opts.pad ?? 1.0;

  let originX = 0;
  let originY = 0;
  let w = 0;
  let h = 0;
  /** @type {Uint8Array} */
  let occ = new Uint8Array(0);
  /** Signed distance at cell centers, meters; + свободно, − внутри. */
  /** @type {Float32Array} */
  let sdf = new Float32Array(0);

  function ixOf(x) {
    return Math.floor((x - originX) / cell);
  }
  function iyOf(y) {
    return Math.floor((y - originY) / cell);
  }
  function inBounds(ix, iy) {
    return ix >= 0 && iy >= 0 && ix < w && iy < h;
  }
  function at(ix, iy) {
    if (!inBounds(ix, iy)) return 0;
    return occ[iy * w + ix];
  }
  function setOcc(ix, iy, v) {
    if (!inBounds(ix, iy)) return;
    occ[iy * w + ix] = v;
  }

  /** Центр ячейки. */
  function cellCenter(ix, iy) {
    return [originX + (ix + 0.5) * cell, originY + (iy + 0.5) * cell];
  }

  /**
   * Заливка полигона: любая ячейка, пересечённая ребром или внутри — occupied.
   */
  function paintPoly(poly) {
    if (!poly || poly.length < 3) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of poly) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const ix0 = Math.max(0, ixOf(minX) - 1);
    const iy0 = Math.max(0, iyOf(minY) - 1);
    const ix1 = Math.min(w - 1, ixOf(maxX) + 1);
    const iy1 = Math.min(h - 1, iyOf(maxY) + 1);
    for (let iy = iy0; iy <= iy1; iy++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        if (at(ix, iy)) continue;
        const x0 = originX + ix * cell;
        const y0 = originY + iy * cell;
        const x1 = x0 + cell;
        const y1 = y0 + cell;
        if (pointInPoly(x0 + cell * 0.5, y0 + cell * 0.5, poly)
          || pointInPoly(x0, y0, poly)
          || pointInPoly(x1, y0, poly)
          || pointInPoly(x1, y1, poly)
          || pointInPoly(x0, y1, poly)) {
          setOcc(ix, iy, 1);
          continue;
        }
        if (polyHitsCell(poly, x0, y0, x1, y1)) setOcc(ix, iy, 1);
      }
    }
  }

  function polyHitsCell(poly, x0, y0, x1, y1) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if (segHitsAabb(a[0], a[1], b[0], b[1], x0, y0, x1, y1)) return true;
    }
    return false;
  }

  /**
   * Евклидов DT по квадратам расстояний (Felzenszwalb & Huttenlocher).
   * @param {boolean} toFree true — dist(occ→free); false — dist(free→occ)
   */
  function edtMeters(toFree) {
    const n = w * h;
    const INF = 1e12;
    /** @type {Float64Array} */
    const d2 = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const solid = occ[i] !== 0;
      // toFree: семена = free (dist из occ); иначе семена = occ (dist из free)
      const seed = toFree ? !solid : solid;
      d2[i] = seed ? 0 : INF;
    }
    const f = new Float64Array(Math.max(w, h));
    const d = new Float64Array(Math.max(w, h));
    const v = new Int32Array(Math.max(w, h));
    const z = new Float64Array(Math.max(w, h) + 1);
    for (let iy = 0; iy < h; iy++) {
      const row = iy * w;
      for (let ix = 0; ix < w; ix++) f[ix] = d2[row + ix];
      edt1d(f, w, v, z, d);
      for (let ix = 0; ix < w; ix++) d2[row + ix] = d[ix];
    }
    for (let ix = 0; ix < w; ix++) {
      for (let iy = 0; iy < h; iy++) f[iy] = d2[iy * w + ix];
      edt1d(f, h, v, z, d);
      for (let iy = 0; iy < h; iy++) d2[iy * w + ix] = d[iy];
    }
    const out = new Float32Array(n);
    const scale = cell * cell;
    for (let i = 0; i < n; i++) {
      const q = d2[i];
      out[i] = q >= INF * 0.5 ? 1e3 : Math.sqrt(Math.max(0, q) * scale);
    }
    return out;
  }

  /** 1D squared-distance transform: f[0..n) → out[0..n). */
  function edt1d(f, n, v, z, out) {
    let k = 0;
    v[0] = 0;
    z[0] = -1e20;
    z[1] = 1e20;
    for (let q = 1; q < n; q++) {
      let s = 0;
      for (;;) {
        const r = v[k];
        s = (f[q] + q * q - (f[r] + r * r)) / (2 * (q - r) || 1e-12);
        if (s > z[k]) break;
        k -= 1;
        if (k < 0) {
          k = 0;
          s = (f[q] + q * q - (f[v[0]] + v[0] * v[0])) / (2 * (q - v[0]) || 1e-12);
          break;
        }
      }
      k += 1;
      v[k] = q;
      z[k] = s;
      z[k + 1] = 1e20;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k += 1;
      const r = v[k];
      out[q] = (q - r) * (q - r) + f[r];
    }
  }

  function buildSdf() {
    const n = w * h;
    sdf = new Float32Array(n);
    if (n === 0) return;
    const toOcc = edtMeters(false);
    const toFree = edtMeters(true);
    const half = cell * 0.5;
    for (let i = 0; i < n; i++) {
      if (occ[i]) sdf[i] = -Math.max(0, toFree[i] - half);
      else sdf[i] = Math.max(0, toOcc[i] - half);
    }
    // сглаженная изокривая: углы и узкие места — плавная кривая, не ступеньки
    const tmp = new Float32Array(n);
    for (let pass = 0; pass < SDF_SMOOTH_PASSES; pass++) {
      for (let iy = 0; iy < h; iy++) {
        const row = iy * w;
        for (let ix = 0; ix < w; ix++) {
          const i0 = Math.max(0, ix - 1);
          const i1 = Math.min(w - 1, ix + 1);
          tmp[row + ix] = (sdf[row + i0] + sdf[row + ix] + sdf[row + i1]) / 3;
        }
      }
      for (let ix = 0; ix < w; ix++) {
        for (let iy = 0; iy < h; iy++) {
          const j0 = Math.max(0, iy - 1);
          const j1 = Math.min(h - 1, iy + 1);
          sdf[iy * w + ix] = (tmp[j0 * w + ix] + tmp[iy * w + ix] + tmp[j1 * w + ix]) / 3;
        }
      }
    }
  }

  /** Билинейная выборка сглаженного SDF (коллизия + огибание). */
  function sampleSdf(x, y) {
    if (w < 2 || h < 2 || !sdf || sdf.length < 4) return 1;
    const fx = (x - originX) / cell - 0.5;
    const fy = (y - originY) / cell - 0.5;
    let x0 = Math.floor(fx);
    let y0 = Math.floor(fy);
    let tx = fx - x0;
    let ty = fy - y0;
    if (x0 < 0) { tx += x0; x0 = 0; }
    if (y0 < 0) { ty += y0; y0 = 0; }
    if (x0 >= w - 1) { tx += x0 - (w - 2); x0 = w - 2; }
    if (y0 >= h - 1) { ty += y0 - (h - 2); y0 = h - 2; }
    tx = Math.min(1, Math.max(0, tx));
    ty = Math.min(1, Math.max(0, ty));
    const i00 = y0 * w + x0;
    const a = sdf[i00] * (1 - tx) + sdf[i00 + 1] * tx;
    const b = sdf[i00 + w] * (1 - tx) + sdf[i00 + w + 1] * tx;
    return a * (1 - ty) + b * ty;
  }

  /** ∇ сглаженного SDF → касательная ⊥ n. */
  function sampleGrad(x, y) {
    const e = Math.max(cell * 2, 0.05);
    const dx = sampleSdf(x + e, y) - sampleSdf(x - e, y);
    const dy = sampleSdf(x, y + e) - sampleSdf(x, y - e);
    return [dx / (2 * e), dy / (2 * e)];
  }

  function blockedXY(x, y) {
    return sampleSdf(x, y) <= clearance;
  }

  /** Держать точку снаружи кожи вдоль +∇sdf. */
  function keepOutside(x, y) {
    let cx = x;
    let cy = y;
    for (let i = 0; i < 6; i++) {
      const d = sampleSdf(cx, cy);
      if (d > clearance) return [cx, cy];
      const [gx, gy] = sampleGrad(cx, cy);
      const gl = Math.hypot(gx, gy) || 1;
      cx += (gx / gl) * Math.max(0.01, clearance - d + 0.005);
      cy += (gy / gl) * Math.max(0.01, clearance - d + 0.005);
    }
    return [cx, cy];
  }

  /**
   * После шага по касательной — на изокривую clearance (~10 см).
   * Сетка 1 см: можно тянуть к iso с обеих сторон без зацепа за зубцы.
   */
  function snapToSkin(x, y) {
    let cx = x;
    let cy = y;
    const target = clearance + 0.008;
    for (let i = 0; i < 6; i++) {
      const di = sampleSdf(cx, cy);
      const err = di - target;
      if (Math.abs(err) < 0.006) return [cx, cy];
      const [gx, gy] = sampleGrad(cx, cy);
      const gl = Math.hypot(gx, gy);
      if (gl < 1e-8) break;
      cx -= (gx / gl) * err * 0.9;
      cy -= (gy / gl) * err * 0.9;
    }
    return keepOutside(cx, cy);
  }

  /** Кривизна контура: расхождение нормалей слева/справа вдоль касательной. */
  function contourCornerness(x, y, onx, ony) {
    const side = Math.max(cell * 8, 0.08);
    const gL = sampleGrad(x - ony * side, y + onx * side);
    const gR = sampleGrad(x + ony * side, y - onx * side);
    const nL = Math.hypot(gL[0], gL[1]);
    const nR = Math.hypot(gR[0], gR[1]);
    if (nL < 1e-6 || nR < 1e-6) return 1;
    const aL = (gL[0] / nL) * onx + (gL[1] / nL) * ony;
    const aR = (gR[0] / nR) * onx + (gR[1] / nR) * ony;
    return Math.max(0, 1 - Math.min(aL, aR));
  }

  /**
   * @param {Array<[number, number]>[]} polys
   */
  function rebuild(polys) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let any = false;
    for (const poly of polys || []) {
      if (!poly || poly.length < 3) continue;
      any = true;
      for (const [x, y] of poly) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    if (!any) {
      originX = -pad;
      originY = -pad;
      w = Math.max(4, Math.ceil((2 * pad) / cell));
      h = w;
      occ = new Uint8Array(w * h);
      buildSdf();
      return;
    }
    originX = minX - pad;
    originY = minY - pad;
    w = Math.max(4, Math.ceil((maxX - minX + 2 * pad) / cell));
    h = Math.max(4, Math.ceil((maxY - minY + 2 * pad) / cell));
    occ = new Uint8Array(w * h);
    for (const poly of polys) paintPoly(poly);
    buildSdf();
  }

  function segmentClear(x0, y0, x1, y1) {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(1, Math.ceil(dist / Math.max(cell * 4, 0.04)));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      if (blockedXY(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)) return false;
    }
    return true;
  }

  /** Вытолкнуть вдоль +∇sdf в свободу. */
  function pushOut(x, y) {
    let cx = x;
    let cy = y;
    for (let i = 0; i < 24; i++) {
      const d = sampleSdf(cx, cy);
      if (d > clearance) return [cx, cy];
      const [gx, gy] = sampleGrad(cx, cy);
      const gl = Math.hypot(gx, gy);
      if (gl < 1e-8) {
        const i0 = ixOf(cx);
        const j0 = iyOf(cy);
        for (let r = 1; r < Math.max(w, h); r++) {
          for (let dy = -r; dy <= r; dy++) {
            for (let dx = -r; dx <= r; dx++) {
              if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
              const ix = i0 + dx;
              const iy = j0 + dy;
              if (!inBounds(ix, iy) || occ[iy * w + ix]) continue;
              const [px, py] = cellCenter(ix, iy);
              if (sampleSdf(px, py) > clearance) return [px, py];
            }
          }
        }
        return [cx, cy];
      }
      const step = Math.max(0.015, clearance - d + 0.01);
      cx += (gx / gl) * step;
      cy += (gy / gl) * step;
    }
    return [cx, cy];
  }

  /**
   * Касательная между кадрами. Без неё crawl ±T каждый кадр flip → пинг-понг
   * на месте у стены (особенно когда SDF-нормаль испорчена соседним AABB).
   */
  let slideTx = 0;
  let slideTy = 0;
  let hasSlideT = false;

  /**
   * Огибание по изокривой SDF:
   * slide = wish − n(wish·n) при wish внутрь; |v| = |wish|·max(0, t̂·ŵ).
   * Касательная только при t·wish ≥ 0 (отклонение ≤ 90°). В тупике
   * обратная касательная не берётся — стоп, а не ход назад вдоль другой стены.
   * На скруглённом угле / «лобе» — crawl ±T по коже, но тоже только вперёд
   * (без раннего head-on break: иначе стоп при ещё скользящем угле у окна).
   * Глубоко внутри solid (sdf < −0.25·cell): полный wish в любом направлении.
   * На коже / снаружи — столкновение; войти в непроходимое нельзя.
   */
  function moveOnce(x, y, dx, dy) {
    const wishLen = Math.hypot(dx, dy);
    if (wishLen < 1e-9) return { x, y, moved: 0, slid: false };
    // Явно внутри непроходимого (не граница кожи) — выход любым wish.
    const INSIDE_FREE = -Math.max(cell * 2, 0.02);
    if (sampleSdf(x, y) < INSIDE_FREE) {
      hasSlideT = false;
      return { x: x + dx, y: y + dy, moved: wishLen, slid: false };
    }
    // На коже контакта — вытолкнуть на свободную сторону, дальше обычный ход.
    if (sampleSdf(x, y) <= clearance) {
      const [px, py] = pushOut(x, y);
      x = px;
      y = py;
    }
    const wx = dx / wishLen;
    const wy = dy / wishLen;
    let cx = x;
    let cy = y;
    let anySlid = false;
    const subLen = wishLen / MOVE_SUB;
    /** @type {[number, number]|null} */
    let lastT = hasSlideT ? [slideTx, slideTy] : null;
    /** Меньше нуля — уже разворот относительно wish. Шум сетки, не «назад». */
    const MIN_DOT = -1e-3;
    function stepNotReverse(got) {
      if (!got) return false;
      const pdx = got[0] - cx;
      const pdy = got[1] - cy;
      const plen = Math.hypot(pdx, pdy);
      if (plen < 1e-6) return false;
      return (pdx * wx + pdy * wy) / plen >= MIN_DOT;
    }

    /**
     * Шаг вдоль касательной по коже изокривой.
     * @param {number} tx
     * @param {number} ty
     * @param {number} scale множитель |wish|
     */
    function tryTangent(tx, ty, scale) {
      if (scale <= 1e-4) return null;
      let dist = subLen * Math.min(1, Math.max(0, scale));
      // уже скользим — не даём шагу сжаться до дрожи на стыке (1 см сетка)
      if (lastT) dist = Math.max(dist, 0.02);
      if (dist < 1e-8) return null;
      let nx = cx + tx * dist;
      let ny = cy + ty * dist;
      // микроступенька: peel по нормали, снова по T
      if (sampleSdf(nx, ny) <= clearance) {
        const [gx, gy] = sampleGrad(cx, cy);
        const gl = Math.hypot(gx, gy) || 1;
        for (const peel of [0.015, 0.03, 0.05]) {
          const ax = cx + (gx / gl) * peel;
          const ay = cy + (gy / gl) * peel;
          const px = ax + tx * dist;
          const py = ay + ty * dist;
          if (sampleSdf(px, py) > clearance) {
            nx = px;
            ny = py;
            break;
          }
        }
        if (sampleSdf(nx, ny) <= clearance) return null;
      }
      return snapToSkin(nx, ny);
    }

    for (let s = 0; s < MOVE_SUB; s++) {
      const sdx = wx * subLen;
      const sdy = wy * subLen;
      let nx = cx + sdx;
      let ny = cy + sdy;
      if (sampleSdf(nx, ny) > clearance) {
        // свободный ход / препятствие отступило
        cx = nx;
        cy = ny;
        lastT = null;
        continue;
      }
      anySlid = true;
      let [gx, gy] = sampleGrad(cx + sdx * 0.25, cy + sdy * 0.25);
      let gl = Math.hypot(gx, gy);
      if (gl < 1e-8) {
        const g2 = sampleGrad(cx, cy);
        gx = g2[0];
        gy = g2[1];
        gl = Math.hypot(gx, gy);
        if (gl < 1e-8) break;
      }
      const onx = gx / gl;
      const ony = gy / gl;
      const into = sdx * onx + sdy * ony;
      // цель в коже: всегда огибать. На зубце n·wish может быть ≥0 — не continue.
      let sx = sdx - onx * Math.min(0, into);
      let sy = sdy - ony * Math.min(0, into);
      // если wish почти вдоль/от стены, а клетка всё ещё занята — касательная ±T
      let sl = Math.hypot(sx, sy);
      let placed = null;
      if (sl > 1e-8) {
        let tx = sx / sl;
        let ty = sy / sl;
        let proj = tx * wx + ty * wy;
        // lastT гасит пинг-понг, но не разворачивает ход против wish.
        if (lastT && tx * lastT[0] + ty * lastT[1] < 0 && -proj >= MIN_DOT) {
          tx = -tx;
          ty = -ty;
          proj = -proj;
        }
        if (proj >= MIN_DOT) {
          const scale = Math.max(Math.max(0, proj), into < -1e-8 ? 0.18 : 0.28);
          const got = tryTangent(tx, ty, scale);
          if (got && stepNotReverse(got)) {
            placed = got;
            lastT = [tx, ty];
          }
        }
      }
      if (!placed) {
        const corner = contourCornerness(cx, cy, onx, ony);
        // Всегда пробуем ±T (crawl), но только с t·wish ≥ 0.
        // Не стопать по «лобу» до попытки: рядом мебель/пирс SDF-нормаль
        // может стать ≈−wish (tan≈0), хотя стена ещё скользящая.
        // Обратная касательная (угол > 90°) в тупике не выбирается.
        const crawl = 0.35 + 0.35 * Math.min(1, Math.max(corner, 0.35));
        const cands = lastT
          ? [lastT, [-ony, onx], [ony, -onx]]
          : [[-ony, onx], [ony, -onx]];
        let best = null;
        let bestScore = -Infinity;
        let bestT = null;
        for (const [tx, ty] of cands) {
          const proj = tx * wx + ty * wy;
          if (proj < MIN_DOT) continue;
          const scale = Math.max(proj, crawl);
          const got = tryTangent(tx, ty, scale);
          if (!got || !stepNotReverse(got)) continue;
          const progress = (got[0] - cx) * wx + (got[1] - cy) * wy;
          const consist = lastT ? (tx * lastT[0] + ty * lastT[1]) : 0;
          const score = progress * 5 + proj * 2 + consist * 3;
          if (score > bestScore) {
            bestScore = score;
            best = got;
            bestT = [tx, ty];
          }
        }
        placed = best;
        if (bestT) lastT = bestT;
      }
      if (!placed) break;
      cx = placed[0];
      cy = placed[1];
    }
    if (anySlid && lastT) {
      slideTx = lastT[0];
      slideTy = lastT[1];
      hasSlideT = true;
    } else if (!anySlid) {
      hasSlideT = false;
    }
    return { x: cx, y: cy, moved: Math.hypot(cx - x, cy - y), slid: anySlid };
  }

  /**
   * Шаг кадра: куски ≤ ~5 см (не cell/2 — при 1 см иначе слишком много подшагов).
   * @returns {{ x: number, y: number, moved: number, slid: boolean }}
   */
  function move(x, y, dx, dy) {
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-9) return { x, y, moved: 0, slid: false };
    const maxChunk = Math.max(cell * 4, 0.05);
    if (dist <= maxChunk + 1e-9) return moveOnce(x, y, dx, dy);
    const n = Math.ceil(dist / maxChunk);
    const sx = dx / n;
    const sy = dy / n;
    let cx = x;
    let cy = y;
    let total = 0;
    let anySlid = false;
    for (let i = 0; i < n; i++) {
      const r = moveOnce(cx, cy, sx, sy);
      total += r.moved;
      if (r.slid) anySlid = true;
      if (r.moved < 1e-8) break;
      cx = r.x;
      cy = r.y;
    }
    return { x: cx, y: cy, moved: total, slid: anySlid };
  }

  function snapshot() {
    return {
      cell,
      radiusM: clearance,
      originX,
      originY,
      w,
      h,
      occupied: occ.slice(),
    };
  }

  return {
    cell,
    radiusM: clearance,
    rebuild,
    blocked: blockedXY,
    move,
    pushOut,
    segmentClear,
    snapshot,
    sampleSdf,
    sampleGrad,
    /** @private test helpers */
    _at: at,
    _ixOf: ixOf,
    _iyOf: iyOf,
    _dims: () => ({ originX, originY, w, h, cell }),
  };
}

function pointInPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if (((yi > py) !== (yj > py))
      && (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-15) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function segHitsAabb(ax, ay, bx, by, x0, y0, x1, y1) {
  if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1
    || Math.max(ay, by) < y0 || Math.min(ay, by) > y1) {
    if (ax >= x0 && ax <= x1 && ay >= y0 && ay <= y1) return true;
    if (bx >= x0 && bx <= x1 && by >= y0 && by <= y1) return true;
    return false;
  }
  if (ax >= x0 && ax <= x1 && ay >= y0 && ay <= y1) return true;
  if (bx >= x0 && bx <= x1 && by >= y0 && by <= y1) return true;
  for (let i = 1; i <= 4; i++) {
    const t = i / 5;
    const x = ax + (bx - ax) * t;
    const y = ay + (by - ay) * t;
    if (x >= x0 && x <= x1 && y >= y0 && y <= y1) return true;
  }
  return clipHits(ax, ay, bx, by, x0, y0, x1, y1);
}

function clipHits(ax, ay, bx, by, x0, y0, x1, y1) {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const checks = [
    [-dx, ax - x0],
    [dx, x1 - ax],
    [-dy, ay - y0],
    [dy, y1 - ay],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-15) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
  }
  return t0 <= t1;
}
