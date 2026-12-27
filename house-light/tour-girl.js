/**
 * Девушка экскурсии. Камера стоит как раньше, на месте хода.
 * Софи сдвинута назад, чтобы голова целиком осталась позади камеры.
 * В зеркале она шагает вместе с идущим.
 */
import * as THREE from "three";
import { GLTFLoader } from "./vendor/GLTFLoader.js";
import { MeshoptDecoder } from "./vendor/meshopt_decoder.module.js";

const HEIGHT = 1.55;
const EYE = 1.50;
const LOOK_LIMIT = 0.32;
const STAND_LOOK_LIMIT = 0.12;
const HIP_YAW_LIMIT = 0.2;
const CHEST_YAW_LIMIT = 0.16;
const STAND_HALF = 0.11;
/** Назад от камеры: в покое лицо уходит вперёд до ~22 см, плюс запас. */
const BODY_BACK = 0.28;
/** Скорость исходного шага Софи: за цикл таз уходит примерно на 1.32 м за 1.375 с. */
const WALK_CLIP_MPS = 0.96;
const WALK_START_MPS = 0.08;
const WALK_STOP_MPS = 0.03;
const POSE_BLEND_SEC = 0.32;
const STOP_EASE_SEC = 0.2;
// Полный размах таза на скорости 5 в зеркале читается как дрожь.
const HIP_SWAY = 0.42;
// Приставной шаг: ведущая нога отходит в сторону, вес на неё, вторая приставляется.
// Длина шага как у человека. Короткий шаг в 16 см на ходу читается семенящим.
const STRAFE_STEP = 0.30;
const STRAFE_OPEN = 0.28;
const STRAFE_STANCE = 0.28;
const STRAFE_HALF = 0.13;
const STRAFE_LIFT = 0.07;
// Таз на боковом шаге не сдвигать: голова едет вместе с ним и в зеркале прыгает.
const STRAFE_WEIGHT = 0;
const STRAFE_REACH = 0.32;
// На боковом шаге руки берём из клипа прямой ходьбы: короткий мах читается скованным.

function boneOf(root, trackName) {
  const bone = trackName.split(".")[0];
  return root.getObjectByName(bone) || null;
}

function restPose(root) {
  const rest = new Map();
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    // В файлах шага узлы Mixamo часто не Bone, а обычные Object3D.
    if (obj.isBone || /^mixamorig/i.test(obj.name || "")) {
      rest.set(obj.name, {
        q: obj.quaternion.clone(),
        p: obj.position.clone(),
      });
    }
  });
  return rest;
}

function retargetClip(clip, sourceRoot, targetRoot, sourceRest, targetRest) {
  const tracks = [];
  const srcAnim = new THREE.Quaternion();
  const out = new THREE.Quaternion();
  const srcInv = new THREE.Quaternion();
  for (const track of clip.tracks) {
    const isQuat = track.name.endsWith(".quaternion") || track.name.endsWith(".rotation");
    const isPos = track.name.endsWith(".position");
    if (!isQuat && !isPos) continue;
    const srcBone = boneOf(sourceRoot, track.name);
    const tgtBone = boneOf(targetRoot, track.name);
    if (!srcBone || !tgtBone) continue;
    const srcR = sourceRest.get(srcBone.name);
    const tgtR = targetRest.get(tgtBone.name);
    if (!srcR || !tgtR) continue;

    if (isPos) {
      // Таз качаем на месте: шаг клипа вперёд сняли бы с пола под камерой.
      if (!/Hips$/i.test(srcBone.name)) continue;
      const srcP = srcR.p;
      const tgtP = tgtR.p;
      let travelX = 0;
      let travelZ = 0;
      if (track.values.length >= 6) {
        travelX = track.values[track.values.length - 3] - track.values[0];
        travelZ = track.values[track.values.length - 1] - track.values[2];
      }
      const dur = Math.max(1e-4, track.times[track.times.length - 1] || clip.duration || 1);
      const values = new Float32Array(track.values.length);
      for (let i = 0, k = 0; i < track.values.length; i += 3, k += 1) {
        const u = (track.times[k] || 0) / dur;
        const dx = track.values[i] - srcP.x - travelX * u;
        const dy = track.values[i + 1] - srcP.y;
        const dz = track.values[i + 2] - srcP.z - travelZ * u;
        values[i] = tgtP.x + dx * HIP_SWAY;
        values[i + 1] = tgtP.y + dy * HIP_SWAY;
        values[i + 2] = tgtP.z + dz * HIP_SWAY;
      }
      tracks.push(new THREE.VectorKeyframeTrack(
        `${tgtBone.name}.position`,
        Array.from(track.times),
        Array.from(values),
      ));
      continue;
    }

    srcInv.copy(srcR.q).invert();
    const values = new Float32Array(track.values.length);
    for (let i = 0; i < track.values.length; i += 4) {
      srcAnim.set(track.values[i], track.values[i + 1], track.values[i + 2], track.values[i + 3]);
      // Сдвиг от позы покоя источника кладём на позу покоя Софи.
      out.copy(tgtR.q).multiply(srcInv).multiply(srcAnim);
      values[i] = out.x;
      values[i + 1] = out.y;
      values[i + 2] = out.z;
      values[i + 3] = out.w;
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(
      `${tgtBone.name}.quaternion`,
      Array.from(track.times),
      Array.from(values),
    ));
  }
  return new THREE.AnimationClip(clip.name || "clip", clip.duration, tracks);
}

function matteSkinMaterial(mat) {
  // Standard даже при roughness 0.96 оставляет зеркальный блик. Lambert светит только рассеянно.
  const next = new THREE.MeshLambertMaterial({
    name: mat.name || "",
    color: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
    map: mat.map || null,
    alphaMap: mat.alphaMap || null,
    aoMap: mat.aoMap || null,
    aoMapIntensity: mat.aoMapIntensity ?? 1,
    transparent: !!mat.transparent,
    opacity: mat.opacity ?? 1,
    side: mat.side,
    fog: mat.fog !== false,
  });
  next.envMap = null;
  next.reflectivity = 0;
  return next;
}

function paintSkin(root) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    const name = obj.name || "";
    const skin = /body|sock/i.test(name);
    const cloth = /cloth/i.test(name);
    const hair = /hair|eyelash/i.test(name);
    const src = Array.isArray(obj.material) ? obj.material : [obj.material];
    const painted = src.map((mat) => {
      if (!mat) return mat;
      // У тела, куртки, носков и кроссовок одна карта блеска. Копию делаем,
      // иначе матовая кожа гасит и куртку.
      if (skin) return matteSkinMaterial(mat);
      const next = mat.clone();
      if (!(next.isMeshStandardMaterial || next.isMeshPhysicalMaterial)) return next;
      if (cloth) {
        next.metalness = 0.04;
        next.roughness = 0.48;
        next.envMapIntensity = 0.42;
      } else if (hair) {
        next.metalness = 0.02;
        next.roughness = 0.52;
        next.envMapIntensity = 0.22;
      } else {
        next.metalness = 0.03;
        next.roughness = 0.58;
        next.envMapIntensity = 0.28;
      }
      next.needsUpdate = true;
      return next;
    });
    obj.material = Array.isArray(obj.material) ? painted : painted[0];
  });
}

