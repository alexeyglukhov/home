/**
 * Персонаж экскурсии. Камера стоит на месте хода.
 * Тело сдвинуто назад, чтобы голова целиком осталась позади камеры.
 * В зеркале персонаж шагает вместе с идущим.
 */
import * as THREE from "three";
import { GLTFLoader } from "./vendor/GLTFLoader.js";
import { MeshoptDecoder } from "./vendor/meshopt_decoder.module.js";
import { createRig, bindMoves, createMotion, poseIdle } from "./character-motion.js?v=1";

const EYE = 1.50;
/** Назад от камеры: лицо и запас, чтобы голова не попадала в кадр. */
const BODY_BACK = 0.28;
const CHARACTER_KEY = "house-light-character";
const ASSET_V = 1;
const DIR = "./models/characters/";

// id, имя, подпись, файл, пол, стиль, рост в метрах
const ROSTER = [
  ["sophie", "Софи", "Оранжевый свитшот", "sophie", "f", "casual", 1.55],
  ["artem", "Артём", "Поло и шорты", "male-adult-01", "m", "casual", 1.61],
  ["alina", "Алина", "Розовая рубашка и джинсы", "female-adult-01", "f", "casual", 1.56],
  ["mark", "Марк", "Джинсовая куртка", "male-adult-12", "m", "casual", 1.62],
  ["diana", "Диана", "Фиолетовый топ", "female-adult-03", "f", "casual", 1.56],
  ["ilya", "Илья", "Красный джемпер", "male-adult-06", "m", "casual", 1.61],
  ["vera", "Вера", "Кожаная куртка", "female-adult-04", "f", "casual", 1.57],
  ["leon", "Леон", "Толстовка с капюшоном", "male-adult-04", "m", "casual", 1.62],
  ["nika", "Ника", "Спортивный костюм", "female-adult-12", "f", "sport", 1.55],
  ["timur", "Тимур", "Красная олимпийка", "male-adult-10", "m", "sport", 1.60],
  ["olga", "Ольга", "Пиджак и джинсы", "female-adult-05", "f", "smart", 1.56],
  ["pavel", "Павел", "Голубая рубашка", "male-adult-08", "m", "smart", 1.61],
  ["kira", "Кира", "Серая футболка", "female-adult-08", "f", "casual", 1.56],
  ["oleg", "Олег", "Жилет и борода", "male-adult-05", "m", "casual", 1.62],
  ["maya", "Майя", "Майка и спортивные брюки", "sports-female-02", "f", "sport", 1.56],
  ["amir", "Амир", "Синяя толстовка", "male-adult-17", "m", "sport", 1.61],
  ["elena", "Елена", "Жилет и джинсы", "female-adult-13", "f", "smart", 1.56],
  ["gleb", "Глеб", "Деловой костюм", "business-male-02", "m", "smart", 1.62],
  ["nina", "Нина", "Очки и бордовый жакет", "business-female-02", "f", "smart", 1.55],
  ["viktor", "Виктор", "Твидовый пиджак", "male-adult-03", "m", "smart", 1.60],
  ["liza", "Лиза", "Зелёная футболка", "female-adult-17", "f", "casual", 1.56],
];

export const CHARACTERS = ROSTER.map(([id, name, note, file, sex, style, height]) => ({
  id, name, note, sex, style, height,
  file: `${DIR}${file}.glb?v=${ASSET_V}`,
  thumb: `${DIR}thumbs/${id}.webp?v=${ASSET_V}`,
}));

function characterById(id) {
  return CHARACTERS.find((item) => item.id === id) || CHARACTERS[0];
}

function readCharacterId() {
  try {
    return characterById(localStorage.getItem(CHARACTER_KEY)).id;
  } catch {
    return CHARACTERS[0].id;
  }
}

function writeCharacterId(id) {
  try { localStorage.setItem(CHARACTER_KEY, id); } catch { /* ignore */ }
}

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
const movesCache = new Map();

function loadMoves(sex) {
  if (!movesCache.has(sex)) {
    const job = loader.loadAsync(`${DIR}moves-${sex}.glb?v=${ASSET_V}`);
    job.catch(() => movesCache.delete(sex));
    movesCache.set(sex, job);
  }
  return movesCache.get(sex);
}

/** Матовые материалы: Lambert без блика, рельеф одежды и лица остаётся. */
function matteMaterial(mat, meshName) {
  const hair = /hair|eyelash/i.test(`${meshName} ${mat.name}`);
  const next = new THREE.MeshLambertMaterial({
    name: mat.name || "",
    color: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
    map: mat.map || null,
    normalMap: hair ? null : mat.normalMap || null,
    side: mat.side,
    alphaTest: mat.alphaTest || 0,
  });
  if (next.normalMap) next.normalScale.set(0.8, 0.8);
  if (next.map) next.map.anisotropy = 4;
  return next;
}

