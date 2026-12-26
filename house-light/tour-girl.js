/**
 * Девушка экскурсии. В обычном виде её нет: камера стоит у глаз.
 * В зеркале она стоит на полу там же, где идущий, и шагает вместе с ним.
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
const BODY_BACK = 0.14;
/** Скорость исходного шага Софи: за цикл таз уходит примерно на 1.32 м за 1.375 с. */
const WALK_CLIP_MPS = 0.96;
const WALK_START_MPS = 0.05;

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
        values[i] = tgtP.x + dx;
        values[i + 1] = tgtP.y + dy;
        values[i + 2] = tgtP.z + dz;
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

function paintSkin(root) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat) continue;
      if (mat.isMeshStandardMaterial || mat.isMeshPhysicalMaterial) {
        mat.metalness = 0.03;
        mat.roughness = /hair/i.test(mat.name || "") ? 0.48 : 0.64;
        mat.envMapIntensity = 0.35;
        mat.needsUpdate = true;
      }
    }
  });
}

function isHeadMesh(obj) {
  return /hair|eyelash/i.test(obj?.name || "");
}

function setDrawn(root, full) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    // В обычном кадре волосы и ресницы у камеры не рисуем, тело видно.
    obj.visible = full || !isHeadMesh(obj);
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat) continue;
      mat.colorWrite = true;
      mat.depthWrite = true;
    }
  });
}


export function createTourGirl({ scene, ground = null }) {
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
  let standRest = null;
  let standIdleTime = 0;
  let frozenPose = null;
  let calmHeadQ = null;
  let calmNeckQ = null;
  let calmNeckP = null;
  let smoothHeadY = NaN;
  const leftFootPos = new THREE.Vector3();
  const rightFootPos = new THREE.Vector3();
  const headPos = new THREE.Vector3();
  const neckWorld = new THREE.Vector3();
  const headScaleWas = new THREE.Vector3(1, 1, 1);
  const neckScaleWas = new THREE.Vector3(1, 1, 1);
  let headCollapsed = false;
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
  let passCamera = null;

  function hideFromRoom(obj) {
    // Слой 0: карта теней в Three.js смотрит слои основной камеры, не камеры тени.
    obj.layers.set(0);
    obj.userData.tourGirl = true;
    if (obj.isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.frustumCulled = false;
      if (!obj.userData.girlPassHook) {
        obj.userData.girlPassHook = true;
        // Тень рисуется раньше цвета: голову и волосы вернуть до карты теней.
        obj.onBeforeShadow = () => {
          restoreHead();
        };
        obj.onBeforeRender = (_renderer, _scene, cam) => {
          if (passCamera && cam === passCamera) collapseHead();
          else restoreHead();
        };
      }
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
      : 0;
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
    if (Math.abs(lookYaw) > lookLimit) lookYaw = Math.sign(lookYaw) * lookLimit;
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
    // В обычном кадре тело видно, голову у камеры прячем. Тень остаётся.
    setDrawn(root, false);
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
    const footY = (leftFootPos.y + rightFootPos.y) * 0.5;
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

  function dampHeadBob(dt) {
    if (!walking || !headBone || !neckBone?.parent) return;
    model.updateMatrixWorld(true);
    headBone.getWorldPosition(headPos);
    if (!Number.isFinite(smoothHeadY)) smoothHeadY = headPos.y;
    const follow = 1 - Math.exp(-Math.max(0, dt) * 7);
    smoothHeadY += (headPos.y - smoothHeadY) * follow;
    // Таз на скорости 5 качает голову вверх-вниз. Гасим быстрый ход, медленный оставляем.
    const dy = (smoothHeadY - headPos.y) * 0.86;
    if (Math.abs(dy) < 1e-5) return;
    neckBone.getWorldPosition(neckWorld);
    neckWorld.y += dy;
    neckBone.parent.worldToLocal(neckWorld);
    neckBone.position.copy(neckWorld);
    neckBone.updateMatrixWorld(true);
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

  function setWalking(next) {
    if (!walk || walking === next) return;
    walking = next;
    if (walking) {
      frozenPose = null;
      smoothHeadY = NaN;
      walk.reset().setEffectiveWeight(1).fadeIn(0.12).play();
    } else {
      smoothHeadY = NaN;
      walk.setEffectiveWeight(0);
      walk.timeScale = 1;
    }
  }

  function update(camera, dt, active) {
    const show = !!active && !!model;
    root.visible = show;
    passCamera = camera;
    if (!show) {
      hasPrev = false;
      setWalking(false);
      frozenPose = null;
      restoreHead();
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
    // Тело и ноги стоят на месте хода. При наклоне вниз уходит только камера.
    root.position.set(
      eyeX - Math.sin(yaw) * BODY_BACK,
      floor,
      eyeZ - Math.cos(yaw) * BODY_BACK,
    );
    root.rotation.set(0, yaw, 0);
    root.traverse(hideFromRoom);
    setDrawn(root, false);
    const step = Math.min(0.05, dt || 0);
    const dx = eyeX - prev.x;
    const dz = eyeZ - prev.z;
    const dist = hasPrev ? Math.hypot(dx, dz) : 0;
    const mps = step > 1e-4 ? dist / step : 0;
    // Шаг держим, пока тело едет: и на клавишах, и на докате после отпускания.
    const moved = mps > WALK_START_MPS;
    prev.set(eyeX, camera.position.y, eyeZ);
    hasPrev = true;
    setWalking(moved);
    if (walk && walking) {
      walk.timeScale = Math.min(12, Math.max(0.4, mps / WALK_CLIP_MPS));
    }
    if (walking) {
      if (mixer) mixer.update(step);
      holdCalmHead();
    } else {
      // На остановке позу не переставляем: замираем как шли, голову чуть крутим.
      if (!frozenPose) captureFrozenPose();
      restoreFrozenPose();
    }
    keepHeadForward(step, performance.now());
    dampHeadBob(step);
  }

  function collapseHead() {
    if (headCollapsed) return;
    if (neckBone) {
      neckScaleWas.copy(neckBone.scale);
      neckBone.scale.setScalar(0.001);
    }
    if (headBone) {
      headScaleWas.copy(headBone.scale);
      headBone.scale.setScalar(0.001);
    }
    model?.updateMatrixWorld(true);
    headCollapsed = true;
  }

  function restoreHead() {
    if (!headCollapsed) return;
    if (neckBone) neckBone.scale.copy(neckScaleWas);
    if (headBone) headBone.scale.copy(headScaleWas);
    model?.updateMatrixWorld(true);
    headCollapsed = false;
  }

  function prepareShadow() {
    restoreHead();
  }

  return {
    root,
    update,
    ready,
    setDrawn: (on) => setDrawn(root, !!on),
    collapseHead,
    restoreHead,
    prepareShadow,
  };
}
