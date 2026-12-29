/**
 * Движение персонажа на настоящих клипах: шаг, бег, назад, вбок, остановка, поворот.
 * Запуск: node --experimental-loader ./scripts/three-alias.mjs ./scripts/test-character-motion.mjs
 */
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "../vendor/GLTFLoader.js";
import { MeshoptDecoder } from "../vendor/meshopt_decoder.module.js";
import { createRig, bindMoves, createMotion, wrapAngle } from "../character-motion.js";
import { CHARACTERS } from "../tour-girl.js";

const here = (p) => new URL(`../${p.split("?")[0]}`, import.meta.url);
for (const c of CHARACTERS) {
  assert.ok(existsSync(here(c.file)), `нет модели ${c.file}`);
  assert.ok(existsSync(here(c.thumb)), `нет картинки ${c.thumb}`);
}

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);

for (const sex of ["f", "m"]) {
  const buf = readFileSync(here(`models/characters/moves-${sex}.glb`));
  const gltf = await loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "");
  const model = new THREE.Group();
  const clone = (src) => {
    const b = new THREE.Bone();
    b.name = src.name;
    b.position.copy(src.position);
    for (const c of src.children) b.add(clone(c));
    return b;
  };
  model.add(clone(gltf.scene.getObjectByName("mixamorigHips")));
  const holder = new THREE.Group();
  const scale = 0.9;
  model.scale.setScalar(scale);
  holder.add(model);
  const rig = createRig(model);
  const moves = bindMoves(rig, gltf);
  const motion = createMotion(rig, moves, scale);
  const S = motion.state;
  const inp = { x: 0, z: 0, yaw: 0, moveX: 0, moveZ: 0, intent: "", side: 0 };
  const dt = 1 / 60;
  const bone = (n) => rig.bones[rig.at(n)].getWorldPosition(new THREE.Vector3());
  let cycles = 0;
  const run = (sec, vx, vz, intent = "", each) => {
    for (let t = 0; t < sec; t += dt) {
      const before = S.phase;
      Object.assign(inp, { x: inp.x + vx * dt, z: inp.z + vz * dt, moveX: vx * dt, moveZ: vz * dt, intent, side: intent === "side" ? Math.sign(vx) : 0 });
      holder.rotation.y = motion.update(dt, inp);
      holder.position.set(inp.x, 0, inp.z);
      holder.updateMatrixWorld(true);
      let d = S.phase - before;
      if (d > 0.5) d -= 1;
      if (d < -0.5) d += 1;
      cycles += d;
      for (const b of rig.bones) assert.ok(Number.isFinite(b.quaternion.w), "NaN в позе");
      each?.();
    }
  };

  run(0.5, 0, 0);
  assert.equal(S.mode, "idle");

  run(1.5, 0, 1.3, "forward");
  assert.equal(S.mode, "fwd");
  cycles = 0;
  run(2, 0, 1.3, "forward");
  assert.ok(cycles > 1.2 && cycles < 2.4, `темп шага ${cycles / 2}`);

  run(2, 0, 6.5, "forward");
  assert.ok(S.gaitSpeed > moves.run.speed, "на скорости 5 должен быть бег");
  cycles = 0;
  run(2, 0, 11.7, "forward", () => {
    assert.ok(bone("Head").z - inp.z < 0.12, "голова слишком близко к камере");
  });
  assert.ok(cycles / 2 < 2.4, `слишком частый бег ${cycles / 2}`);

  run(1.2, 0, 0);
  assert.equal(S.mode, "idle");
  const gap = Math.abs(bone("LeftFoot").z - bone("RightFoot").z);
  assert.ok(gap < 0.15, `после остановки стопы врозь на ${gap}`);

  run(1, 0, -1.3, "back");
  assert.equal(S.mode, "back");
  cycles = 0;
  run(1, 0, -1.3, "back");
  assert.ok(cycles < -0.5, "назад клип идёт в обратную сторону");

  run(1, 0, 0);
  let planted = 0;
  let prev = null;
  run(3, 2, 0, "side", () => {
    const l = bone("LeftFoot");
    const r = bone("RightFoot");
    assert.ok(l.x > r.x, "ноги скрестились");
    assert.ok(Math.min(l.y, r.y) > 0.05 && Math.min(l.y, r.y) < 0.2, "стопы оторвались от пола");
    if (prev && Math.abs(l.x - prev.x) < 0.002) planted += 1;
    prev = l;
  });
  assert.equal(S.mode, "side");
  assert.ok(planted > 30, `опорная стопа скользит (${planted})`);
  run(1, -2, 0, "side");
  assert.equal(S.side, -1);

  run(1, 0, 0);
  inp.yaw = 1.2;
  run(1.5, 0, 0);
  assert.ok(Math.abs(wrapAngle(S.bodyYaw - 1.2)) < 0.1, "корпус не повернулся за взглядом");
  console.log(`ok ${sex}`);
}
