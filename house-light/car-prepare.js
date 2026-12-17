/**
 * Подготовка машин (Coolray / CX-5) после GLTFLoader: материалы, скрытие мусора.
 * Общая для addParkedModel и расстановки из каталога (Y01/Y02).
 *
 * Цвета кузова ЗАФИКСИРОВАНЫ (не из GLB/SpecGloss — там синий Coolray и бурая карта Mazda):
 *   Coolray → 0x5c616a (тёмно-серый; 0x3a3e44 с clearcoat читался чёрным), Mazda → 0x6e675e.
 *   Не «восстанавливать» цвет из файла.
 */
import * as THREE from "three";

export function isCarCatalogId(id) {
  return id === "Y01" || id === "Y02";
}

export function carKindFromIdOrUrl(idOrUrl = "") {
  const s = String(idOrUrl);
  if (s.includes("Y02") || s.includes("mazda")) return "mazda";
  if (s.includes("Y01") || s.includes("coolray") || s.includes("geely")) return "coolray";
  return null;
}

function upgradeBodyPaint(src, name) {
  const m = new THREE.MeshPhysicalMaterial({
    name: name || src.name || "CarBody",
    color: src.color ? src.color.clone() : new THREE.Color(0xffffff),
    map: src.map || null,
    metalness: typeof src.metalness === "number" ? src.metalness : 0.35,
    roughness: typeof src.roughness === "number" ? Math.min(0.55, Math.max(0.18, src.roughness)) : 0.32,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
    side: THREE.DoubleSide,
    transparent: false,
    opacity: 1,
    depthWrite: true,
    envMapIntensity: src.envMapIntensity ?? 1,
  });
  if (src.normalMap) m.normalMap = src.normalMap;
  if (src.roughnessMap) m.roughnessMap = src.roughnessMap;
  if (src.metalnessMap) m.metalnessMap = src.metalnessMap;
  if (src.aoMap) m.aoMap = src.aoMap;
  return m;
}

/** Люк и рама: Component_100/101/102; пластина под значком — 118. */
function isMazdaSunroofPart(name) {
  return /Component_10[012](?!\d)/.test(name) || /Component_118(?!\d)/.test(name);
}

/**
 * После скрытия стекла люка — затянуть дыру сеткой по соседнему листу крыши.
 * Нужно и для addParkedModel, и для каталога Y02.
 */
