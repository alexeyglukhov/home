/**
 * Main-thread client for glb-parse-worker.js.
 * Parse/meshopt run in Worker; here we only rebuild Mesh/BufferGeometry (chunked).
 */
import * as THREE from "three";

const TYPED = {
  Float32Array,
  Uint16Array,
  Uint32Array,
  Int16Array,
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
};

let workerFailed = false;
let reqId = 0;
// Пул воркеров: разбор GLB — самая долгая часть загрузки, один воркер
// упирается в одно ядро. 3 воркера дают ~2–3× по разбору на многоядерных CPU.
const MAX_WORKERS = 3;
const workerSlots = [];

function createWorkerSlot() {
  const slot = { worker: null, pending: new Map(), failed: false };
  try {
    const w = new Worker(new URL("./glb-parse-worker.js?v=6", import.meta.url), {
      type: "module",
    });
    slot.worker = w;
    w.onmessage = (ev) => {
      const data = ev.data || {};
      const p = slot.pending.get(data.id);
      if (!p) return;
      slot.pending.delete(data.id);
      if (data.ok) p.resolve(data.payload);
      else p.reject(new Error(data.error || "glb worker failed"));
    };
    w.onerror = (err) => {
      const detail = [
        err?.message,
        err?.filename,
        err?.lineno != null ? `:${err.lineno}` : "",
        err?.colno != null ? `:${err.colno}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      console.warn("glb worker error", detail || err);
      slot.failed = true;
      for (const [, p] of slot.pending) {
        p.reject(new Error(detail ? `glb worker crashed: ${detail}` : "glb worker crashed"));
      }
      slot.pending.clear();
      try { w.terminate(); } catch { /* ignore */ }
      if (workerSlots.every((s) => s.failed)) workerFailed = true;
    };
    w.onmessageerror = (err) => {
      console.warn("glb worker messageerror", err);
    };
  } catch (err) {
    console.warn("glb worker create", err);
    slot.failed = true;
    if (workerSlots.length && workerSlots.every((s) => s.failed)) workerFailed = true;
  }
  workerSlots.push(slot);
  return slot;
}

function getWorkerSlot() {
  if (workerFailed) return null;
  if (!workerSlots.length) {
    const n = Math.max(1, Math.min(MAX_WORKERS, (navigator.hardwareConcurrency || 4) - 1));
    for (let i = 0; i < n; i++) createWorkerSlot();
  }
  let best = null;
  for (const s of workerSlots) {
    if (s.failed) continue;
    if (!best || s.pending.size < best.pending.size) best = s;
  }
  return best;
}

function typedFrom(desc) {
  if (!desc?.buffer) return null;
  const Ctor = TYPED[desc.type] || Float32Array;
  return new Ctor(desc.buffer);
}

function rebuildMaterial(desc, images) {
  if (!desc) {
    return new THREE.MeshStandardMaterial({ color: 0xcccccc });
  }
  const transmission = desc.transmission ?? 0;
  // Настоящее transmission рисует всю сцену второй раз: кадр падает примерно до 20 FPS.
  // Стекло душа оставляем прозрачным обычным материалом, без этого второго прохода.
  const glass = transmission > 0.01;
  const mat = new THREE.MeshStandardMaterial({
    name: desc.name || "",
    color: desc.color ?? 0xffffff,
    metalness: glass ? 0 : (desc.metalness ?? 0),
    roughness: glass ? Math.min(desc.roughness ?? 0.08, 0.12) : (desc.roughness ?? 1),
    opacity: glass ? Math.min(desc.opacity ?? 1, 0.28) : (desc.opacity ?? 1),
    transparent: glass || !!desc.transparent,
    side: desc.side ?? THREE.FrontSide,
    depthWrite: glass ? false : desc.depthWrite !== false,
    flatShading: !!desc.flatShading,
    emissive: desc.emissive ?? 0,
    emissiveIntensity: desc.emissiveIntensity ?? 1,
  });
  if (glass) mat.userData.showerGlass = true;
  const bind = (key, idx) => {
    if (idx == null || idx < 0) return;
    const img = images[idx];
    if (!img || img.kind !== "bitmap" || !img.bitmap) return;
    const tex = new THREE.Texture(img.bitmap);
    tex.flipY = false; // glTF
    tex.colorSpace = key === "map" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    mat[key] = tex;
  };
  bind("map", desc.map);
  bind("normalMap", desc.normalMap);
  bind("roughnessMap", desc.roughnessMap);
  bind("metalnessMap", desc.metalnessMap);
  bind("aoMap", desc.aoMap);
  return mat;
}

function rebuildMesh(spec, materials) {
  const geo = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(spec.attrs || {})) {
    const arr = typedFrom(attr);
    if (!arr) continue;
    geo.setAttribute(
      name,
      new THREE.BufferAttribute(arr, attr.itemSize, !!attr.normalized),
    );
  }
  if (spec.index) {
    const arr = typedFrom(spec.index);
    if (arr) geo.setIndex(new THREE.BufferAttribute(arr, 1));
  }
  if (spec.groups?.length) {
    for (const g of spec.groups) {
      geo.addGroup(g.start, g.count, g.materialIndex || 0);
    }
  }
  const mats = (spec.materials || []).map((id) =>
    id >= 0 && materials[id] ? materials[id] : materials[0],
  );
  const material = mats.length > 1 ? mats : (mats[0] || materials[0]);
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = spec.name || "";
  mesh.matrixAutoUpdate = false;
  mesh.matrix.fromArray(spec.matrix);
  const glass = (Array.isArray(material) ? material : [material]).some(
    (m) => m && (m.userData?.showerGlass || (m.transmission || 0) > 0.5),
  );
  mesh.castShadow = glass ? false : !!spec.castShadow;
  mesh.receiveShadow = !!spec.receiveShadow;
  mesh.frustumCulled = spec.frustumCulled !== false;
  return mesh;
}

/**
 * Rebuild scene from worker payload; yields every `chunk` meshes so UI stays alive.
 */
export async function unpackGlbPayload(payload, { chunk = 6, yieldFn = null } = {}) {
  const images = payload.images || [];
  const materials = (payload.materials || []).map((m) => rebuildMaterial(m, images));
  const root = new THREE.Group();
  root.name = "glb-worker-root";
  const meshes = payload.meshes || [];
  for (let i = 0; i < meshes.length; i++) {
    root.add(rebuildMesh(meshes[i], materials));
    if (yieldFn && chunk > 0 && i > 0 && i % chunk === 0) {
      await yieldFn();
    }
  }
  return root;
}

/**
 * Parse GLB ArrayBuffer in worker. Rejects if worker unavailable.
 * @param {ArrayBuffer} buffer
 * @param {string} [path]
 */
export function parseGlbInWorker(buffer, path = "") {
  const slot = getWorkerSlot();
  if (!slot) return Promise.reject(new Error("no worker"));
  const id = ++reqId;
  return new Promise((resolve, reject) => {
    slot.pending.set(id, { resolve, reject });
    // Transfer a copy so caller can keep original if needed
    const copy = buffer.slice(0);
    try {
      slot.worker.postMessage({ id, buffer: copy, path }, [copy]);
    } catch (err) {
      slot.pending.delete(id);
      reject(err);
    }
  });
}

export function glbWorkerAvailable() {
  return !workerFailed && typeof Worker !== "undefined";
}
