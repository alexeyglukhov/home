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

let worker = null;
let workerFailed = false;
let reqId = 0;
const pending = new Map();

function getWorker() {
  if (workerFailed) return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL("./glb-parse-worker.js?v=4", import.meta.url), {
      type: "module",
    });
  } catch (err) {
    console.warn("glb worker create", err);
    workerFailed = true;
    return null;
  }
  worker.onmessage = (ev) => {
    const data = ev.data || {};
    const slot = pending.get(data.id);
    if (!slot) return;
    pending.delete(data.id);
    if (data.ok) slot.resolve(data.payload);
    else slot.reject(new Error(data.error || "glb worker failed"));
  };
  worker.onerror = (err) => {
    const detail = [
      err?.message,
      err?.filename,
      err?.lineno != null ? `:${err.lineno}` : "",
      err?.colno != null ? `:${err.colno}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    console.warn("glb worker error", detail || err);
    workerFailed = true;
    for (const [, slot] of pending) {
      slot.reject(new Error(detail ? `glb worker crashed: ${detail}` : "glb worker crashed"));
    }
    pending.clear();
    try { worker.terminate(); } catch { /* ignore */ }
    worker = null;
  };
  worker.onmessageerror = (err) => {
    console.warn("glb worker messageerror", err);
  };
  return worker;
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
  const mat = new THREE.MeshStandardMaterial({
    name: desc.name || "",
    color: desc.color ?? 0xffffff,
    metalness: desc.metalness ?? 0,
    roughness: desc.roughness ?? 1,
    opacity: desc.opacity ?? 1,
    transparent: !!desc.transparent,
    side: desc.side ?? THREE.FrontSide,
    depthWrite: desc.depthWrite !== false,
    flatShading: !!desc.flatShading,
    emissive: desc.emissive ?? 0,
    emissiveIntensity: desc.emissiveIntensity ?? 1,
  });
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
  mesh.castShadow = !!spec.castShadow;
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
  const w = getWorker();
  if (!w) return Promise.reject(new Error("no worker"));
  const id = ++reqId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    // Transfer a copy so caller can keep original if needed
    const copy = buffer.slice(0);
    try {
      w.postMessage({ id, buffer: copy, path }, [copy]);
    } catch (err) {
      pending.delete(id);
      reject(err);
    }
  });
}

export function glbWorkerAvailable() {
  return !workerFailed && typeof Worker !== "undefined";
}