/** Загружает модель, приводит её к росту и готовит набор движений. */
export async function loadCharacterRig(spec) {
  const [gltf, movesGltf] = await Promise.all([loader.loadAsync(spec.file), loadMoves(spec.sex)]);
  const model = gltf.scene;
  model.traverse((obj) => {
    if (!obj.isMesh) return;
    const old = obj.material;
    obj.material = matteMaterial(old, obj.name);
    old.dispose();
    obj.frustumCulled = false;
  });
  model.updateMatrixWorld(true);
  const rig = createRig(model);
  const moves = bindMoves(rig, movesGltf);
  poseIdle(rig, moves);
  const box = new THREE.Box3();
  model.traverse((obj) => {
    if (!obj.isSkinnedMesh) return;
    obj.skeleton.update();
    obj.computeBoundingBox();
    box.union(obj.boundingBox.clone().applyMatrix4(obj.matrixWorld));
  });
  const tall = box.max.y - box.min.y;
  const scale = spec.height / (Number.isFinite(tall) && tall > 0.3 ? tall : 1.75);
  const holder = new THREE.Group();
  model.scale.setScalar(scale);
  if (Number.isFinite(box.min.y)) model.position.y = -box.min.y * scale;
  holder.add(model);
  return { spec, holder, model, rig, moves, scale };
}

export function disposeCharacterRig(ch) {
  if (!ch) return;
  ch.holder.removeFromParent();
  ch.model.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.geometry?.dispose();
    obj.skeleton?.dispose();
    obj.material.map?.dispose();
    obj.material.normalMap?.dispose();
    obj.material.dispose();
  });
}

export function createTourGirl({ scene, ground = null, clearWall = null }) {
  const root = new THREE.Group();
  root.name = "tour-girl";
  root.visible = false;
  root.userData.tourGirl = true;
  scene.add(root);

  const look = new THREE.Vector3();
  const input = { x: 0, z: 0, yaw: 0, moveX: 0, moveZ: 0, intent: "" };
  let current = null;
  let motion = null;
  let hasPrev = false;
  let prevX = 0;
  let prevZ = 0;
  let characterId = readCharacterId();
  let loadToken = 0;
  let ready = null;

  function setDrawn() {
    if (!current) return;
    current.model.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.visible = true;
      obj.material.colorWrite = true;
      obj.material.depthWrite = true;
    });
  }

  function loadCharacter(id) {
    const spec = characterById(id);
    characterId = spec.id;
    const token = ++loadToken;
    ready = loadCharacterRig(spec).then((ch) => {
      if (token !== loadToken) {
        disposeCharacterRig(ch);
        return null;
      }
      disposeCharacterRig(current);
      current = ch;
      ch.holder.traverse((obj) => {
        // Слой 0: карта теней в Three.js смотрит слои основной камеры.
        obj.layers.set(0);
        obj.userData.tourGirl = true;
        if (obj.isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });
      root.add(ch.holder);
      motion = createMotion(ch.rig, ch.moves, ch.scale);
      hasPrev = false;
      return ch.model;
    }).catch((err) => {
      console.warn("girl model", err);
      if (token === loadToken && current) characterId = current.spec.id;
      return null;
    });
    return ready;
  }

  function setCharacter(id) {
    const spec = characterById(id);
    writeCharacterId(spec.id);
    if (spec.id === characterId && ready) return ready;
    return loadCharacter(spec.id);
  }

  loadCharacter(characterId);

  function update(camera, dt, active) {
    const show = !!active && !!current;
    root.visible = show;
    if (!show) {
      hasPrev = false;
      return;
    }
    const ud = camera.userData;
    const eyeX = Number.isFinite(ud.tourEyeE) ? ud.tourEyeE : camera.position.x;
    const eyeZ = Number.isFinite(ud.tourEyeN) ? ud.tourEyeN : camera.position.z;
    const floor = typeof ground === "function" ? ground(eyeX, eyeZ) : camera.position.y - EYE;
    let yaw = ud.tourYaw;
    if (!Number.isFinite(yaw)) {
      camera.getWorldDirection(look);
      yaw = Math.atan2(look.x, look.z);
    }
    // При наклоне вниз камера уходит вперёд, тело остаётся на месте хода.
    let x = eyeX - Math.sin(yaw) * BODY_BACK;
    let z = eyeZ - Math.cos(yaw) * BODY_BACK;
    if (typeof clearWall === "function") {
      const kept = clearWall(x, z, eyeX, eyeZ, yaw);
      if (kept && Number.isFinite(kept[0]) && Number.isFinite(kept[1])) [x, z] = kept;
    }
    if (!hasPrev) {
      motion.reset(x, z, yaw);
      prevX = eyeX;
      prevZ = eyeZ;
      hasPrev = true;
    }
    input.x = x;
    input.z = z;
    input.yaw = yaw;
    input.moveX = eyeX - prevX;
    input.moveZ = eyeZ - prevZ;
    if (Math.hypot(input.moveX, input.moveZ) > 2) input.moveX = input.moveZ = 0;
    input.intent = ud.tourStrafe ? "side" : ud.tourForward ? (ud.tourBack ? "back" : "forward") : "";
    input.side = ud.tourStrafe ? ud.tourStrafeDir || 0 : 0;
    prevX = eyeX;
    prevZ = eyeZ;
    const bodyYaw = motion.update(Math.min(0.05, dt || 0), input);
    root.position.set(x, floor, z);
    root.rotation.set(0, bodyYaw, 0);
  }

  return {
    root,
    update,
    get ready() { return ready; },
    setDrawn,
    characters: () => CHARACTERS.map((item) => ({ ...item })),
    getCharacter: () => characterId,
    setCharacter,
  };
}
