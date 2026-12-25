/**
 * Module Worker: GLB + meshopt decode/parse off the main thread.
 * Returns flat mesh list + transferable ArrayBuffers / ImageBitmaps.
 *
 * Uses GLTFLoader.rel.js (relative `./three.module.js`) — module workers do not
 * inherit the page import map for bare `'three'`, which crashed the first version.
 */
import { GLTFLoader } from "./vendor/GLTFLoader.rel.js";
import { MeshoptDecoder } from "./vendor/meshopt_decoder.module.js";

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);

/**
 * Dense copy of a buffer attribute.
 * meshopt / KHR_mesh_quantization often use InterleavedBufferAttribute (stride > itemSize).
 * Slicing the underlying array or a naive toArray into the same typed ctor garbles verts
 * into “colorful piles”. Always expand via getX/Y/Z (applies normalize) into Float32,
 * except index buffers which stay integer.
 */
function packAttribute(attr, { index = false } = {}) {
  if (!attr?.array) return null;
  const itemSize = attr.itemSize;
  const count = attr.count;
  if (index) {
    const use32 = count > 65535 || attr.array instanceof Uint32Array;
    const dense = use32 ? new Uint32Array(count) : new Uint16Array(count);
    for (let i = 0; i < count; i++) dense[i] = attr.getX(i);
    return {
      type: use32 ? "Uint32Array" : "Uint16Array",
      itemSize: 1,
      normalized: false,
      buffer: dense.buffer,
    };
  }
  const dense = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    const o = i * itemSize;
    dense[o] = attr.getX(i);
    if (itemSize >= 2) dense[o + 1] = attr.getY(i);
    if (itemSize >= 3) dense[o + 2] = attr.getZ(i);
    if (itemSize >= 4) dense[o + 3] = attr.getW(i);
  }
  return {
    type: "Float32Array",
    itemSize,
    normalized: false,
    buffer: dense.buffer,
  };
}

function packGeometry(geo) {
  const attrs = {};
  const transfer = [];
  for (const name of Object.keys(geo.attributes)) {
    const packed = packAttribute(geo.attributes[name]);
    if (!packed) continue;
    attrs[name] = packed;
    transfer.push(packed.buffer);
  }
  let index = null;
  if (geo.index) {
    const packed = packAttribute(geo.index, { index: true });
    if (packed) {
      index = { type: packed.type, buffer: packed.buffer };
      transfer.push(packed.buffer);
    }
  }
  return {
    attrs,
    index,
    groups: (geo.groups || []).map((g) => ({
      start: g.start,
      count: g.count,
      materialIndex: g.materialIndex || 0,
    })),
    transfer,
  };
}

function packMaterial(mat, imageList, imageMap, transfer) {
  if (!mat) return null;
  const out = {
    type: mat.type || "MeshStandardMaterial",
    name: mat.name || "",
    color: mat.color?.isColor ? mat.color.getHex() : 0xffffff,
    metalness: typeof mat.metalness === "number" ? mat.metalness : 0,
    roughness: typeof mat.roughness === "number" ? mat.roughness : 1,
    opacity: typeof mat.opacity === "number" ? mat.opacity : 1,
    transparent: !!mat.transparent,
    side: typeof mat.side === "number" ? mat.side : 0,
    depthWrite: mat.depthWrite !== false,
    flatShading: !!mat.flatShading,
    map: -1,
    normalMap: -1,
    roughnessMap: -1,
    metalnessMap: -1,
    aoMap: -1,
    emissive: mat.emissive?.isColor ? mat.emissive.getHex() : 0,
    emissiveIntensity: mat.emissiveIntensity ?? 1,
    // MeshPhysicalMaterial: без transmission стекло душа становится глухой плитой.
    transmission: typeof mat.transmission === "number" ? mat.transmission : 0,
    ior: typeof mat.ior === "number" ? mat.ior : 1.5,
    thickness: typeof mat.thickness === "number" ? mat.thickness : 0,
    clearcoat: typeof mat.clearcoat === "number" ? mat.clearcoat : 0,
    clearcoatRoughness: typeof mat.clearcoatRoughness === "number" ? mat.clearcoatRoughness : 0,
  };
  const addMap = (key, tex) => {
    if (!tex?.image) return;
    const img = tex.image;
    let id = imageMap.get(img);
    if (id == null) {
      id = imageList.length;
      imageMap.set(img, id);
      if (typeof ImageBitmap !== "undefined" && img instanceof ImageBitmap) {
        imageList.push({ kind: "bitmap", bitmap: img });
        transfer.push(img);
      } else if (typeof OffscreenCanvas !== "undefined" && img instanceof OffscreenCanvas) {
        imageList.push({ kind: "canvas", width: img.width, height: img.height });
      } else {
        imageList.push({ kind: "skip" });
      }
    }
    out[key] = id;
  };
  addMap("map", mat.map);
  addMap("normalMap", mat.normalMap);
  addMap("roughnessMap", mat.roughnessMap);
  addMap("metalnessMap", mat.metalnessMap);
  addMap("aoMap", mat.aoMap);
  return out;
}

function packScene(root) {
  const transfer = [];
  const imageList = [];
  const imageMap = new Map();
  const materials = [];
  const matMap = new Map();
  const meshes = [];

  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    const geoPack = packGeometry(obj.geometry);
    transfer.push(...geoPack.transfer);

    const srcMats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const matIds = srcMats.map((m) => {
      if (!m) return -1;
      let id = matMap.get(m);
      if (id == null) {
        id = materials.length;
        matMap.set(m, id);
        materials.push(packMaterial(m, imageList, imageMap, transfer));
      }
      return id;
    });

    const e = obj.matrixWorld.elements;
    meshes.push({
      name: obj.name || "",
      matrix: Array.from(e),
      attrs: geoPack.attrs,
      index: geoPack.index,
      groups: geoPack.groups,
      materials: matIds,
      castShadow: !!obj.castShadow,
      receiveShadow: !!obj.receiveShadow,
      frustumCulled: obj.frustumCulled !== false,
    });
  });

  return {
    payload: { materials, meshes, images: imageList },
    transfer,
  };
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  const { id, buffer, path } = msg;
  if (id == null || !buffer) {
    self.postMessage({ id, ok: false, error: "bad message" });
    return;
  }
  try {
    if (MeshoptDecoder.ready) await MeshoptDecoder.ready;
    const copy = buffer.slice(0); // parse may detach
    const gltf = await loader.parseAsync(copy, path || "");
    const root = gltf.scene || gltf.scenes?.[0];
    if (!root) throw new Error("no scene");
    const { payload, transfer } = packScene(root);
    self.postMessage({ id, ok: true, payload }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