function setDrawn(root, full) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.visible = true;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat) continue;
      mat.colorWrite = true;
      mat.depthWrite = true;
    }
  });
  void full;
}


export function createTourGirl({ scene, ground = null, clearWall = null }) {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const root = new THREE.Group();
  root.name = "tour-girl";
  root.visible = false;
  scene.add(root);

  const look = new THREE.Vector3();
  const prev = new THREE.Vector3();
  let hasPrev = false;
  let mixer = null;
  let idle = null;
  let walk = null;
  let walking = false;
  let model = null;
  let headBone = null;
  let neckBone = null;
  let hipsBone = null;
  let chestBone = null;
  let leftUpLeg = null;
  let rightUpLeg = null;
  let leftLeg = null;
  let rightLeg = null;
  let leftFoot = null;
  let rightFoot = null;
  let leftArm = null;
  let rightArm = null;
  let leftForeArm = null;
  let rightForeArm = null;
  let standRest = null;
  let hipsCalmP = null;
  let standIdleTime = 0;
  let standFootY = 0;
  let poseNeedsStand = true;
  let frozenPose = null;
  let poseBlend = null;
  let poseBlendAge = 0;
  let upperBlend = null;
  let upperBlendAge = 0;
  let coastHold = null;
  let gaitHold = 0;
  const GAIT_HOLD_SEC = 0.12;
  const UPPER_BLEND_SEC = 0.18;
  let stopEase = 0;
  let lastWalkMps = 0;
  let walkScale = 1;
  let bodyYaw = 0;
  let bodyYawReady = false;
  let lastStrafeYaw = 0;
  let strafing = false;
  let strafeIntent = false;
  let smoothDx = 0;
  let smoothDz = 0;
  let smoothMps = 0;
  let turnHold = 0;
  let strafeReady = false;
  let strafeLeadLeft = true;
  let strafePhase = 0;
  const leftPlant = new THREE.Vector3();
  const rightPlant = new THREE.Vector3();
  const leadOpenWorld = new THREE.Vector3();
  const leftNext = new THREE.Vector3();
  const rightNext = new THREE.Vector3();
  const strafeTarget = new THREE.Vector3();
  const strafePole = new THREE.Vector3();
  const strafeLeft = new THREE.Vector3();
  const strafeHip = new THREE.Vector3();
  const strafeHipL = new THREE.Vector3();
  const strafeHipR = new THREE.Vector3();
  let calmHeadQ = null;
  let calmNeckQ = null;
  let calmNeckP = null;
  const leftFootPos = new THREE.Vector3();
  const rightFootPos = new THREE.Vector3();
  const headQ = new THREE.Quaternion();
  const parentQ = new THREE.Quaternion();
  const yawQ = new THREE.Quaternion();
  const headFwd = new THREE.Vector3();
  const wantFwd = new THREE.Vector3();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const faceAxis = new THREE.Vector3(0, 0, 1);
  const hipsAxis = new THREE.Vector3(0, 0, 1);
  const chestAxis = new THREE.Vector3(0, 0, 1);
  const neckAxis = new THREE.Vector3(0, 0, 1);
  const leftFootAxis = new THREE.Vector3(0, 0, 1);
  const rightFootAxis = new THREE.Vector3(0, 0, 1);
  const ikQ = new THREE.Quaternion();
  let lookYaw = 0;
  let lookTarget = 0;
  let nextGlanceAt = 0;
  let glanceUntil = 0;
  let readyResolve = null;
  const ready = new Promise((resolve) => { readyResolve = resolve; });
  function hideFromRoom(obj) {
    // Слой 0: карта теней в Three.js смотрит слои основной камеры, не камеры тени.
    obj.layers.set(0);
    obj.userData.tourGirl = true;
    if (obj.isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.frustumCulled = false;
    }
  }

  function findBone(name) {
    return model?.getObjectByName(name)
      || model?.getObjectByName(name.replace("mixamorig", "mixamorig:"))
      || null;
  }

  function faceForward(bone, axis) {
    bone.getWorldQuaternion(headQ);
    headFwd.copy(axis).applyQuaternion(headQ);
    headFwd.y = 0;
    return headFwd.lengthSq() > 1e-6 ? headFwd.normalize() : null;
  }

  function yawBoneToward(bone, axis, yawAdd) {
    if (!bone?.parent) return;
    root.updateMatrixWorld(true);
    const fwd = faceForward(bone, axis);
    if (!fwd) return;
    wantFwd.set(Math.sin(root.rotation.y + yawAdd), 0, Math.cos(root.rotation.y + yawAdd));
    const cross = fwd.x * wantFwd.z - fwd.z * wantFwd.x;
    const dot = fwd.x * wantFwd.x + fwd.z * wantFwd.z;
    // Знак как у поворота Three.js вокруг Y: иначе голова крутится не туда.
    const yaw = -Math.atan2(cross, dot);
    bone.parent.getWorldQuaternion(parentQ);
    bone.getWorldQuaternion(headQ);
    yawQ.setFromAxisAngle(yAxis, yaw);
    headQ.premultiply(yawQ);
    bone.quaternion.copy(parentQ.invert().multiply(headQ));
    bone.updateMatrixWorld(true);
  }

  function wrapYaw(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function boneYaw(bone, axis) {
    const fwd = faceForward(bone, axis);
    return fwd ? Math.atan2(fwd.x, fwd.z) : root.rotation.y;
  }

  function captureFaceAxis(bone, target) {
    target.set(0, 0, 1);
    if (!bone) return target;
    root.updateMatrixWorld(true);
    bone.getWorldQuaternion(headQ);
    return target.applyQuaternion(headQ.invert()).normalize();
  }

  function limitBoneYaw(bone, axis, limit) {
    if (!bone?.parent) return 0;
    const current = boneYaw(bone, axis);
    const delta = wrapYaw(current - root.rotation.y);
    if (Math.abs(delta) <= limit) return delta;
    const kept = Math.sign(delta) * limit;
    yawBoneToward(bone, axis, kept);
    return kept;
  }

  function keepHeadForward(dt, now) {
    if (!headBone) headBone = findBone("mixamorigHead");
    if (!neckBone) neckBone = findBone("mixamorigNeck");
    if (!hipsBone) hipsBone = findBone("mixamorigHips");
    if (!chestBone) {
      chestBone = findBone("mixamorigSpine2")
        || findBone("mixamorigSpine1")
        || findBone("mixamorigSpine");
    }
    if (!headBone?.parent) return;
    if (walking) {
      // На шаге клип ещё может крутить таз. Оставляем небольшой разворот.
      limitBoneYaw(hipsBone, hipsAxis, HIP_YAW_LIMIT);
    }
    const chestYaw = walking
      ? limitBoneYaw(chestBone, chestAxis, HIP_YAW_LIMIT + CHEST_YAW_LIMIT)
      : (chestBone ? wrapYaw(boneYaw(chestBone, chestAxis) - root.rotation.y) : 0);
    const lookLimit = walking ? LOOK_LIMIT : STAND_LOOK_LIMIT;
    if (!nextGlanceAt) nextGlanceAt = now + (walking ? 2800 : 1800);
    if (now >= nextGlanceAt) {
      // Изредка короткий взгляд в сторону, слегка относительно туловища.
      const side = Math.random() < 0.5 ? -1 : 1;
      lookTarget = side * (0.35 + Math.random() * 0.65) * lookLimit;
      glanceUntil = now + 700 + Math.random() * 700;
      nextGlanceAt = glanceUntil + 3200 + Math.random() * 3800;
    }
    if (now >= glanceUntil) lookTarget = 0;
    const follow = 1 - Math.exp(-Math.max(0, dt) * 3.4);
    lookYaw += (lookTarget - lookYaw) * follow;
    if (Math.abs(lookYaw) > lookLimit) {
      // На остановке предел меньше: доводим голову плавно, без рывка в зеркале.
      const held = Math.sign(lookYaw) * lookLimit;
      const ease = 1 - Math.exp(-Math.max(0, dt) * 7);
      lookYaw += (held - lookYaw) * ease;
    }
    const headAdd = chestYaw + lookYaw;
    // Голова идёт вместе с грудью и лишь слегка доворачивается сама.
    if (neckBone) yawBoneToward(neckBone, neckAxis, chestYaw + lookYaw * 0.35);
    yawBoneToward(headBone, faceAxis, headAdd);
  }

  loader.load("./models/sophie.glb?v=1", (gltf) => {
    model = gltf.scene;
    paintSkin(model);
    model.traverse((obj) => {
      if (!obj.isMesh || !/cloth/i.test(obj.name || "")) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) mat.side = THREE.DoubleSide;
    });
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const scale = HEIGHT / Math.max(0.2, size.y);
    model.scale.setScalar(scale);
    model.position.y = -box.min.y * scale;
    model.traverse(hideFromRoom);
    root.traverse(hideFromRoom);
    root.add(model);
    setDrawn(root, true);
    headBone = findBone("mixamorigHead");
    neckBone = findBone("mixamorigNeck");
    hipsBone = findBone("mixamorigHips");
    chestBone = findBone("mixamorigSpine2")
      || findBone("mixamorigSpine1")
      || findBone("mixamorigSpine");
    captureFaceAxis(headBone, faceAxis);
    captureFaceAxis(neckBone, neckAxis);
    captureFaceAxis(hipsBone, hipsAxis);
    captureFaceAxis(chestBone, chestAxis);
    leftUpLeg = findBone("mixamorigLeftUpLeg");
    rightUpLeg = findBone("mixamorigRightUpLeg");
    leftLeg = findBone("mixamorigLeftLeg");
    rightLeg = findBone("mixamorigRightLeg");
    leftFoot = findBone("mixamorigLeftFoot");
    rightFoot = findBone("mixamorigRightFoot");
    leftArm = findBone("mixamorigLeftArm");
    rightArm = findBone("mixamorigRightArm");
    leftForeArm = findBone("mixamorigLeftForeArm");
    rightForeArm = findBone("mixamorigRightForeArm");
    captureFaceAxis(leftFoot, leftFootAxis);
    captureFaceAxis(rightFoot, rightFootAxis);
    const targetRest = restPose(model);
    standRest = targetRest;
    mixer = new THREE.AnimationMixer(model);

    const loadClip = (url, name) => new Promise((resolve, reject) => {
      loader.load(url, (anim) => {
        const source = anim.scene;
        const sourceRest = restPose(source);
        const clip = anim.animations[0];
        if (!clip) {
          reject(new Error(name));
          return;
        }
        clip.name = name;
        resolve(retargetClip(clip, source, model, sourceRest, targetRest));
      }, undefined, reject);
    });

    Promise.all([
      loadClip("./models/sophie-idle.glb?v=2", "idle"),
      loadClip("./models/sophie-walk.glb?v=1", "walk"),
    ]).then(([idleClip, walkClip]) => {
      idle = mixer.clipAction(idleClip);
      idle.play();
      idle.setEffectiveWeight(0);
      walk = mixer.clipAction(walkClip);
      walk.enabled = true;
      walk.setEffectiveWeight(0);
      walk.play();
      pickCalmIdleTime();
      applyStandPose();
      rememberStandFeet();
      captureHipsCalm();
      keepHeadForward(0, performance.now());
      captureCalmHead();
      captureFrozenPose();
    }).catch((err) => console.warn("girl anim", err));
    readyResolve?.(model);
  }, undefined, (err) => {
    console.warn("girl model", err);
    readyResolve?.(null);
  });

  function hipTwist() {
    if (!hipsBone) return 0;
    root.updateMatrixWorld(true);
    const fwd = faceForward(hipsBone, hipsAxis);
    if (!fwd) return 0;
    return Math.abs(wrapYaw(Math.atan2(fwd.x, fwd.z) - root.rotation.y));
  }

  function pickCalmIdleTime() {
    if (!idle || !mixer) return;
    const dur = Math.max(0.2, idle.getClip().duration || 1);
    let bestT = 0;
    let best = Infinity;
    idle.enabled = true;
    idle.setEffectiveWeight(1);
    for (let t = 0; t <= dur; t += 0.08) {
      idle.time = t;
      mixer.update(0);
      const twist = hipTwist();
      if (twist < best) {
        best = twist;
        bestT = t;
      }
    }
    idle.setEffectiveWeight(0);
    standIdleTime = bestT;
  }

  function aimBoneAt(bone, child, wantPos) {
    if (!bone?.parent || !child) return;
    bone.updateMatrixWorld(true);
    const bonePos = new THREE.Vector3();
    const childPos = new THREE.Vector3();
    bone.getWorldPosition(bonePos);
    child.getWorldPosition(childPos);
    const from = childPos.sub(bonePos);
    const to = wantPos.clone().sub(bonePos);
    if (from.lengthSq() < 1e-10 || to.lengthSq() < 1e-10) return;
    from.normalize();
    to.normalize();
    ikQ.setFromUnitVectors(from, to);
    bone.getWorldQuaternion(headQ);
    headQ.premultiply(ikQ);
    bone.parent.getWorldQuaternion(parentQ);
    bone.quaternion.copy(parentQ.invert().multiply(headQ));
    bone.updateMatrixWorld(true);
  }

  function solveLeg(upLeg, leg, foot, target, pole) {
    if (!upLeg || !leg || !foot) return;
    const hipPos = new THREE.Vector3();
    const kneePos = new THREE.Vector3();
    const anklePos = new THREE.Vector3();
    upLeg.getWorldPosition(hipPos);
    leg.getWorldPosition(kneePos);
    foot.getWorldPosition(anklePos);
    const upper = hipPos.distanceTo(kneePos);
    const lower = kneePos.distanceTo(anklePos);
    const toTarget = target.clone().sub(hipPos);
    let dist = toTarget.length();
    if (dist < 1e-5 || upper < 1e-4 || lower < 1e-4) return;
    const maxD = upper + lower - 0.004;
    const minD = Math.abs(upper - lower) + 0.004;
    dist = Math.min(maxD, Math.max(minD, dist));
    toTarget.setLength(dist);
    const axis = toTarget.clone().normalize();
    const poleDir = pole.clone().sub(hipPos);
    poleDir.addScaledVector(axis, -poleDir.dot(axis));
    if (poleDir.lengthSq() < 1e-8) poleDir.set(Math.sin(root.rotation.y), 0, Math.cos(root.rotation.y));
    poleDir.normalize();
    const cosHip = THREE.MathUtils.clamp(
      (upper * upper + dist * dist - lower * lower) / (2 * upper * dist),
      -1,
      1,
    );
    const sinHip = Math.sqrt(Math.max(0, 1 - cosHip * cosHip));
    const kneeWant = hipPos.clone()
      .addScaledVector(axis, cosHip * upper)
      .addScaledVector(poleDir, sinHip * upper);
    const ankleWant = hipPos.clone().add(toTarget);
    aimBoneAt(upLeg, leg, kneeWant);
    aimBoneAt(leg, foot, ankleWant);
  }

  function placeStandLegs() {
    if (!leftUpLeg || !rightUpLeg || !leftLeg || !rightLeg || !leftFoot || !rightFoot) return;
    model.updateMatrixWorld(true);
    const yaw = root.rotation.y;
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    leftUpLeg.getWorldPosition(leftFootPos);
    rightUpLeg.getWorldPosition(rightFootPos);
    const leftHipX = leftFootPos.x;
    const leftHipZ = leftFootPos.z;
    const rightHipX = rightFootPos.x;
    const rightHipZ = rightFootPos.z;
    leftFoot.getWorldPosition(leftFootPos);
    rightFoot.getWorldPosition(rightFootPos);
    // Высоту стойки держим с первого раза: иначе поднятые стопы так и остаются в воздухе.
    const footY = standFootY > 0 ? root.position.y + standFootY : (leftFootPos.y + rightFootPos.y) * 0.5;
    const midX = (leftHipX + rightHipX) * 0.5;
    const midZ = (leftHipZ + rightHipZ) * 0.5;
    // Стопу ставим с той же стороны, что и бедро этой ноги. Иначе левая уходит вправо и ноги перекрещиваются.
    let leftSideX = leftHipX - midX;
    let leftSideZ = leftHipZ - midZ;
    let rightSideX = rightHipX - midX;
    let rightSideZ = rightHipZ - midZ;
    const leftLen = Math.hypot(leftSideX, leftSideZ) || 1;
    const rightLen = Math.hypot(rightSideX, rightSideZ) || 1;
    leftSideX /= leftLen;
    leftSideZ /= leftLen;
    rightSideX /= rightLen;
    rightSideZ /= rightLen;
    const leftSpan = Math.max(STAND_HALF, leftLen);
    const rightSpan = Math.max(STAND_HALF, rightLen);
    const leftTarget = new THREE.Vector3(
      midX + leftSideX * leftSpan + fwdX * 0.03,
      footY,
      midZ + leftSideZ * leftSpan + fwdZ * 0.03,
    );
    const rightTarget = new THREE.Vector3(
      midX + rightSideX * rightSpan + fwdX * 0.03,
      footY,
      midZ + rightSideZ * rightSpan + fwdZ * 0.03,
    );
    const leftPole = leftTarget.clone().add(new THREE.Vector3(
      fwdX * 0.42,
      0.12,
      fwdZ * 0.42,
    ));
    const rightPole = rightTarget.clone().add(new THREE.Vector3(
      fwdX * 0.42,
      0.12,
      fwdZ * 0.42,
    ));
    solveLeg(leftUpLeg, leftLeg, leftFoot, leftTarget, leftPole);
    solveLeg(rightUpLeg, rightLeg, rightFoot, rightTarget, rightPole);
    yawBoneToward(leftFoot, leftFootAxis, 0);
    yawBoneToward(rightFoot, rightFootAxis, 0);
  }

  function rememberStandFeet() {
    if (standFootY > 0 || !leftFoot || !rightFoot) return;
    root.updateMatrixWorld(true);
    leftFoot.getWorldPosition(leftFootPos);
    rightFoot.getWorldPosition(rightFootPos);
    const y = (leftFootPos.y + rightFootPos.y) * 0.5;
    // Высоту стопы держим от пола под телом: при загрузке тело ещё не на плите.
    if (y > root.position.y + 0.08) standFootY = y - root.position.y;
  }

  function footFlatReach(upLeg, leg, foot, targetY) {
    if (!upLeg || !leg || !foot || !(standFootY > 0)) return 0.34;
    upLeg.getWorldPosition(strafeHipL);
    leg.getWorldPosition(strafeHipR);
    foot.getWorldPosition(strafeTarget);
    const reach = strafeHipL.distanceTo(strafeHipR) + strafeHipR.distanceTo(strafeTarget) - 0.02;
    const floorY = root.position.y + standFootY;
    const dy = Math.max(0.05, strafeHipL.y - Math.max(targetY, floorY));
    return Math.sqrt(Math.max(0.01, reach * reach - dy * dy));
  }

  function keepFootOnFloor(target, upLeg, leg, foot) {
    if (!upLeg || !leg || !foot || !(standFootY > 0)) return;
    const maxFlat = footFlatReach(upLeg, leg, foot, target.y);
    upLeg.getWorldPosition(strafeHipL);
    const dx = target.x - strafeHipL.x;
    const dz = target.z - strafeHipL.z;
    const flat = Math.hypot(dx, dz);
    if (flat > maxFlat && flat > 1e-5) {
      // Стопу держим на полу в пределах ноги. Иначе решатель поднимает её в воздух.
      target.x = strafeHipL.x + dx * (maxFlat / flat);
      target.z = strafeHipL.z + dz * (maxFlat / flat);
    }
  }

  function trailNearReach(plant, upLeg, leg, foot) {
    if (!upLeg || !plant) return false;
    const maxFlat = footFlatReach(upLeg, leg, foot, plant.y);
    upLeg.getWorldPosition(strafeHipL);
    const flat = Math.hypot(plant.x - strafeHipL.x, plant.z - strafeHipL.z);
    // Опора ещё на месте, но нога уже почти не достаёт. Дальше стопа поедет за тазом.
    return flat > maxFlat - 0.018;
  }

  function plantFeetOnFloor() {
    if (!(standFootY > 0)) rememberStandFeet();
    const floorY = root.position.y + standFootY;
    leftPlant.y = floorY;
    rightPlant.y = floorY;
    leftNext.y = floorY;
    rightNext.y = floorY;
  }

  function captureCalmHead() {
    if (headBone) calmHeadQ = headBone.quaternion.clone();
    if (neckBone) {
      calmNeckQ = neckBone.quaternion.clone();
      calmNeckP = neckBone.position.clone();
    }
  }

  function holdCalmHead() {
    // Клип шага на скорости экскурсии кивает и качает голову.
    // На ходу держим спокойную посадку, лёгкий поворот даёт keepHeadForward.
    if (neckBone && calmNeckQ) neckBone.quaternion.copy(calmNeckQ);
    if (neckBone && calmNeckP) neckBone.position.copy(calmNeckP);
    if (headBone && calmHeadQ) headBone.quaternion.copy(calmHeadQ);
  }

  function captureFrozenPose() {
    if (!model) return;
    frozenPose = new Map();
    model.traverse((obj) => {
      if (!(obj.isBone || /^mixamorig/i.test(obj.name || ""))) return;
      frozenPose.set(obj.name, {
        q: obj.quaternion.clone(),
        p: obj.position.clone(),
      });
    });
  }

  function restoreFrozenPose() {
    if (!model || !frozenPose) return;
    model.traverse((obj) => {
      const pose = frozenPose.get(obj.name);
      if (!pose) return;
      obj.quaternion.copy(pose.q);
      obj.position.copy(pose.p);
    });
    model.updateMatrixWorld(true);
  }

  function captureCoastHold() {
    if (!model) return;
    coastHold = new Map();
    model.traverse((obj) => {
      if (!(obj.isBone || /^mixamorig/i.test(obj.name || ""))) return;
      coastHold.set(obj.name, {
        q: obj.quaternion.clone(),
        p: obj.position.clone(),
      });
    });
  }

  function restoreCoastHold() {
    if (!model || !coastHold) return;
    model.traverse((obj) => {
      const pose = coastHold.get(obj.name);
      if (!pose) return;
      obj.quaternion.copy(pose.q);
      obj.position.copy(pose.p);
    });
    model.updateMatrixWorld(true);
  }

  function capturePoseBlend() {
    if (!model) return;
    poseBlend = new Map();
    poseBlendAge = 0;
    model.traverse((obj) => {
      if (!(obj.isBone || /^mixamorig/i.test(obj.name || ""))) return;
      poseBlend.set(obj.name, {
        q: obj.quaternion.clone(),
        p: obj.position.clone(),
      });
    });
  }

  function isLegBone(name) {
    return /UpLeg|Leg|Foot|Toe/i.test(name || "");
  }

  function captureUpperBlend() {
    if (!model) return;
    upperBlend = new Map();
    upperBlendAge = 0;
    model.traverse((obj) => {
      if (!(obj.isBone || /^mixamorig/i.test(obj.name || ""))) return;
      if (isLegBone(obj.name)) return;
      upperBlend.set(obj.name, {
        q: obj.quaternion.clone(),
        p: obj.position.clone(),
      });
    });
  }

  function applyUpperBlend(dt) {
    if (!model || !upperBlend) return;
    upperBlendAge += Math.max(0, dt);
    const u = Math.min(1, upperBlendAge / UPPER_BLEND_SEC);
    const s = u * u * (3 - 2 * u);
    const targetQ = new THREE.Quaternion();
    const targetP = new THREE.Vector3();
    model.traverse((obj) => {
      const from = upperBlend.get(obj.name);
      if (!from) return;
      targetQ.copy(obj.quaternion);
      targetP.copy(obj.position);
      obj.quaternion.copy(from.q).slerp(targetQ, s);
      obj.position.copy(from.p).lerp(targetP, s);
    });
    model.updateMatrixWorld(true);
    if (u >= 1) upperBlend = null;
  }

  function applyPoseBlend(dt) {
    if (!model || !poseBlend) return;
    poseBlendAge += Math.max(0, dt);
    const u = Math.min(1, poseBlendAge / POSE_BLEND_SEC);
    const s = u * u * (3 - 2 * u);
    const targetQ = new THREE.Quaternion();
    const targetP = new THREE.Vector3();
    model.traverse((obj) => {
      const from = poseBlend.get(obj.name);
      if (!from) return;
      targetQ.copy(obj.quaternion);
      targetP.copy(obj.position);
      obj.quaternion.copy(from.q).slerp(targetQ, s);
      obj.position.copy(from.p).lerp(targetP, s);
    });
    model.updateMatrixWorld(true);
    if (u >= 1) poseBlend = null;
  }

  function applyStandPose() {
    if (!model || !standRest) return;
    if (idle) {
      // Берём спокойный кадр клипа покоя: в файле модели руки в стороны.
      idle.enabled = true;
      idle.setEffectiveWeight(1);
      idle.time = standIdleTime;
      mixer.update(0);
      idle.setEffectiveWeight(0);
    } else {
      model.traverse((obj) => {
        const rest = standRest.get(obj.name);
        if (!rest) return;
        obj.quaternion.copy(rest.q);
        obj.position.copy(rest.p);
      });
    }
    if (hipsBone) yawBoneToward(hipsBone, hipsAxis, 0);
    if (chestBone) yawBoneToward(chestBone, chestAxis, 0);
    placeStandLegs();
    model.updateMatrixWorld(true);
  }

  function bodyLeft(target) {
    if (leftUpLeg && rightUpLeg) {
      leftUpLeg.getWorldPosition(strafeHipL);
      rightUpLeg.getWorldPosition(strafeHipR);
      target.set(strafeHipL.x - strafeHipR.x, 0, strafeHipL.z - strafeHipR.z);
      if (target.lengthSq() > 1e-8) return target.normalize();
    }
    const yaw = root.rotation.y;
    return target.set(-Math.cos(yaw), 0, Math.sin(yaw));
  }

  function hipMid(target) {
    if (leftUpLeg && rightUpLeg) {
      leftUpLeg.getWorldPosition(strafeHipL);
      rightUpLeg.getWorldPosition(strafeHipR);
      return target.set(
        (strafeHipL.x + strafeHipR.x) * 0.5,
        (strafeHipL.y + strafeHipR.y) * 0.5,
        (strafeHipL.z + strafeHipR.z) * 0.5,
      );
    }
    return root.getWorldPosition(target);
  }

  function sideOf(pos, origin, left) {
    return (pos.x - origin.x) * left.x + (pos.z - origin.z) * left.z;
  }

  function keepFootOnSide(target, hip, left, sideSign) {
    // Левая стопа остаётся слева от таза, правая справа. Иначе ноги скрещиваются.
    // К стойке стопу не притягиваем: опорная нога стоит в комнате, пока тело шагает.
    const side = sideOf(target, hip, left);
    if (side * sideSign >= 0.02) return;
    const fix = 0.02 * sideSign - side;
    target.x += left.x * fix;
    target.z += left.z * fix;
  }

  function separateFeet(leftTarget, rightTarget, hip, left) {
    keepFootOnSide(leftTarget, hip, left, 1);
    keepFootOnSide(rightTarget, hip, left, -1);
  }

  function strafeStepLen() {
    // Шаг боком около 30 см: тело проходит столько же, сколько отходит ведущая нога.
    // Длиннее шаг тело уходит дальше опоры, и вторая стопа едет следом за тазом.
    return THREE.MathUtils.clamp(Math.max(STRAFE_STEP, smoothMps * 0.10), 0.28, 0.32);
  }

  function plantClosedStance() {
    const left = bodyLeft(strafeLeft);
    const hip = hipMid(strafeHip);
    const floorY = root.position.y + standFootY;
    leftPlant.set(hip.x + left.x * STRAFE_HALF, floorY, hip.z + left.z * STRAFE_HALF);
    rightPlant.set(hip.x - left.x * STRAFE_HALF, floorY, hip.z - left.z * STRAFE_HALF);
  }

  function beginStrafe(leadLeft) {
    if (!leftFoot || !rightFoot) return;
    model.updateMatrixWorld(true);
    // Стойку берём от таза, не с текущих стоп. После клипа покоя стопы
    // стоят не поперёк тела, и следующий шаг уводит ногу назад.
    plantClosedStance();
    const left = bodyLeft(strafeLeft);
    const hip = hipMid(strafeHip);
    separateFeet(leftPlant, rightPlant, hip, left);
    plantFeetOnFloor();
    strafeLeadLeft = leadLeft;
    strafePhase = 0;
    strafeReady = true;
    plantLeadOpen();
  }

  function plantLeadOpen() {
    const left = bodyLeft(strafeLeft);
    const dirX = strafeLeadLeft ? left.x : -left.x;
    const dirZ = strafeLeadLeft ? left.z : -left.z;
    const leadClosed = strafeLeadLeft ? leftPlant : rightPlant;
    const floorY = root.position.y + standFootY;
    leadOpenWorld.set(
      leadClosed.x + dirX * STRAFE_OPEN,
      floorY,
      leadClosed.z + dirZ * STRAFE_OPEN,
    );
    const hipLead = strafeLeadLeft ? leftUpLeg : rightUpLeg;
    if (!hipLead) return;
    hipLead.getWorldPosition(strafeHipL);
    const ox = leadOpenWorld.x - strafeHipL.x;
    const oz = leadOpenWorld.z - strafeHipL.z;
    const flat = Math.hypot(ox, oz);
    // Цель шага ставится один раз. Если каждый кадр тянуть её к тазу, стопа едет вместе с телом.
    if (flat > STRAFE_REACH && flat > 1e-5) {
      leadOpenWorld.x = strafeHipL.x + ox * (STRAFE_REACH / flat);
      leadOpenWorld.z = strafeHipL.z + oz * (STRAFE_REACH / flat);
    }
  }

  function captureHipsCalm() {
    if (!hipsBone) hipsBone = findBone("mixamorigHips");
    if (hipsBone) hipsCalmP = hipsBone.position.clone();
  }

  function restoreHipsRest() {
    // Клип покоя не возвращает сдвиг таза, если поза клипа та же.
    // Без возврата каждый кадр бокового шага уводит тело всё дальше.
    // Высоту берём со стойки: поза покоя модели выше, и тело вместе с головой подпрыгивает.
    if (!hipsBone) hipsBone = findBone("mixamorigHips");
    if (!hipsBone) return;
    if (hipsCalmP) hipsBone.position.copy(hipsCalmP);
    else if (standRest) {
      const rest = standRest.get(hipsBone.name);
      if (rest) hipsBone.position.copy(rest.p);
    }
  }

  function shiftStrafeWeight(leadShare) {
    if (!hipsBone) hipsBone = findBone("mixamorigHips");
    if (!hipsBone?.parent || !(leadShare > 0)) return;
    restoreHipsRest();
    const left = bodyLeft(strafeLeft);
    const sign = strafeLeadLeft ? 1 : -1;
    hipsBone.parent.updateMatrixWorld(true);
    hipsBone.getWorldPosition(strafeHip);
    strafeHip.x += left.x * sign * STRAFE_WEIGHT * leadShare;
    strafeHip.z += left.z * sign * STRAFE_WEIGHT * leadShare;
    hipsBone.parent.worldToLocal(strafeHip);
    hipsBone.position.copy(strafeHip);
    hipsBone.updateMatrixWorld(true);
  }

  function swingFoot(from, to, u, target) {
    const s = u * u * (3 - 2 * u);
    target.lerpVectors(from, to, s);
    target.y = root.position.y + standFootY + Math.sin(Math.PI * Math.min(1, Math.max(0, u))) * STRAFE_LIFT;
    return target;
  }

  function placeStrafeLegs(dt, travelM) {
    if (!leftUpLeg || !rightUpLeg || !leftLeg || !rightLeg || !leftFoot || !rightFoot) return;
    if (!strafeReady) return;
    const floorY = root.position.y + standFootY;
    leftPlant.y = floorY;
    rightPlant.y = floorY;
    // Фаза идёт по настоящему пути кадра. Сглаженный путь отстаёт, тело уже ушло дальше,
    // и опорная стопа срывается и волочится за тазом.
    const travel = travelM > 1e-6 ? travelM : Math.hypot(smoothDx, smoothDz);
    const stepLen = strafeStepLen();
    // Фаза идёт по пройденному пути: опорная стопа остаётся в комнате, пока тело шагает.
    // Темп бокового хода уже человеческий, поэтому шаг не мелькает за кадр.
    strafePhase += travel / stepLen;
    if (strafePhase >= 1) {
      strafePhase -= Math.floor(strafePhase);
      // Новый шаг начинается с закрытой стойки прошлого шага.
      // Текущие кости после клипа покоя читать нельзя: там стопы уже не рядом.
      const leftDir = bodyLeft(strafeLeft);
      const closeX = strafeLeadLeft ? leftDir.x : -leftDir.x;
      const closeZ = strafeLeadLeft ? leftDir.z : -leftDir.z;
      if (strafeLeadLeft) {
        leftPlant.copy(leadOpenWorld);
        rightPlant.set(
          leadOpenWorld.x - closeX * STRAFE_STANCE,
          floorY,
          leadOpenWorld.z - closeZ * STRAFE_STANCE,
        );
      } else {
        rightPlant.copy(leadOpenWorld);
        leftPlant.set(
          leadOpenWorld.x - closeX * STRAFE_STANCE,
          floorY,
          leadOpenWorld.z - closeZ * STRAFE_STANCE,
        );
      }
      leftPlant.y = floorY;
      rightPlant.y = floorY;
      plantLeadOpen();
    }
    const left = bodyLeft(strafeLeft);
    const hip = hipMid(strafeHip);
    const dirX = strafeLeadLeft ? left.x : -left.x;
    const dirZ = strafeLeadLeft ? left.z : -left.z;
    const trailPlant = strafeLeadLeft ? rightPlant : leftPlant;
    const leadOpen = strafeLeadLeft ? leftNext : rightNext;
    const trailClosed = strafeLeadLeft ? rightNext : leftNext;
    const leadClosed = strafeLeadLeft ? leftPlant : rightPlant;
    trailPlant.y = floorY;
    leadClosed.y = floorY;
    // Точку опоры в комнате не сдвигать. Если нога уже не достаёт, на этот кадр
    // цель ставим ближе, а сама опора остаётся на месте: иначе стопа едет с тазом.
    // Ведущая стопа ставится в комнате один раз на шаг и дальше не едет с тазом.
    leadOpen.copy(leadOpenWorld);
    leadOpen.y = floorY;
    trailClosed.set(
      leadOpen.x - dirX * STRAFE_STANCE,
      floorY,
      leadOpen.z - dirZ * STRAFE_STANCE,
    );
    const leadTarget = strafeLeadLeft ? leftFootPos : rightFootPos;
    const trailTarget = strafeLeadLeft ? rightFootPos : leftFootPos;
    // Ведущая уже встала, а опорная нога на пределе. Приставить её шагом,
    // иначе стопа волочится, и в зеркале ноги дёргаются.
    if (strafePhase < 0.42) {
      const trailUp = strafeLeadLeft ? rightUpLeg : leftUpLeg;
      const trailLeg = strafeLeadLeft ? rightLeg : leftLeg;
      const trailFootBone = strafeLeadLeft ? rightFoot : leftFoot;
      if (trailNearReach(trailPlant, trailUp, trailLeg, trailFootBone)) strafePhase = 0.42;
    }
    const p = strafePhase;
    // Вес переносим плавно по всему шагу. Скачок таза на стыке фаз
    // поднимает голову и лицо, и в зеркале они прыгают туда-сюда.
    let leadShare = 0;
    if (p < 0.36) {
      swingFoot(leadClosed, leadOpen, p / 0.36, leadTarget);
      trailTarget.copy(trailPlant);
      const u = p / 0.36;
      leadShare = u * u * (3 - 2 * u);
    } else if (p < 0.42) {
      leadTarget.copy(leadOpen);
      trailTarget.copy(trailPlant);
      leadShare = 1;
    } else if (p < 0.90) {
      const u = (p - 0.42) / 0.48;
      const s = u * u * (3 - 2 * u);
      // Ведущая стопа уже стоит. Вторая приставляется к ней, пока нога ещё достаёт опору.
      leadTarget.copy(leadOpen);
      swingFoot(trailPlant, trailClosed, u, trailTarget);
      leadShare = 1 - s;
    } else {
      leadTarget.copy(leadOpen);
      trailTarget.copy(trailClosed);
      leadShare = 0;
    }
    shiftStrafeWeight(Math.max(0, Math.min(1, leadShare)));
    hipMid(strafeHip);
    const leftTarget = strafeLeadLeft ? leadTarget : trailTarget;
    const rightTarget = strafeLeadLeft ? trailTarget : leadTarget;
    separateFeet(leftTarget, rightTarget, strafeHip, left);
    leftTarget.y = Math.max(floorY, leftTarget.y);
    rightTarget.y = Math.max(floorY, rightTarget.y);
    keepFootOnFloor(leftTarget, leftUpLeg, leftLeg, leftFoot);
    keepFootOnFloor(rightTarget, rightUpLeg, rightLeg, rightFoot);
    const yaw = root.rotation.y;
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    strafePole.set(leftTarget.x + fwdX * 0.42, leftTarget.y + 0.12, leftTarget.z + fwdZ * 0.42);
    solveLeg(leftUpLeg, leftLeg, leftFoot, leftTarget, strafePole);
    strafePole.set(rightTarget.x + fwdX * 0.42, rightTarget.y + 0.12, rightTarget.z + fwdZ * 0.42);
    solveLeg(rightUpLeg, rightLeg, rightFoot, rightTarget, strafePole);
    yawBoneToward(leftFoot, leftFootAxis, 0);
    yawBoneToward(rightFoot, rightFootAxis, 0);
  }

  function isWalkArmBone(name) {
    return !!name && (name.includes("Shoulder") || name.includes("Arm") || name.includes("Hand"));
  }

  function applyWalkArms(step) {
    // Ноги остаются на боковом шаге, руки идут тем же клипом, что и прямая ходьба.
    if (!walk || !mixer || !model) return;
    const savedQ = [];
    const savedP = [];
    model.traverse((obj) => {
      if (!obj.name) return;
      savedQ.push([obj, obj.quaternion.clone()]);
      savedP.push([obj, obj.position.clone()]);
    });
    if (idle) idle.setEffectiveWeight(0);
    walk.enabled = true;
    walk.paused = false;
    walk.setEffectiveWeight(1);
    const wantScale = Math.min(12, Math.max(0.45, (lastWalkMps || 1.2) / WALK_CLIP_MPS));
    walk.timeScale = wantScale;
    mixer.update(Math.max(0, step));
    const armQ = [];
    const armP = [];
    model.traverse((obj) => {
      if (!isWalkArmBone(obj.name)) return;
      armQ.push([obj, obj.quaternion.clone()]);
      armP.push([obj, obj.position.clone()]);
    });
    for (const [obj, q] of savedQ) obj.quaternion.copy(q);
    for (const [obj, p] of savedP) obj.position.copy(p);
    for (const [obj, q] of armQ) obj.quaternion.copy(q);
    for (const [obj, p] of armP) obj.position.copy(p);
    walk.setEffectiveWeight(0);
    model.updateMatrixWorld(true);
  }

  function applyCalmUpper() {
    if (!model || !standRest) return;
    if (idle && mixer) {
      idle.enabled = true;
      idle.setEffectiveWeight(1);
      idle.time = standIdleTime;
      mixer.update(0);
      idle.setEffectiveWeight(0);
    } else {
      model.traverse((obj) => {
        const rest = standRest.get(obj.name);
        if (!rest) return;
        obj.quaternion.copy(rest.q);
        obj.position.copy(rest.p);
      });
    }
    restoreHipsRest();
    if (hipsBone) yawBoneToward(hipsBone, hipsAxis, 0);
    if (chestBone) yawBoneToward(chestBone, chestAxis, 0);
    model.updateMatrixWorld(true);
  }

  function setWalking(next) {
    if (!walk || walking === next) return;
    walking = next;
    if (walking) {
      // С текущей позы плавно входим в шаг: иначе клип стартует рывком.
      capturePoseBlend();
      frozenPose = null;
      walk.enabled = true;
      walk.paused = false;
      walk.setEffectiveWeight(1);
      walkScale = 0.12;
      walk.timeScale = walkScale;
      walk.play();
    } else {
      poseBlend = null;
      walk.setEffectiveWeight(0);
      walkScale = 1;
      walk.timeScale = 1;
    }
  }

  function update(camera, dt, active) {
    const show = !!active && !!model;
    root.visible = show;
    if (!show) {
      hasPrev = false;
      setWalking(false);
      frozenPose = null;
      upperBlend = null;
      coastHold = null;
      gaitHold = 0;
      bodyYawReady = false;
      lastStrafeYaw = 0;
      strafing = false;
      strafeIntent = false;
      smoothDx = 0;
      smoothDz = 0;
      smoothMps = 0;
      turnHold = 0;
      strafeReady = false;
      strafeLeadLeft = true;
      strafePhase = 0;
      poseNeedsStand = true;
      return;
    }
    camera.getWorldDirection(look);
    look.copy(camera.position);
    const eyeX = Number.isFinite(camera.userData.tourEyeE) ? camera.userData.tourEyeE : camera.position.x;
    const eyeZ = Number.isFinite(camera.userData.tourEyeN) ? camera.userData.tourEyeN : camera.position.z;
    const floor = typeof ground === "function"
      ? ground(eyeX, eyeZ)
      : camera.position.y - EYE;
    camera.getWorldDirection(wantFwd);
    const yaw = Math.atan2(wantFwd.x, wantFwd.z);
    // Камера остаётся на месте хода. Софи стоит сзади, голова позади камеры.
    // При наклоне вниз камера уходит вперёд, тело остаётся на месте.
    let girlE = eyeX - Math.sin(yaw) * BODY_BACK;
    let girlN = eyeZ - Math.cos(yaw) * BODY_BACK;
    // Сзади камеры тело ближе к стене: не пускать Софи в шкаф и стену.
    if (typeof clearWall === "function") {
      const kept = clearWall(girlE, girlN, eyeX, eyeZ, yaw);
      if (kept && Number.isFinite(kept[0]) && Number.isFinite(kept[1])) {
        girlE = kept[0];
        girlN = kept[1];
      }
    }
    root.position.set(girlE, floor, girlN);
    root.traverse(hideFromRoom);
    setDrawn(root, true);
    if (poseNeedsStand) {
      root.updateMatrixWorld(true);
      applyStandPose();
      rememberStandFeet();
      if (standFootY > 0) applyStandPose();
      captureHipsCalm();
      poseNeedsStand = false;
      frozenPose = null;
    }
    const step = Math.min(0.05, dt || 0);
    const wasWalking = walking;
    const dx = eyeX - prev.x;
    const dz = eyeZ - prev.z;
    const dist = hasPrev ? Math.hypot(dx, dz) : 0;
    const mps = step > 1e-4 ? dist / step : 0;
    // Шаг держим, пока тело едет: и на клавишах, и на докате после отпускания.
    // Порог остановки ниже порога старта, иначе у порога шаг мигает и тело дёргается.
    const moved = walking ? mps > WALK_STOP_MPS : mps > WALK_START_MPS;
    prev.set(eyeX, camera.position.y, eyeZ);
    hasPrev = true;
    // Направление берём сглаженным: у шкафа камеру чуть отодвигает от стены,
    // и сырой шаг кадра крутит корпус туда-сюда.
    const dirEase = 1 - Math.exp(-Math.max(0, step) * 7);
    if (moved) {
      const rawYaw = Math.atan2(dx, dz);
      const held = Math.hypot(smoothDx, smoothDz);
      // Смена хода держится два кадра. Один кадр у стены — это отвод камеры, не новый ход.
      const jumped = held > 1e-5 && Math.abs(wrapYaw(rawYaw - Math.atan2(smoothDx, smoothDz))) > 0.7;
      if (jumped) {
        turnHold += 1;
        if (turnHold >= 2) {
          smoothDx = dx;
          smoothDz = dz;
          turnHold = 0;
        }
      } else {
        turnHold = 0;
        smoothDx += (dx - smoothDx) * dirEase;
        smoothDz += (dz - smoothDz) * dirEase;
      }
      smoothMps += (mps - smoothMps) * dirEase;
    } else if (!walking) {
      smoothDx = 0;
      smoothDz = 0;
      smoothMps = 0;
      turnHold = 0;
    }
    const keyStrafe = !!camera.userData.tourStrafe;
    const keyForward = !!camera.userData.tourForward;
    if (keyStrafe) strafeIntent = true;
    if (keyForward) strafeIntent = false;
    if (moved) {
      stopEase = 0;
      lastWalkMps = smoothMps > 0.02 ? smoothMps : mps;
      const moveDist = Math.hypot(smoothDx, smoothDz);
      const moveYaw = moveDist > 1e-5 ? Math.atan2(smoothDx, smoothDz) : Math.atan2(dx, dz);
      const rel = wrapYaw(moveYaw - yaw);
      const sideMove = Math.abs(rel) > 0.7 && Math.abs(rel) < 2.4;
      // Боком шаг клипа иначе идёт в зеркало: стопы то ближе к стеклу, то дальше.
      // У шкафа отвод камеры не снимает боковой шаг, пока ход в сторону не кончился.
      const wasStrafing = strafing;
      let nextStrafe = strafing;
      if (keyStrafe) nextStrafe = true;
      else if (keyForward) nextStrafe = sideMove;
      else if (strafeIntent) nextStrafe = true;
      else if (strafing && Math.abs(rel) > 0.4 && Math.abs(rel) < 2.6) nextStrafe = true;
      else nextStrafe = sideMove;
      // Боковая клавиша включает шаг сразу. Короткий отвод у шкафа
      // не должен на один кадр сменить шаг вперёд на боковой и обратно.
      if (keyStrafe) {
        strafing = true;
        gaitHold = 0;
      } else if (nextStrafe !== strafing) {
        gaitHold += step;
        if (gaitHold >= GAIT_HOLD_SEC) {
          strafing = nextStrafe;
          gaitHold = 0;
        }
      } else {
        gaitHold = 0;
      }
      if (wasStrafing !== strafing) captureUpperBlend();
      lastStrafeYaw = strafing ? moveYaw : yaw;
      setWalking(true);
    } else if (walking) {
      stopEase += step;
      lastWalkMps *= Math.exp(-step * 10);
      if (stopEase >= STOP_EASE_SEC) setWalking(false);
    } else {
      setWalking(false);
      strafing = false;
      strafeIntent = false;
    }
    if (walking && (!moved || dist < 0.0025)) {
      // Камера уже стоит, а шаг ещё гаснет. Позу держим: иначе смешение
      // и боковой шаг ещё двигают голову, и в зеркале она едет после остановки.
      // Микросдвиг у шкафа тоже считаем остановкой: голова иначе уходит назад, пока вид стоит.
      if (!coastHold) captureCoastHold();
      restoreCoastHold();
    } else {
      coastHold = null;
    }
    if (walk && walking && !strafing) {
      const wantScale = Math.min(12, Math.max(0.12, lastWalkMps / WALK_CLIP_MPS));
      const ease = 1 - Math.exp(-Math.max(0, step) * 6);
      walkScale += (wantScale - walkScale) * ease;
      // Тело уже встало: клип не крутим дальше, иначе голова в зеркале ещё едет.
      walk.timeScale = moved ? walkScale : 0;
      walk.setEffectiveWeight(1);
    } else if (walk && strafing) {
      walk.setEffectiveWeight(0);
    }
    if (!bodyYawReady) {
      bodyYaw = yaw;
      bodyYawReady = true;
    }
    // Боком лицо остаётся к камере: шаг идёт в сторону, корпус не разворачиваем вдоль хода.
    // На остановке корпус не доворачиваем: замираем как шли.
    if (walking) {
      const wantYaw = yaw;
      const turn = wrapYaw(wantYaw - bodyYaw);
      const ease = 1 - Math.exp(-Math.max(0, step) * 8);
      bodyYaw = wrapYaw(bodyYaw + turn * ease);
    }
    root.rotation.set(0, bodyYaw, 0);
    if (coastHold) {
      restoreCoastHold();
    } else if (walking && strafing) {
      const left = bodyLeft(strafeTarget);
      const keyDir = camera.userData.tourStrafeDir || 0;
      const sideAmt = keyDir !== 0 ? keyDir : (dx * left.x + dz * left.z);
      const leadLeft = sideAmt >= 0;
      // Ведущую ногу меняем сразу, как сменилась сторона хода.
      // Иначе после разворота стопы ещё идут в прошлую сторону и волочатся.
      if (!strafeReady) {
        if (Math.abs(sideAmt) > 0.006) {
          beginStrafe(leadLeft);
          // Со стойки сразу в боковой шаг: смешение иначе тянет стопы назад.
          // С хода вперёд позу смешиваем, иначе в зеркале тело прыгает.
          if (wasWalking) capturePoseBlend();
          else poseBlend = null;
        }
      } else if (Math.abs(sideAmt) > 0.006 && strafeLeadLeft !== leadLeft) beginStrafe(leadLeft);
    } else if (walking) {
      if (strafeReady) capturePoseBlend();
      strafeReady = false;
      if (mixer) mixer.update(step);
      holdCalmHead();
    } else {
      // На остановке позу не переставляем: замираем как шли, голову чуть крутим.
      // Уехавший таз на тело вернуть: иначе после бокового шага персонаж продолжает уезжать.
      if (hipsBone && hipsCalmP && hipsBone.position.distanceTo(hipsCalmP) > 0.08) restoreHipsRest();
      if (!frozenPose) captureFrozenPose();
      restoreFrozenPose();
    }
    if (!coastHold) {
      applyPoseBlend(step);
      applyUpperBlend(step);
      // Боковой шаг ставим после смешения: иначе стопы снова тянет в прошлую позу.
      if (walking && strafing && strafeReady) {
        applyCalmUpper();
        placeStrafeLegs(step, dist);
        applyWalkArms(step);
        holdCalmHead();
      }
      keepHeadForward(step, performance.now());
    }
  }

  return {
    root,
    update,
    ready,
    setDrawn: (on) => setDrawn(root, !!on),
  };
}
