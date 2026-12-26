/**
 * Снимок мебели для экскурсии: merge по материалу → меньше draw calls.
 * Сборка по кадрам (pump): без longtask 1s+ на первом входе.
 * Исходники скрываются только после готовой пачки; LOD смотрит _tourBatchHidden.
 */
import { mergeGeometries } from "./vendor/utils/BufferGeometryUtils.js";

function mapSig(tex) {
  if (!tex) return "-";
  const img = tex.image;
  const w = img?.width || img?.videoWidth || 0;
  const h = img?.height || img?.videoHeight || 0;
  return `${tex.uuid}:${w}x${h}`;
}

function mirrorFurniture(obj) {
  let cur = obj;
  while (cur) {
    const id = cur.userData?.furnItemId || "";
    if (id === "M01" || id === "W09" || id === "W10") return true;
    cur = cur.parent;
  }
  return false;
}

/** Ключ пачки: текстуры/PBR, не uuid материала (клоны стульев иначе не склеиваются). */
export function materialBatchKey(mat) {
  if (!mat) return "null";
  return [
    mat.type || "mat",
    mat.side ?? 0,
    mat.transparent ? 1 : 0,
    mat.depthWrite === false ? 0 : 1,
    (mat.opacity ?? 1).toFixed(2),
    mat.color?.getHexString?.() || "0",
    (mat.roughness ?? 0).toFixed(3),
    (mat.metalness ?? 0).toFixed(3),
    mat.emissive?.getHexString?.() || "0",
    (mat.emissiveIntensity ?? 1).toFixed(2),
    mapSig(mat.map),
    mapSig(mat.normalMap),
    mapSig(mat.roughnessMap),
    mapSig(mat.metalnessMap),
    mapSig(mat.aoMap),
    mapSig(mat.emissiveMap),
    mat.envMap ? mat.envMap.uuid : "-",
    (mat.envMapIntensity ?? 1).toFixed(2),
    mat.name || "",
  ].join("|");
}

function attrSig(geo) {
  if (!geo?.attributes) return "";
  return Object.keys(geo.attributes).sort().join(",");
}

/** Крупные пачки в shadow map = рывки на повороте; мелкие можно оставить. */
const CAST_MAX_VERTS = 24000;
/** Сколько исходников в одном merge — иначе одна пачка = longtask 300–500 мс. */
const MERGE_CHUNK = 12;

/**
 * @param {typeof import("./vendor/three.module.js")} THREE
 */