function patchMazdaSunroofHole(model, bodyMat) {
  if (model.getObjectByName("MazdaSunroofPatch")) return;
  model.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
  const toLocal = new THREE.Matrix4();
  const roof = [];
  model.traverse((obj) => {
    if (!obj.isMesh || !obj.visible || !obj.geometry?.attributes?.position) return;
    const pos = obj.geometry.attributes.position;
    toLocal.multiplyMatrices(inv, obj.matrixWorld);
    const e = toLocal.elements;
    const step = Math.max(1, Math.floor(pos.count / 2500));
    for (let i = 0; i < pos.count; i += step) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const x = e[0] * vx + e[4] * vy + e[8] * vz + e[12];
      const y = e[1] * vx + e[5] * vy + e[9] * vz + e[13];
      const z = e[2] * vx + e[6] * vy + e[10] * vz + e[14];
      if (y < 1.58 || y > 1.76) continue;
      if (Math.abs(x) > 0.62 || z < -0.72 || z > 0.12) continue;
      if (Math.abs(x) < 0.34 && z > -0.40 && z < -0.07) continue;
      roof.push(x, y, z);
    }
  });
  const skinY = (x, z) => {
    const near = [];
    for (let i = 0; i < roof.length; i += 3) {
      const dx = roof[i] - x;
      const dz = roof[i + 2] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 0.006) continue;
      near.push(d2, roof[i + 1]);
    }
    if (!near.length) {
      for (let i = 0; i < roof.length; i += 3) {
        const dx = roof[i] - x;
        const dz = roof[i + 2] - z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 0.02) continue;
        near.push(d2, roof[i + 1]);
      }
    }
    if (!near.length) return 1.67;
    let ymax = near[1];
    for (let i = 3; i < near.length; i += 2) if (near[i] > ymax) ymax = near[i];
    let wsum = 0;
    let ysum = 0;
    for (let i = 0; i < near.length; i += 2) {
      if (near[i + 1] < ymax - 0.005) continue;
      const w = 1 / (near[i] + 0.0002);
      wsum += w;
      ysum += w * near[i + 1];
    }
    return ysum / wsum;
  };
  const x0 = -0.43;
  const x1 = 0.43;
  const z0 = -0.47;
  const z1 = -0.02;
  const seg = 8;
  const row = seg + 1;
  const edgeY = [];
  for (let iz = 0; iz <= seg; iz++) {
    const z = z0 + ((z1 - z0) * iz) / seg;
    edgeY.push(skinY(x0, z), skinY(x1, z));
  }
  const endY = [];
  for (let ix = 0; ix <= seg; ix++) {
    const x = x0 + ((x1 - x0) * ix) / seg;
    endY.push(skinY(x, z0), skinY(x, z1));
  }
  const y00 = edgeY[0];
  const y10 = edgeY[1];
  const y01 = edgeY[seg * 2];
  const y11 = edgeY[seg * 2 + 1];
  const positions = [];
  const indices = [];
  for (let iz = 0; iz <= seg; iz++) {
    const v = iz / seg;
    const z = z0 + ((z1 - z0) * iz) / seg;
    const yL = edgeY[iz * 2];
    const yR = edgeY[iz * 2 + 1];
    for (let ix = 0; ix <= seg; ix++) {
      const u = ix / seg;
      const x = x0 + ((x1 - x0) * ix) / seg;
      const yB = endY[ix * 2];
      const yF = endY[ix * 2 + 1];
      const y = yL * (1 - u) + yR * u + yB * (1 - v) + yF * v
        - (y00 * (1 - u) * (1 - v) + y10 * u * (1 - v) + y01 * (1 - u) * v + y11 * u * v);
      positions.push(x, y + 0.002, z);
    }
  }
  for (let iz = 0; iz < seg; iz++) {
    for (let ix = 0; ix < seg; ix++) {
      const a = iz * row + ix;
      indices.push(a, a + row, a + 1, a + 1, a + row, a + row + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const skin = new THREE.Mesh(geo, bodyMat || new THREE.MeshLambertMaterial({ color: 0x6e675e }));
  skin.name = "MazdaSunroofPatch";
  skin.castShadow = true;
  skin.receiveShadow = true;
  model.add(skin);
}

/** Применить фиксы материалов; мутировать model на месте. */
export function prepareCarModel(model, idOrUrl) {
  const kind = carKindFromIdOrUrl(idOrUrl);
  if (!kind || !model) return model;

  let mazdaBody = null;
  let coolrayBody = null;

  model.traverse((obj) => {
    if (!obj.isMesh) return;
    if (kind === "mazda") {
      let node = obj;
      while (node) {
        const name = node.name || "";
        if (isMazdaSunroofPart(name)) {
          obj.visible = false;
          return;
        }
        if (/Component_119(?!\d)/.test(name)) {
          const src = obj.material;
          const m = (Array.isArray(src) ? src[0] : src).clone();
          m.map = null;
          m.color.set(0x3a1816);
          m.metalness = 0.08;
          m.roughness = 0.62;
          if (m.emissive) m.emissive.set(0x000000);
          obj.material = m;
        }
        node = node.parent;
      }
    }
    obj.castShadow = true;
    obj.receiveShadow = true;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let mi = 0; mi < mats.length; mi++) {
      const mat = mats[mi];
      if (!mat) continue;
      mat.side = THREE.DoubleSide;
      const paint = mat.name || "";
      const chrome = paint.includes("chrome") || paint.includes("Material_04");
      if (chrome) {
        mat.color.set(0xe6e8ec);
        mat.map = null;
        mat.metalness = 0.72;
        mat.roughness = 0.16;
        if (mat.specular) mat.specular.set(0xffffff);
      }
      if (kind === "mazda" && (paint.includes("Material_01") || paint.includes("Material_03"))) {
        // Карта в GLB даёт бурый оттенок — рабочий цвет без него: 0x6e675e, без map.
        if (!mazdaBody) {
          mazdaBody = new THREE.MeshPhysicalMaterial({
            name: "Mazda_Material_03",
            color: 0x6e675e,
            metalness: 0.62,
            roughness: 0.22,
            clearcoat: 1,
            clearcoatRoughness: 0.06,
            side: THREE.DoubleSide,
            transparent: false,
            opacity: 1,
            depthWrite: true,
          });
        }
        obj.material = mazdaBody;
      }
      if (kind === "mazda" && paint.includes("Material_11")) {
        mat.color.set(0x24262a);
        mat.map = null;
        mat.metalness = 0.45;
        mat.roughness = 0.38;
      }
      if (kind === "mazda" && (paint.includes("Material_10") || paint.includes("Material_12"))) {
        mat.map = null;
        mat.color.set(0x4a1e1c);
        mat.metalness = 0;
        mat.roughness = 0.8;
        if (mat.emissive) mat.emissive.set(0x000000);
      }
      if (kind === "mazda" && paint.includes("Material_07")) {
        mat.color.set(0x6a2824);
        mat.metalness = 0;
        mat.roughness = 0.78;
      }
      if (kind === "coolray" && paint.includes("carpaint")) {
        // carpaint + carpaint_second (крыша) — один тёмно-серый; в GLB кузов синий, крыша другой серый.
        if (!coolrayBody) {
          coolrayBody = new THREE.MeshPhysicalMaterial({
            name: "CoolrayBody",
            color: 0x3a3e44,
            metalness: 0.62,
            roughness: 0.22,
            clearcoat: 1,
            clearcoatRoughness: 0.06,
            side: THREE.DoubleSide,
            transparent: false,
            opacity: 1,
            depthWrite: true,
          });
        }
        obj.material = coolrayBody;
      }
    }
  });

  if (kind === "mazda" && mazdaBody) {
    model.traverse((obj) => {
      if (!obj.isMesh) return;
      let node = obj;
      while (node) {
        if ((node.name || "").includes("Component_06")) {
          obj.material = mazdaBody;
          return;
        }
        node = node.parent;
      }
    });
    model.updateWorldMatrix(true, true);
    model.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry || !obj.geometry.attributes.normal) return;
      const paint = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      const paintName = (paint && paint.name) || "";
      if (!paintName.includes("Material_01") && !paintName.includes("Material_03") && paintName !== "Mazda_Material_03") {
        return;
      }
      const e = obj.matrixWorld.elements;
      const det =
        e[0] * (e[5] * e[10] - e[6] * e[9])
        - e[1] * (e[4] * e[10] - e[6] * e[8])
        + e[2] * (e[4] * e[9] - e[5] * e[8]);
      if (det >= 0) return;
      const geom = obj.geometry.clone();
      const nor = geom.attributes.normal;
      for (let i = 0; i < nor.count; i++) nor.setXYZ(i, -nor.getX(i), -nor.getY(i), -nor.getZ(i));
      nor.needsUpdate = true;
      obj.geometry = geom;
      const m = paint.clone();
      m.side = THREE.DoubleSide;
      m.transparent = false;
      m.opacity = 1;
      m.depthWrite = true;
      obj.material = m;
    });
    // Дыру люка затягиваем (каталог Y02 и addParkedModel).
    patchMazdaSunroofHole(model, mazdaBody);
  }
  return model;
}

