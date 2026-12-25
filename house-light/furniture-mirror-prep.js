/**
 * Зеркальные панели (W09/W10/M01): metalness≈1 без envMap → чёрные двери.
 * Env вешаем ТОЛЬКО на Mirror-материалы, не на scene.environment
 * (глобальный IBL/ACES ломает цвета дома и машин).
 * Intensity выше 1 без tone mapping выжигает зеркало в белую лампу.
 */
import * as THREE from "three";
import { RoomEnvironment } from "./vendor/RoomEnvironment.js";

function isMirrorMaterial(mat) {
  if (!mat) return false;
  const name = (mat.name || "").toLowerCase();
  return name.includes("mirror") || name.includes("зеркал");
}

function isMirrorMesh(obj) {
  const n = `${obj.name || ""} ${obj.parent?.name || ""}`.toLowerCase();
  return n.includes("mirrored door | inset") || (n.includes("mirror") && n.includes("inset"));
}

let mirrorEnvMap = null;

/** Один раз с основного или каталожного renderer. */
export function ensureMirrorEnvMap(renderer) {
  if (mirrorEnvMap || !renderer) return mirrorEnvMap;
  const pmrem = new THREE.PMREMGenerator(renderer);
  mirrorEnvMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  return mirrorEnvMap;
}

function fixMirrorNormals(obj) {
  const geo = obj.geometry;
  if (!geo || geo.userData._mirrorNormals) return;
  try {
    geo.computeVertexNormals();
    geo.userData._mirrorNormals = true;
  } catch {
    /* keep original */
  }
}

/** Сделать зеркальные вставки серебристыми с локальным envMap. */
export function prepareMirrorFurniture(model, renderer = null) {
  if (!model) return model;
  const env = ensureMirrorEnvMap(renderer) || mirrorEnvMap;
  model.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    let touched = false;
    const next = mats.map((mat) => {
      if (!mat || (!isMirrorMaterial(mat) && !isMirrorMesh(obj))) return mat;
      touched = true;
      const m = mat.clone();
      if ("metalness" in m) m.metalness = 1;
      if ("roughness" in m) m.roughness = 0.04;
      if ("color" in m) m.color.set(0xd8e0e6);
      if (env && "envMap" in m) {
        m.envMap = env;
        // 1.75 без tone mapping клипует отражение в белый: шкаф светится как лампа.
        m.envMapIntensity = 1;
      }
      m.side = THREE.DoubleSide;
      m.name = mat.name || "Mirror";
      return m;
    });
    if (touched) {
      obj.material = next.length === 1 ? next[0] : next;
      // У M01 исходные нормали гранёные: в правке круг читается многоугольником.
      // В экскурсии tour-batch пересчитывает нормали из‑за mirrorZ — там круг.
      fixMirrorNormals(obj);
    }
  });
  return model;
}

export function needsMirrorPrep(idOrFile = "") {
  const s = String(idOrFile);
  return s.includes("W09") || s.includes("W10") || s.includes("M01")
    || /heirloom-mirrored|mirrored-armoire|W10|M01/i.test(s);
}