export function createTourStaticBatch(THREE) {
  /** @type {import("./vendor/three.module.js").Mesh[]} */
  let batchMeshes = [];
  /** @type {import("./vendor/three.module.js").Object3D[]} */
  let hidden = [];
  /** @type {import("./vendor/three.module.js").Group | null} */
  let batchRoot = null;
  let active = false;
  /** @type {{ mat: any, items: { obj: any, geo: any }[], cast: boolean, receive: boolean, layer1: boolean, layer2: boolean }[]} */
  let queue = [];
  let building = false;

  function disposeBatches() {
    for (const m of batchMeshes) {
      m.geometry?.dispose?.();
    }
    batchMeshes = [];
    if (batchRoot) {
      batchRoot.parent?.remove(batchRoot);
      batchRoot = null;
    }
  }

  function restoreHidden() {
    for (const obj of hidden) {
      if (!obj) continue;
      obj.visible = true;
      if (obj.userData) {
        delete obj.userData._tourBatchHidden;
        if (obj.userData._tourBatchCast != null) {
          obj.castShadow = !!obj.userData._tourBatchCast;
          delete obj.userData._tourBatchCast;
        }
      }
    }
    hidden = [];
  }

  function hideObj(obj) {
    if (!obj || obj.userData?._tourBatchHidden) return;
    hidden.push(obj);
    obj.userData._tourBatchHidden = true;
    obj.userData._tourBatchCast = !!obj.castShadow;
    obj.visible = false;
    obj.castShadow = false;
  }

  function deactivate() {
    building = false;
    queue = [];
    if (!active && !batchMeshes.length && !hidden.length) return;
    active = false;
    disposeBatches();
    restoreHidden();
  }

  /**
   * Собрать очередь merge. Ничего не скрывает — ждём pump().
   * @param {import("./vendor/three.module.js").Object3D} root
   * @returns {{ queued: number, skipped: number }}
   */
  function begin(root) {
    deactivate();
    if (!root) return { queued: 0, skipped: 0 };
    // Не updateMatrixWorld(true): полный проход по мебели ≈ longtask; матрицы уже с кадра.

    /** @type {Map<string, { mat: any, items: { obj: any, geo: any }[], cast: boolean, receive: boolean, layer1: boolean, layer2: boolean }>} */
    const groups = new Map();
    let skipped = 0;

    root.traverse((obj) => {
      if (!obj.isMesh || !obj.visible) return;
      if (!obj.geometry) return;
      if (obj.isReflector || obj.userData?.mirrorReflector) return;
      // Рама и тумба зеркала тоже остаются отдельными: в пачке их не спрятать
      // на кадр отражения, и сзади камера видит тёмный диск вместо комнаты.
      if (mirrorFurniture(obj)) {
        skipped += 1;
        return;
      }
      if (obj.userData?.selectHelper) return;
      if (/select|helper|ghost|reticle|batch|mirror-reflector/i.test(obj.name || "")) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      if (mats.length !== 1 || !mats[0]) {
        skipped += 1;
        return;
      }
      const mat = mats[0];
      if (mat.transparent && (mat.opacity ?? 1) < 0.35) {
        skipped += 1;
        return;
      }
      // Стекло с пропусканием света нельзя клеить в общую пачку: иначе экскурсия
      // рисует огромный прозрачный кусок и может встать.
      if ((mat.transmission || 0) > 0.01) {
        skipped += 1;
        return;
      }
      // Зеркала не клеить: иначе круглое M01 и двери W10 становятся одной пачкой
      // на весь дом, а исходные гранёные нормали M01 в правке расходятся с туром.
      if (mat.envMap && (mat.metalness ?? 0) > 0.9 && (mat.roughness ?? 1) < 0.08) {
        skipped += 1;
        return;
      }
      let geo = obj.geometry;
      if (!geo.getAttribute("position")) {
        skipped += 1;
        return;
      }
      if (!geo.index) {
        const n = geo.getAttribute("position").count;
        if (n < 3) {
          skipped += 1;
          return;
        }
        geo = geo.clone();
        const IndexArray = n > 65535 ? Uint32Array : Uint16Array;
        const idx = new IndexArray(n);
        for (let i = 0; i < n; i++) idx[i] = i;
        geo.setIndex(new THREE.BufferAttribute(idx, 1));
      }
      const key = `${materialBatchKey(mat)}#${attrSig(geo)}`;
      let g = groups.get(key);
      if (!g) {
        g = {
          mat,
          items: [],
          cast: false,
          receive: false,
          layer1: false,
          layer2: false,
        };
        groups.set(key, g);
      }
      g.items.push({ obj, geo });
      g.cast = g.cast || !!obj.castShadow;
      g.receive = g.receive || !!obj.receiveShadow;
      if (obj.layers?.mask & 2) g.layer1 = true;
      if (obj.layers?.mask & 4) g.layer2 = true;
    });

    queue = [];
    for (const g of groups.values()) {
      if (!g.items.length) continue;
      // Режем крупные группы: один merge на 80 стульев снова блокирует кадр.
      for (let i = 0; i < g.items.length; i += MERGE_CHUNK) {
        const slice = g.items.slice(i, i + MERGE_CHUNK);
        queue.push({
          mat: g.mat,
          items: slice,
          cast: g.cast,
          receive: g.receive,
          layer1: g.layer1,
          layer2: g.layer2,
        });
      }
    }
    // Чуть крупные куски раньше — быстрее падает число draw calls.
    queue.sort((a, b) => b.items.length - a.items.length);

    batchRoot = new THREE.Group();
    batchRoot.name = "tour-furniture-batch";
    batchRoot.matrixAutoUpdate = false;
    root.add(batchRoot);

    building = queue.length > 0;
    active = false;
    return { queued: queue.length, skipped };
  }

  /**
   * Слить несколько групп за кадр. Скрывает исходники только у успешно слитых.
   * @param {number} budgetMs
   * @returns {{ done: boolean, batches: number, left: number }}
   */
  function pump(budgetMs = 3) {
    if (!building) {
      return { done: true, batches: batchMeshes.length, left: 0 };
    }
    const t0 = performance.now();
    const budget = Math.max(1.5, budgetMs);

    while (queue.length && performance.now() - t0 < budget) {
      const g = queue.shift();
      if (!g?.items?.length) continue;

      const baked = [];
      const objs = [];
      for (const { obj, geo } of g.items) {
        if (!obj || !geo) continue;
        // Уже скрыт другим путём / снят со сцены — пропуск.
        if (!obj.visible && !obj.userData?._tourBatchHidden) continue;
        if (obj.userData?._tourBatchHidden) continue;
        const clone = geo.clone();
        clone.applyMatrix4(obj.matrixWorld);
        if (obj.matrixWorld.determinant() < 0) {
          try { clone.computeVertexNormals(); } catch { /* keep */ }
        }
        baked.push(clone);
        objs.push(obj);
      }
      if (baked.length < 1) continue;

      let merged = null;
      try {
        merged = mergeGeometries(baked, false);
      } catch (err) {
        console.warn("tour batch merge skip", err);
        for (const geo of baked) geo.dispose?.();
        continue;
      }
      for (const geo of baked) geo.dispose?.();
      if (!merged) continue;

      try { merged.computeBoundingSphere(); } catch { /* keep */ }
      try { merged.computeBoundingBox(); } catch { /* keep */ }

      const mesh = new THREE.Mesh(merged, g.mat);
      mesh.name = "tour-furn-batch-mesh";
      const verts = merged.getAttribute("position")?.count || 0;
      // Крупные пачки в shadow map роняют FPS на повороте мыши.
      mesh.castShadow = !!(g.cast && verts > 0 && verts <= CAST_MAX_VERTS);
      mesh.receiveShadow = g.receive;
      mesh.frustumCulled = true;
      mesh.matrixAutoUpdate = false;
      mesh.layers.enable(0);
      if (g.layer1) mesh.layers.enable(1);
      if (g.layer2) mesh.layers.enable(2);
      batchRoot.add(mesh);
      batchMeshes.push(mesh);

      for (const obj of objs) hideObj(obj);
    }

    if (!queue.length) {
      building = false;
      active = batchMeshes.length > 0;
      if (!active) {
        restoreHidden();
        disposeBatches();
      }
    }
    return { done: !building, batches: batchMeshes.length, left: queue.length };
  }

  /** Совместимость: полный sync-merge (только тесты). */
  function activate(root) {
    const info = begin(root);
    while (building) pump(1e9);
    return { batches: batchMeshes.length, meshes: hidden.length, skipped: info.skipped };
  }

  return {
    begin,
    pump,
    activate,
    deactivate,
    get active() { return active; },
    get building() { return building; },
    get batchCount() { return batchMeshes.length; },
  };
}