const _tireBox = new THREE.Box3();
const _tirePt = new THREE.Vector3();

/**
 * Нижняя точка протектора в мировых Y.
 * AABB повёрнутого колеса у Mazda ниже шины на ~15 см — посадка по коробу поднимает машину.
 * Смотрим только меши, чей короб у самого низа (шины), не весь кузов.
 */
export function carTireMinY(root) {
  if (!root) return NaN;
  root.updateMatrixWorld(true);
  const near = [];
  let aabbMin = Infinity;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.visible || !obj.geometry) return;
    if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
    const lb = obj.geometry.boundingBox;
    if (!lb || lb.isEmpty()) return;
    _tireBox.copy(lb).applyMatrix4(obj.matrixWorld);
    if (_tireBox.min.y < aabbMin) aabbMin = _tireBox.min.y;
    near.push(obj);
  });
  if (!near.length || !Number.isFinite(aabbMin)) return NaN;
  const limit = aabbMin + 0.03;
  let minY = Infinity;
  for (const obj of near) {
    if (!obj.geometry.boundingBox) continue;
    _tireBox.copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld);
    if (_tireBox.min.y > limit) continue;
    const pos = obj.geometry.attributes.position;
    if (!pos) continue;
    for (let i = 0; i < pos.count; i++) {
      _tirePt.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
      if (_tirePt.y < minY) minY = _tirePt.y;
    }
  }
  return minY;
}
