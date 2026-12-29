/**
 * Движение персонажа: стойка, шаг, бег, ход назад и приставной шаг.
 * Все модели собраны на одном скелете: в покое повороты костей нулевые,
 * лицо смотрит в +Z, левая сторона тела в +X. Расчёт идёт в осях модели.
 */
import * as THREE from "three";

const GAITS = ["stroll", "walk", "brisk", "jog", "run", "sprint"];
const BACK_GAITS = ["stroll", "walk", "brisk"];
const TAU = Math.PI * 2;
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);

const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _e = new THREE.Euler(0, 0, 0, "YXZ");

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { const u = clamp(t, 0, 1); return u * u * (3 - 2 * u); };
const damp = (rate, dt) => 1 - Math.exp(-rate * dt);
export function wrapAngle(a) {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

function makePose(n) {
  return { hip: new THREE.Vector3(), q: Array.from({ length: n }, () => new THREE.Quaternion()) };
}

function copyPose(dst, src) {
  dst.hip.copy(src.hip);
  for (let i = 0; i < dst.q.length; i += 1) dst.q[i].copy(src.q[i]);
  return dst;
}

function blendPose(dst, src, t) {
  if (t <= 0) return dst;
  if (t >= 1) return copyPose(dst, src);
  dst.hip.lerp(src.hip, t);
  for (let i = 0; i < dst.q.length; i += 1) dst.q[i].slerp(src.q[i], t);
  return dst;
}

/** Скелет модели в порядке обхода: родитель всегда раньше потомка. */
export function createRig(model) {
  const bones = [];
  model.traverse((obj) => { if (obj.isBone && /^mixamorig/.test(obj.name)) bones.push(obj); });
  const index = new Map(bones.map((b, i) => [b.name.slice(9), i]));
  const parent = bones.map((b) => bones.indexOf(b.parent));
  const offset = bones.map((b) => b.position.clone());
  const rest = [];
  bones.forEach((b, i) => rest.push(parent[i] < 0 ? offset[i].clone() : offset[i].clone().add(rest[parent[i]])));
  const at = (name) => index.get(name);
  const leg = (side, sign) => {
    const up = at(`${side}UpLeg`);
    const low = at(`${side}Leg`);
    const foot = at(`${side}Foot`);
    const toe = at(`${side}ToeBase`);
    const l1 = offset[low].length();
    const l2 = offset[foot].length();
    return {
      sign, up, low, foot, toe, l1, l2, len: l1 + l2,
      d1: offset[low].clone().normalize(),
      d2: offset[foot].clone().normalize(),
      ankle: rest[foot].y,
      arm: at(`${side}Arm`),
      fore: at(`${side}ForeArm`),
    };
  };
  const blinkers = [];
  model.traverse((obj) => {
    if (obj.morphTargetDictionary && obj.morphTargetDictionary.blink !== undefined) blinkers.push(obj);
  });
  return {
    model, bones, index, parent, offset, rest, at, blinkers,
    n: bones.length,
    wq: bones.map(() => new THREE.Quaternion()),
    wp: bones.map(() => new THREE.Vector3()),
    legs: [leg("Left", 1), leg("Right", -1)],
    upper: bones.map((b) => /Spine|Neck|Head|Shoulder|Arm|Hand/.test(b.name)),
    arms: bones.map((b) => /Shoulder|Arm|Hand/.test(b.name)),
  };
}

/** Прямая кинематика в осях модели. */
function fk(rig, pose) {
  for (let i = 0; i < rig.n; i += 1) {
    const p = rig.parent[i];
    if (p < 0) {
      rig.wq[i].copy(pose.q[i]);
      rig.wp[i].copy(pose.hip);
    } else {
      rig.wq[i].multiplyQuaternions(rig.wq[p], pose.q[i]);
      rig.wp[i].copy(rig.offset[i]).applyQuaternion(rig.wq[p]).add(rig.wp[p]);
    }
  }
}

function setWorldQ(rig, pose, i, q) {
  const p = rig.parent[i];
  if (p < 0) pose.q[i].copy(q);
  else pose.q[i].copy(rig.wq[p]).invert().multiply(q);
  rig.wq[i].copy(q);
}

/** Довернуть кость вокруг оси модели. */
function turnBone(rig, pose, i, axis, angle) {
  if (Math.abs(angle) < 1e-5) return;
  const p = rig.parent[i];
  _q.setFromAxisAngle(axis, angle);
  if (p >= 0) {
    _q2.copy(rig.wq[p]).invert();
    _q.premultiply(_q2).multiply(rig.wq[p]);
  }
  pose.q[i].premultiply(_q);
}

function applyPose(rig, pose) {
  rig.bones[0].position.copy(pose.hip);
  for (let i = 0; i < rig.n; i += 1) rig.bones[i].quaternion.copy(pose.q[i]);
}

/** Двухзвенная нога: колено смотрит в сторону pole. */
function solveLeg(rig, pose, leg, target, pole, footQ) {
  const hip = rig.wp[leg.up];
  const axis = _v.subVectors(target, hip);
  let d = axis.length();
  if (d < 1e-5) return;
  axis.multiplyScalar(1 / d);
  d = clamp(d, Math.abs(leg.l1 - leg.l2) + 0.05, leg.len * 0.998);
  const along = (leg.l1 * leg.l1 + d * d - leg.l2 * leg.l2) / (2 * d);
  const out = Math.sqrt(Math.max(0, leg.l1 * leg.l1 - along * along));
  const bend = _v2.copy(pole).addScaledVector(axis, -pole.dot(axis));
  if (bend.lengthSq() < 1e-8) bend.set(0, 0, 1);
  bend.normalize();
  const knee = _v3.copy(axis).multiplyScalar(along).addScaledVector(bend, out).normalize();
  _q3.setFromUnitVectors(leg.d1, knee);
  setWorldQ(rig, pose, leg.up, _q3);
  rig.wp[leg.low].copy(hip).addScaledVector(knee, leg.l1);
  const shin = _v3.copy(hip).addScaledVector(axis, d).sub(rig.wp[leg.low]).normalize();
  _q3.setFromUnitVectors(leg.d2, shin);
  setWorldQ(rig, pose, leg.low, _q3);
  rig.wp[leg.foot].copy(rig.wp[leg.low]).addScaledVector(shin, leg.l2);
  setWorldQ(rig, pose, leg.foot, footQ);
  pose.q[leg.toe].identity();
}

/** Набор клипов, пересчитанный под скелет модели. */
export function bindMoves(rig, gltf) {
  const src = {};
  gltf.scene.traverse((o) => { if (/^mixamorig/.test(o.name)) src[o.name.slice(9)] = o.position; });
  const srcLeg = src.LeftLeg.length() + src.LeftFoot.length();
  const k = rig.legs[0].len / srcLeg;
  const srcHip = src.Hips;
  const defs = gltf.parser?.json?.animations || [];
  const moves = {};
  for (const clip of gltf.animations) {
    const def = defs.find((a) => a.name === clip.name);
    const tracks = new Array(rig.n).fill(null);
    let hip = null;
    let times = null;
    for (const tr of clip.tracks) {
      const dot = tr.name.lastIndexOf(".");
      const i = rig.index.get(tr.name.slice(9, dot));
      if (i === undefined) continue;
      times = tr.times;
      if (tr.name.endsWith(".position")) hip = tr.values;
      else tracks[i] = tr.values;
    }
    const count = times.length;
    const hips = new Float32Array(count * 3);
    for (let f = 0; f < count; f += 1) {
      hips[f * 3] = hip[f * 3] * k;
      hips[f * 3 + 1] = rig.rest[0].y + (hip[f * 3 + 1] - srcHip.y) * k;
      hips[f * 3 + 2] = hip[f * 3 + 2] * k;
    }
    const stride = (def?.extras?.stride || 0) * k;
    moves[clip.name] = { name: clip.name, dur: clip.duration, count, tracks, hips, stride, speed: stride / clip.duration };
  }
  for (const m of Object.values(moves)) prepareMove(rig, m);
  return moves;
}

function sample(m, u, pose) {
  const span = m.count - 1;
  const x = (u - Math.floor(u)) * span;
  const a = Math.min(span - 1, Math.floor(x));
  const t = x - a;
  const h = m.hips;
  pose.hip.set(lerp(h[a * 3], h[a * 3 + 3], t), lerp(h[a * 3 + 1], h[a * 3 + 4], t), lerp(h[a * 3 + 2], h[a * 3 + 5], t));
  for (let i = 0; i < m.tracks.length; i += 1) {
    const tr = m.tracks[i];
    if (!tr) { pose.q[i].identity(); continue; }
    pose.q[i].fromArray(tr, a * 4);
    _q.fromArray(tr, a * 4 + 4);
    pose.q[i].slerp(_q, t);
  }
  return pose;
}

function yawOf(q) {
  _v.set(0, 0, 1).applyQuaternion(q);
  return Math.atan2(_v.x, _v.z);
}

/** Успокаивает клип: меньше качания и наклона, голова держится ровно над тазом. */
function prepareMove(rig, m) {
  const pose = makePose(rig.n);
  const span = m.count - 1;
  const frames = [];
  const mean = new THREE.Vector3();
  let yawSin = 0;
  let yawCos = 0;
  let pitch = 0;
  const chest = rig.at("Spine2");
  const head = rig.at("Head");
  const neck = rig.at("Neck");
  const spine = rig.at("Spine");
  const spine1 = rig.at("Spine1");
  for (let f = 0; f < span; f += 1) {
    sample(m, f / span, pose);
    frames.push(copyPose(makePose(rig.n), pose));
    mean.add(pose.hip);
    fk(rig, pose);
    const yaw = yawOf(rig.wq[0]);
    yawSin += Math.sin(yaw);
    yawCos += Math.cos(yaw);
    _v.set(0, 1, 0).applyQuaternion(rig.wq[chest]);
    pitch += Math.atan2(_v.z, _v.y);
  }
  mean.multiplyScalar(1 / span);
  pitch /= span;
  const meanYaw = Math.atan2(yawSin, yawCos);
  const moving = m.stride > 0;
  const fast = clamp((m.speed - 1.5) / 3.5, 0, 1);
  const sway = moving ? lerp(0.7, 0.45, fast) : 0.3;
  const bob = moving ? lerp(0.85, 0.5, fast) : 0.4;
  // Сильный наклон на беге заводит голову в камеру.
  const unlean = moving ? Math.max(0, pitch - 0.1) * 0.65 : 0;
  let headZ = 0;
  let low = Infinity;
  for (const fr of frames) {
    fr.hip.x = (fr.hip.x - mean.x) * sway;
    fr.hip.y = mean.y + (fr.hip.y - mean.y) * bob;
    fr.hip.z = (fr.hip.z - mean.z) * sway;
    fr.q[0].premultiply(_q.setFromAxisAngle(Y, -meanYaw));
    if (unlean > 0) {
      fk(rig, fr);
      turnBone(rig, fr, spine, X, -unlean * 0.5);
      fk(rig, fr);
      turnBone(rig, fr, spine1, X, -unlean * 0.5);
    }
    fk(rig, fr);
    // Шея и голова смотрят вперёд и держат горизонт.
    _e.setFromQuaternion(rig.wq[chest], "YXZ");
    const cy = _e.y * 0.35;
    const cp = clamp(_e.x, -0.1, 0.3) * 0.3;
    setWorldQ(rig, fr, neck, _q.setFromEuler(_e.set(cp, cy, 0, "YXZ")));
    setWorldQ(rig, fr, head, _q.setFromEuler(_e.set(cp * 0.3, cy * 0.5, 0, "YXZ")));
    fk(rig, fr);
    headZ += rig.wp[head].z;
    for (const leg of rig.legs) low = Math.min(low, rig.wp[leg.foot].y - leg.ankle);
  }
  headZ /= span;
  // Голова остаётся над корнем, стопы касаются пола.
  const back = clamp(headZ - 0.02, 0, 0.16);
  const lift = clamp(-low, -0.06, 0.06);
  for (let i = 0; i < rig.n; i += 1) m.tracks[i] = new Float32Array(m.count * 4);
  for (let f = 0; f <= span; f += 1) {
    const fr = frames[f % span];
    m.hips[f * 3] = fr.hip.x;
    m.hips[f * 3 + 1] = fr.hip.y + lift;
    m.hips[f * 3 + 2] = fr.hip.z - back;
    for (let i = 0; i < rig.n; i += 1) fr.q[i].toArray(m.tracks[i], f * 4);
  }
}

/** Пара соседних походок и доля второй для заданной скорости. */
function pickGait(list, speed) {
  if (speed <= list[0].speed) return [list[0], list[0], 0];
  for (let i = 0; i < list.length - 1; i += 1) {
    const a = list[i];
    const b = list[i + 1];
    if (speed <= b.speed) {
      const t = (speed - a.speed) / (b.speed - a.speed);
      // Шаг и бег смешиваются на коротком участке: полушаг-полубег выглядит странно.
      const edge = a.name === "brisk" && b.name === "jog";
      return [a, b, edge ? smooth((t - 0.3) / 0.4) : smooth(t)];
    }
  }
  const last = list[list.length - 1];
  return [last, last, 0];
}

/**
 * Контроллер движения. Вход каждого кадра:
 * x, z - место тела в мире; yaw - куда смотрит камера;
 * moveX, moveZ - сдвиг за кадр; intent - "forward" | "back" | "side" | "".
 */
export function createMotion(rig, moves, scale) {
  const fwdList = GAITS.map((g) => moves[g]).filter(Boolean);
  const backList = BACK_GAITS.map((g) => moves[g]).filter(Boolean);
  const idle = makePose(rig.n);
  const loco = makePose(rig.n);
  const tmp = makePose(rig.n);
  const out = makePose(rig.n);
  const from = makePose(rig.n);
  const base = makePose(rig.n);
  sample(moves.idle, 0, base);
  fk(rig, base);
  const home = rig.legs.map((leg) => new THREE.Vector3(rig.wp[leg.foot].x, leg.ankle, rig.wp[leg.foot].z));
  const homeQ = rig.legs.map((leg) => rig.wq[leg.foot].clone());
  const baseHipY = base.hip.y;
  const legLen = rig.legs[0].len;

  const feet = rig.legs.map(() => ({
    w: new THREE.Vector3(), // опора в мире (x, z)
    start: new THREE.Vector3(),
    cur: new THREE.Vector3(),
    lift: 0,
    t: 1,
    dur: 0.3,
    yaw: 0,
  }));
  const S = {
    mode: "idle",
    bodyYaw: 0,
    ready: false,
    speed: 0,
    gaitSpeed: 0,
    dirX: 0,
    dirZ: 1,
    phase: 0,
    clock: 0,
    still: 0,
    blend: 1,
    blendDur: 0.25,
    nextFoot: 0,
    turning: false,
    lean: 0,
    glance: 0,
    glanceTo: 0,
    glanceAt: 2,
    blinkAt: 2.5,
    headYaw: 0,
    side: 1,
    sidePhase: 0,
    x: 0,
    z: 0,
  };
  const tgt = [new THREE.Vector3(), new THREE.Vector3()];
  const footQ = [new THREE.Quaternion(), new THREE.Quaternion()];
  const pole = new THREE.Vector3();

  function toWorld(v, dst) {
    const c = Math.cos(S.bodyYaw);
    const s = Math.sin(S.bodyYaw);
    return dst.set(S.x + (v.x * c + v.z * s) * scale, 0, S.z + (-v.x * s + v.z * c) * scale);
  }
  function toLocal(w, dst) {
    const c = Math.cos(S.bodyYaw);
    const s = Math.sin(S.bodyYaw);
    const dx = (w.x - S.x) / scale;
    const dz = (w.z - S.z) / scale;
    return dst.set(dx * c - dz * s, 0, dx * s + dz * c);
  }

  function plantFromPose(pose) {
    fk(rig, pose);
    rig.legs.forEach((leg, i) => {
      const f = feet[i];
      toWorld(rig.wp[leg.foot], f.w);
      f.cur.copy(f.w);
      f.lift = Math.max(0, rig.wp[leg.foot].y - leg.ankle);
      f.fresh = false;
      f.yaw = S.bodyYaw;
      f.t = 1;
      if (f.lift > 0.02) {
        f.start.copy(f.w);
        f.lift0 = f.lift;
        f.t = 0;
        f.dur = 0.22;
        toWorld(home[i], f.w);
      } else f.lift = 0;
    });
  }

  function setMode(mode, dur = 0.25) {
    if (S.mode === mode) return;
    copyPose(from, out);
    S.blend = 0;
    S.blendDur = dur;
    if (mode === "fwd" || mode === "back") {
      // Начинаем с той фазы, где стопы ближе всего к текущим.
      fk(rig, out);
      const zl = rig.wp[rig.legs[0].foot].z - rig.wp[rig.legs[1].foot].z;
      S.phase = Math.abs(zl) < 0.08 ? (S.nextFoot ? 0.75 : 0.25) : (zl > 0 ? 0.05 : 0.55);
      S.nextFoot ^= 1;
      S.gaitSpeed = Math.max(S.gaitSpeed, 0.6);
    } else {
      plantFromPose(out);
      if (mode === "side") startSide();
    }
    S.mode = mode;
  }

  function startSide() {
    S.sidePhase = 0;
    for (const f of feet) { f.w.copy(f.cur); f.t = 1; f.fresh = true; f.lift0 = f.lift; }
  }

  function stepFoot(i, dur) {
    const f = feet[i];
    f.start.copy(f.cur);
    f.lift0 = f.lift;
    f.t = 0;
    f.dur = dur;
    S.nextFoot = i ^ 1;
  }

  const goal = new THREE.Vector3();
  const loc = new THREE.Vector3();

  /**
   * Приставной шаг. Цикл идёт по пройденному пути: ведущая нога отходит
   * в сторону, вторая приставляется. Опорная стопа стоит на месте в мире.
   */
  function updateSideFeet(dist) {
    const v = S.speed / scale;
    const k = clamp(v / 2.2, 0, 1);
    // На быстром ходу доля опоры меньше: появляется короткий подскок.
    const duty = lerp(0.54, 0.38, k);
    const span = lerp(0.18, 0.26, k); // путь тела за одну опору
    const half = 0.055 + span / 2;
    const cycle = span / duty;
    S.sidePhase = (S.sidePhase + Math.min(dist / scale / cycle, 0.2)) % 1;
    for (let i = 0; i < 2; i += 1) {
      const f = feet[i];
      const lead = rig.legs[i].sign === S.side;
      // Цикл начинается с переноса ведущей ноги.
      const u = (S.sidePhase + duty + (lead ? 0 : 0.5)) % 1;
      loc.set(rig.legs[i].sign * half, 0, 0);
      if (u < duty) {
        if (f.t < 1) {
          loc.x += S.side * span * (0.5 - u / duty);
          toWorld(loc, f.w);
          f.t = 1;
        }
        f.cur.copy(f.w);
        f.lift = 0;
      } else {
        const s = (u - duty) / (1 - duty);
        if (f.t >= 1 || f.fresh) {
          f.start.copy(f.cur);
          f.s0 = s;
          f.lift0 = f.lift;
          f.fresh = false;
        }
        const q = clamp((s - f.s0) / Math.max(0.05, 1 - f.s0), 0, 1);
        f.t = Math.min(q, 0.999);
        loc.x += S.side * (span / 2 + (1 - s) * (1 - duty) * cycle);
        toWorld(loc, goal);
        const e = smooth(q);
        f.cur.lerpVectors(f.start, goal, e);
        f.lift = f.lift0 * (1 - e) + Math.sin(Math.PI * q) * lerp(0.05, 0.09, k);
      }
      f.yaw = S.bodyYaw;
      toLocal(f.cur, tgt[i]);
      tgt[i].y = rig.legs[i].ankle + f.lift;
    }
    separate();
    return k;
  }

  function separate() {
    // Ноги не скрещиваются: между стопами остаётся зазор.
    const gap = tgt[0].x - tgt[1].x;
    if (gap < 0.1) {
      const fix = (0.1 - gap) / 2;
      tgt[0].x += fix;
      tgt[1].x -= fix;
    }
  }

  /** На месте стопы стоят в мире и переступают по одной, когда тело повернулось. */
  function updateFeet(dt) {
    const busy = feet.some((f) => f.t < 1);
    if (!busy) {
      let pick = -1;
      let worst = 0;
      for (let i = 0; i < 2; i += 1) {
        toWorld(home[i], goal);
        const err = Math.hypot(goal.x - feet[i].w.x, goal.z - feet[i].w.z);
        const twist = Math.abs(wrapAngle(feet[i].yaw - S.bodyYaw));
        let score = Math.max(err / 0.07, twist / 0.5);
        if (i === S.nextFoot) score *= 1.15;
        if (score > 1 && score > worst) { worst = score; pick = i; }
      }
      if (pick >= 0) stepFoot(pick, 0.24);
    }
    for (let i = 0; i < 2; i += 1) {
      const f = feet[i];
      if (f.t < 1) {
        f.t = Math.min(1, f.t + dt / f.dur);
        toWorld(home[i], goal);
        const u = smooth(f.t);
        f.cur.lerpVectors(f.start, goal, u);
        const h = 0.045;
        f.lift = (f.lift0 || 0) * (1 - u) + Math.sin(Math.PI * f.t) * h;
        f.yaw += wrapAngle(S.bodyYaw - f.yaw) * Math.max(u, damp(14, dt));
        if (f.t >= 1) { f.w.copy(goal); f.cur.copy(goal); f.lift = 0; f.yaw = S.bodyYaw; }
      } else {
        f.cur.copy(f.w);
        f.lift = Math.max(0, f.lift - dt * 0.5);
      }
      toLocal(f.cur, tgt[i]);
      tgt[i].y = rig.legs[i].ankle + f.lift;
    }
    separate();
  }

  function solveFeet(pose) {
    // Таз опускается ровно настолько, чтобы обе ноги доставали до опор.
    let drop = 0;
    fk(rig, pose);
    for (let i = 0; i < 2; i += 1) {
      const leg = rig.legs[i];
      const h = rig.wp[leg.up];
      const t = tgt[i];
      let dx = t.x - h.x;
      let dz = t.z - h.z;
      const flat = Math.hypot(dx, dz);
      const maxFlat = leg.len * 0.5;
      if (flat > maxFlat) {
        dx *= maxFlat / flat;
        dz *= maxFlat / flat;
        t.x = h.x + dx;
        t.z = h.z + dz;
        if (feet[i].t >= 1) { toWorld(t, feet[i].w); feet[i].cur.copy(feet[i].w); }
      }
      const L = leg.len * 0.985;
      const maxUp = Math.sqrt(Math.max(0.01, L * L - dx * dx - dz * dz));
      drop = Math.max(drop, h.y - t.y - maxUp);
    }
    S.drop = lerp(S.drop || 0, Math.min(drop, 0.1), damp(drop > (S.drop || 0) ? 30 : 8, S.dt || 0.016));
    pose.hip.y -= S.drop;
    fk(rig, pose);
    for (let i = 0; i < 2; i += 1) {
      const leg = rig.legs[i];
      const rel = clamp(wrapAngle(feet[i].yaw - S.bodyYaw), -0.7, 0.7);
      footQ[i].setFromAxisAngle(Y, rel).multiply(homeQ[i]);
      if (feet[i].lift > 0.005) footQ[i].multiply(_q2.setFromAxisAngle(X, feet[i].lift * 1.5));
      pole.set(leg.sign * 0.15 + Math.sin(rel), 0, Math.cos(rel));
      solveLeg(rig, pose, leg, tgt[i], pole, footQ[i]);
    }
  }

  function reset(x, z, yaw) {
    S.x = x;
    S.z = z;
    S.bodyYaw = yaw;
    S.ready = true;
    S.mode = "idle";
    S.speed = 0;
    S.gaitSpeed = 0;
    S.blend = 1;
    S.turning = false;
    S.lean = 0;
    S.drop = 0;
    S.headYaw = 0;
    copyPose(out, base);
    for (let i = 0; i < 2; i += 1) {
      const f = feet[i];
      toWorld(home[i], f.w);
      f.cur.copy(f.w);
      f.lift = 0;
      f.lift0 = 0;
      f.fresh = false;
      f.t = 1;
      f.yaw = yaw;
    }
    applyPose(rig, out);
  }

  function update(dt, inp) {
    if (!S.ready || Math.hypot(inp.x - S.x, inp.z - S.z) > 2.5) reset(inp.x, inp.z, inp.yaw);
    S.x = inp.x;
    S.z = inp.z;
    if (dt <= 0) return S.bodyYaw;
    S.clock += dt;
    S.dt = dt;
    const dist = Math.hypot(inp.moveX, inp.moveZ);
    const raw = dist / dt;
    const moving = S.mode === "idle" ? raw > 0.12 : raw > 0.06;
    S.speed = lerp(S.speed, raw, damp(raw > S.speed ? 10 : 14, dt));
    if (dist > 1e-5 && moving) {
      const nx = inp.moveX / dist;
      const nz = inp.moveZ / dist;
      const k = S.mode === "idle" ? 1 : damp(12, dt);
      S.dirX = lerp(S.dirX, nx, k);
      S.dirZ = lerp(S.dirZ, nz, k);
    }
    const rel = wrapAngle(Math.atan2(S.dirX, S.dirZ) - inp.yaw);

    // Выбор способа хода. Клавиша важнее случайного отвода у стены.
    const sideNow = inp.side || (rel >= 0 ? 1 : -1);
    if (moving) {
      S.still = 0;
      let want = S.mode;
      const a = Math.abs(rel);
      if (inp.intent === "side") want = "side";
      else if (inp.intent === "forward") want = a > (S.mode === "side" ? 1.2 : 1.4) ? "side" : "fwd";
      else if (inp.intent === "back") want = "back";
      else if (S.mode === "idle") want = a < 1.0 ? "fwd" : a > 2.2 ? "back" : "side";
      if (want === "side" && sideNow !== S.side) {
        S.side = sideNow;
        if (S.mode === "side") startSide();
      }
      if (want !== S.mode) {
        S.hold = (S.hold || 0) + dt;
        if (S.mode === "idle" || inp.intent === "side" || S.hold > 0.1) { setMode(want); S.hold = 0; }
      } else S.hold = 0;
    } else if (S.mode !== "idle") {
      S.still += dt;
      if (S.still > 0.08) setMode("idle", 0.35);
    }

    // Корпус доворачивается к ходу по диагонали и вслед за взглядом.
    let wantYaw = inp.yaw;
    if (S.mode === "fwd") wantYaw += clamp(rel, -0.8, 0.8) * 0.75;
    else if (S.mode === "back") wantYaw += clamp(wrapAngle(rel - Math.PI), -0.8, 0.8) * 0.6;
    const diff = wrapAngle(wantYaw - S.bodyYaw);
    const prevYaw = S.bodyYaw;
    if (S.mode === "idle") {
      if (Math.abs(diff) > 0.55) S.turning = true;
      if (S.turning) {
        S.bodyYaw = wrapAngle(S.bodyYaw + clamp(diff * damp(6, dt), -5 * dt, 5 * dt));
        if (Math.abs(diff) < 0.04) S.turning = false;
      }
    } else {
      S.turning = false;
      S.bodyYaw = wrapAngle(S.bodyYaw + diff * damp(S.mode === "side" ? 14 : 9, dt));
    }
    // Слишком большой отрыв корпуса от взгляда не держим.
    const lag = wrapAngle(inp.yaw - S.bodyYaw);
    if (Math.abs(lag) > 1.1) S.bodyYaw = wrapAngle(inp.yaw - Math.sign(lag) * 1.1);
    const turnRate = wrapAngle(S.bodyYaw - prevYaw) / dt;

    sample(moves.idle, S.clock / moves.idle.dur, idle);

    if (S.mode === "fwd" || S.mode === "back") {
      const back = S.mode === "back";
      const list = back ? backList : fwdList;
      const v = S.speed / scale;
      S.gaitSpeed = lerp(S.gaitSpeed, Math.max(v, 0.5), damp(v > S.gaitSpeed ? 5 : 4, dt));
      const [a, b, t] = pickGait(list, S.gaitSpeed);
      const stride = lerp(a.stride, b.stride, t);
      const natural = 1 / lerp(a.dur, b.dur, t);
      // Фаза идёт по пройденному пути. На очень быстром ходу темп ограничен.
      const maxRate = natural * (back ? 1.25 : 1.3);
      const rate = Math.min(maxRate, dist / scale / stride / dt);
      S.phase = (S.phase + (back ? -1 : 1) * rate * dt + 1) % 1;
      sample(a, S.phase, loco);
      if (t > 0) blendPose(loco, sample(b, S.phase, tmp), t);
      if (back) {
        for (let i = 0; i < rig.n; i += 1) {
          if (rig.arms[i]) loco.q[i].slerp(idle.q[i], 0.55);
          else if (rig.upper[i]) loco.q[i].slerp(idle.q[i], 0.8);
        }
      }
      // Медленный докат: шаг укорачивается к стойке.
      const amp = clamp(0.35 + S.speed / 0.9, 0, 1);
      copyPose(tmp, idle);
      blendPose(tmp, loco, amp);
      copyPose(loco, tmp);
    } else {
      S.gaitSpeed = lerp(S.gaitSpeed, 0.5, damp(6, dt));
      copyPose(loco, idle);
      if (S.mode === "side") {
        const k = updateSideFeet(moving ? dist : 0);
        // Руки чуть отведены и качаются в такт шагу.
        const sw = Math.sin(S.sidePhase * TAU) * 0.18 * k * S.side;
        loco.hip.y = Math.min(loco.hip.y, baseHipY) - 0.04 * k;
        fk(rig, loco);
        for (const leg of rig.legs) {
          turnBone(rig, loco, leg.arm, Z, leg.sign * 0.12 * k);
          turnBone(rig, loco, leg.arm, X, sw * leg.sign);
          turnBone(rig, loco, leg.fore, X, -0.3 * k);
        }
      } else updateFeet(dt);
      solveFeet(loco);
    }

    copyPose(tmp, loco);
    if (S.blend < 1) {
      S.blend = Math.min(1, S.blend + dt / S.blendDur);
      copyPose(out, from);
      blendPose(out, tmp, smooth(S.blend));
    } else copyPose(out, tmp);

    // Наклон в поворот на беге.
    const leanTo = S.mode === "fwd" ? clamp(-turnRate * 0.02 * S.speed, -0.12, 0.12) : 0;
    S.lean = lerp(S.lean, leanTo, damp(5, dt));

    // Взгляд: голова ведёт за камерой и изредка смотрит в сторону.
    if (S.clock > S.glanceAt) {
      if (S.glanceTo !== 0) { S.glanceTo = 0; S.glanceAt = S.clock + 3 + Math.random() * 4; }
      else { S.glanceTo = (Math.random() < 0.5 ? -1 : 1) * (0.12 + Math.random() * 0.2); S.glanceAt = S.clock + 0.9 + Math.random() * 0.8; }
    }
    S.glance = lerp(S.glance, S.mode === "idle" ? S.glanceTo : S.glanceTo * 0.6, damp(3.5, dt));
    const look = clamp(wrapAngle(inp.yaw - S.bodyYaw), -1, 1) + S.glance;
    S.headYaw = lerp(S.headYaw, look, damp(10, dt));

    copyPose(tmp, out);
    if (Math.abs(S.lean) > 1e-3) turnBone(rig, tmp, 0, Z, S.lean);
    fk(rig, tmp);
    turnBone(rig, tmp, rig.at("Spine1"), Y, S.headYaw * 0.15);
    turnBone(rig, tmp, rig.at("Spine2"), Y, S.headYaw * 0.15);
    turnBone(rig, tmp, rig.at("Neck"), Y, S.headYaw * 0.3);
    turnBone(rig, tmp, rig.at("Head"), Y, S.headYaw * 0.4);
    applyPose(rig, tmp);

    if (rig.blinkers.length) {
      const bt = S.clock - S.blinkAt;
      let w = 0;
      if (bt > 0) {
        w = Math.sin(Math.PI * clamp(bt / 0.16, 0, 1));
        if (bt > 0.16) S.blinkAt = S.clock + 2.5 + Math.random() * 3.5;
      }
      for (const m of rig.blinkers) m.morphTargetInfluences[m.morphTargetDictionary.blink] = w;
    }
    return S.bodyYaw;
  }

  return { update, reset, state: S };
}

/** Неподвижная стойка для карточки каталога. */
export function poseIdle(rig, moves) {
  const pose = sample(moves.idle, 0, makePose(rig.n));
  applyPose(rig, pose);
  rig.model.updateMatrixWorld(true);
}
