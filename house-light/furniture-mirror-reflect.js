/**
 * Два зеркала варианта: шкафы коридора в одной плоскости и круглое M01.
 * Отражение рисует только ближнюю комнату, дальний край уходит в туман.
 * Полный дом в зеркале не рисуем: повторный кадр всей сцены роняет FPS.
 */
import * as THREE from "three";

const RT_HEIGHT = 1024;
const FAR = 8.2;
const FOG_NEAR = 6.4;
const MOVE_EPS2 = 0.0004;
const PICK_DIST = 14;
// Мелкие детали дальше ближней комнаты в зеркале почти не читаются,
// а сотни таких вызовов роняют кадр и картинка в стекле дёргается.
const REFLECT_SMALL_R = 0.35;
const REFLECT_SMALL_DIST = 3.2;

const VERT = `
uniform mat4 textureMatrix;
uniform vec3 mirrorCenter;
uniform vec3 mirrorNormal;
varying vec4 vReflectUv;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  // Стекло шкафа неровное: вершины уходят от плоскости почти на сантиметр.
  // Выборку берём с плоскости зеркала, иначе при ходе вдоль шкафа
  // отражение съезжает то влево, то вправо, хотя сам кадр отражения ровный.
  float off = dot(world.xyz - mirrorCenter, mirrorNormal);
  world.xyz -= mirrorNormal * off;
  vReflectUv = textureMatrix * world;
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
}
`;

const FRAG = `
uniform sampler2D tDiffuse;
varying vec4 vReflectUv;
void main() {
  vec4 reflected = texture2DProj(tDiffuse, vReflectUv);
  gl_FragColor = vec4(reflected.rgb * 0.98, 1.0);
  #include <colorspace_fragment>
}
`;

function holderOf(obj) {
  let cur = obj;
  while (cur) {
    if (cur.userData?.tourFurn) return cur;
    cur = cur.parent;
  }
  return null;
}

function isMirrorMesh(obj) {
  if (!obj.isMesh) return false;
  const name = `${obj.name || ""}`;
  if (/mirrored[_ ]door[_ ]\|?[_ ]?inset/i.test(name)) return true;
  if (/Round[_ ]silver[_ ]mirror/i.test(name)) return true;
  const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
  return mats.some((mat) => /polished silver mirror|mirror \| polished/i.test(mat?.name || ""));
}

function visibleUp(obj) {
  let cur = obj;
  while (cur) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return true;
}

function meshCenter(mesh, target) {
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  mesh.geometry.boundingBox.getCenter(target);
  return target.applyMatrix4(mesh.matrixWorld);
}

function faceNormal(mesh, holder, target) {
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const size = mesh.geometry.boundingBox.getSize(new THREE.Vector3());
  if (size.x <= size.y && size.x <= size.z) target.set(1, 0, 0);
  else if (size.y <= size.z) target.set(0, 1, 0);
  else target.set(0, 0, 1);
  target.transformDirection(mesh.matrixWorld).normalize();
  const center = meshCenter(mesh, new THREE.Vector3());
  const origin = new THREE.Vector3();
  holder.getWorldPosition(origin);
  const outward = center.sub(origin);
  if (target.dot(outward) < 0) target.negate();
  return target;
}

export function createMirrorReflect({ scene, renderer, camera, isLite = false, fogColor = null }) {
  const virtualCamera = new THREE.PerspectiveCamera(66, 1, 0.08, FAR);
  virtualCamera.layers.enable(0);
  virtualCamera.layers.enable(1);
  virtualCamera.layers.enable(2);
  virtualCamera.layers.enable(3);
  // Иначе renderer.render заново собирает projection и снимает косой срез у плоскости зеркала.
  virtualCamera.projectionMatrixAutoUpdate = false;

  function makeTarget() {
    return new THREE.WebGLRenderTarget(RT_HEIGHT, RT_HEIGHT, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
    });
  }

  // Два буфера: зеркало читает только готовый кадр, новый рисуется в соседний.
  // Иначе очистка и повторная отрисовка комнаты, а потом персонажа, видны как мигание.
  let readRt = makeTarget();
  let writeRt = makeTarget();

  function fitTarget() {
    const aspect = camera.aspect > 0.2 ? camera.aspect : 1;
    const width = Math.max(256, Math.round(RT_HEIGHT * aspect));
    if (readRt.width !== width || readRt.height !== RT_HEIGHT) readRt.setSize(width, RT_HEIGHT);
    if (writeRt.width !== width || writeRt.height !== RT_HEIGHT) writeRt.setSize(width, RT_HEIGHT);
  }

  const textureMatrixRead = new THREE.Matrix4();
  const textureMatrixWrite = new THREE.Matrix4();
  const shader = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: readRt.texture },
      textureMatrix: { value: textureMatrixRead },
      mirrorCenter: { value: new THREE.Vector3() },
      mirrorNormal: { value: new THREE.Vector3(0, 0, 1) },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.DoubleSide,
  });

  const fog = new THREE.Fog(0xc4bdb2, FOG_NEAR, FAR);
  const groups = [];
  let scanAge = 0;
  let lastKey = "";
  let lastCam = new THREE.Vector3(1e9, 1e9, 1e9);
  let lastQuat = new THREE.Quaternion();
  let activeId = "";
  let updated = 0;
  let warming = false;

  const _center = new THREE.Vector3();
  const _normal = new THREE.Vector3();
  const _cam = new THREE.Vector3();
  const _view = new THREE.Vector3();
  const _look = new THREE.Vector3();
  const _pos = new THREE.Vector3();
  const _plane = new THREE.Plane();
  const _clip = new THREE.Vector4();
  const _q = new THREE.Vector4();
  const _bias = new THREE.Matrix4();
  const _frustum = new THREE.Frustum();
  const _proj = new THREE.Matrix4();
  const _sphere = new THREE.Sphere();
  let girlObj = null;
  let fogMeshObj = null;
  let topoObj = null;
  let reflectMeshes = [];
  const _meshCenter = new THREE.Vector3();

  function girlNode() {
    if (!girlObj || !girlObj.parent) girlObj = scene.getObjectByName("tour-girl");
    return girlObj;
  }

  function fogNode() {
    if (!fogMeshObj || !fogMeshObj.parent) fogMeshObj = scene.getObjectByName("under-disk-fog");
    return fogMeshObj;
  }

  function topoNode() {
    if (!topoObj || !topoObj.parent) topoObj = scene.getObjectByName("topochnaya-v3-embed");
    return topoObj;
  }

  function groupInView(group) {
    camera.updateMatrixWorld();
    _proj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_proj);
    for (const mesh of group.meshes) {
      mesh.updateMatrixWorld();
      if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
      if (!mesh.geometry.boundingSphere) continue;
      _sphere.copy(mesh.geometry.boundingSphere).applyMatrix4(mesh.matrixWorld);
      if (_frustum.intersectsSphere(_sphere)) return true;
    }
    return false;
  }

  function restoreMesh(mesh) {
    if (mesh.userData._mirrorOrigMat) {
      mesh.material = mesh.userData._mirrorOrigMat;
      delete mesh.userData._mirrorOrigMat;
    }
  }

  function showReflection(mesh) {
    if (!mesh.userData._mirrorOrigMat) mesh.userData._mirrorOrigMat = mesh.material;
    mesh.material = shader;
    mesh.userData.mirrorReflector = true;
  }

  function collect() {
    const found = [];
    scene.traverse((obj) => {
      if (!isMirrorMesh(obj) || !visibleUp(obj)) return;
      const holder = holderOf(obj);
      if (!holder) return;
      const id = holder.userData.furnItemId || "";
      if (id && id !== "W09" && id !== "W10" && id !== "M01") return;
      obj.updateMatrixWorld(true);
      holder.updateMatrixWorld(true);
      const center = meshCenter(obj, new THREE.Vector3());
      const normal = faceNormal(obj, holder, new THREE.Vector3());
      found.push({ mesh: obj, holder, id, center, normal });
    });
    return found;
  }

  const openRay = new THREE.Raycaster();
  openRay.far = 0.4;
  const openMeshes = [];

  function faceOpenSide(center, normal) {
    scene.updateMatrixWorld(true);
    openMeshes.length = 0;
    scene.traverse((obj) => {
      if (obj.isMesh && obj.visible && !obj.isSprite) openMeshes.push(obj);
    });
    const dirs = [normal.clone(), normal.clone().negate()];
    let best = dirs[0];
    let bestDist = -1;
    for (const dir of dirs) {
      openRay.set(center.clone().addScaledVector(dir, 0.025), dir);
      let hits = [];
      try {
        hits = openRay.intersectObjects(openMeshes, false);
      } catch {
        hits = [];
      }
      const hit = hits.find((item) => {
        if (!item.object?.visible || item.object.isSprite || isMirrorMesh(item.object)) return false;
        let p = item.object;
        while (p) {
          if (!p.visible) return false;
          p = p.parent;
        }
        return item.distance > 0.001;
      });
      const dist = hit ? hit.distance : 0.4;
      if (dist > bestDist) {
        bestDist = dist;
        best = dir;
      }
    }
    normal.copy(best);
  }

  function rebuild() {
    for (const group of groups) {
      for (const mesh of group.meshes) restoreMesh(mesh);
    }
    const prevGroups = groups.map((group) => ({
      meshes: group.meshes.slice(),
      normal: group.normal.clone(),
    }));
    groups.length = 0;
    const found = collect();
    const used = new Set();
    for (const item of found) {
      if (used.has(item.mesh)) continue;
      const members = [item];
      used.add(item.mesh);
      if (item.id !== "M01") {
        for (const other of found) {
          if (used.has(other.mesh) || other.id === "M01") continue;
          if (other.normal.dot(item.normal) < 0.98) continue;
          const dist = Math.abs(other.center.clone().sub(item.center).dot(item.normal));
          if (dist > 0.035) continue;
          members.push(other);
          used.add(other.mesh);
        }
      }
      const center = new THREE.Vector3();
      const normal = new THREE.Vector3();
      for (const member of members) {
        center.add(member.center);
        normal.add(member.normal);
      }
      center.multiplyScalar(1 / members.length);
      normal.normalize();
      const prev = prevGroups.find((group) => group.meshes.length === members.length
        && members.every((member) => group.meshes.includes(member.mesh)));
      if (prev) normal.copy(prev.normal);
      else faceOpenSide(center, normal);
      groups.push({
        id: item.id === "M01" ? `m01-${item.holder.uuid}` : `hall-${groups.length}`,
        meshes: members.map((member) => member.mesh),
        center,
        normal,
      });
    }
    lastKey = "";
    reflectMeshes = [];
    scene.updateMatrixWorld(true);
    scene.traverse((obj) => {
      if (!obj.isMesh) return;
      let cur = obj;
      while (cur) {
        if (cur.userData?.tourGirl || cur.name === "tour-girl") return;
        cur = cur.parent;
      }
      if (!obj.geometry.boundingSphere) obj.geometry.computeBoundingSphere();
      const sph = obj.geometry.boundingSphere;
      if (!sph) return;
      const radius = sph.radius * Math.max(obj.matrixWorld.getMaxScaleOnAxis(), 1);
      if (radius >= REFLECT_SMALL_R) return;
      reflectMeshes.push({
        mesh: obj,
        center: sph.center.clone().applyMatrix4(obj.matrixWorld),
      });
    });
  }

  function hideSmallFarMeshes(group) {
    const hidden = [];
    for (const item of reflectMeshes) {
      const mesh = item.mesh;
      if (!mesh.visible) continue;
      if (item.center.distanceTo(group.center) <= REFLECT_SMALL_DIST) continue;
      mesh.visible = false;
      hidden.push(mesh);
    }
    return hidden;
  }

  function pickGroup() {
    camera.getWorldPosition(_cam);
    let best = null;
    let bestDist = PICK_DIST;
    for (const group of groups) {
      _view.copy(_cam).sub(group.center);
      const facing = _view.dot(group.normal);
      if (facing < 0.12) continue;
      const dist = _view.length();
      if (dist > PICK_DIST || dist < 0.2) continue;
      // Стекло должно быть в кадре: иначе отражение рисуется, даже когда смотрим в стену.
      if (!groupInView(group)) continue;
      if (dist < bestDist) {
        best = group;
        bestDist = dist;
      }
    }
    return best;
  }

  function placeVirtualCamera(group, viewCam = camera) {
    viewCam.getWorldPosition(_cam);
    _view.copy(group.center).sub(_cam);
    _view.reflect(group.normal).negate().add(group.center);
    virtualCamera.position.copy(_view);

    viewCam.getWorldDirection(_look);
    _look.add(_cam);
    _pos.copy(group.center).sub(_look).reflect(group.normal).negate().add(group.center);
    virtualCamera.up.copy(viewCam.up).reflect(group.normal);
    virtualCamera.lookAt(_pos);
    virtualCamera.fov = viewCam.fov;
    virtualCamera.aspect = viewCam.aspect;
    virtualCamera.near = 0.08;
    // Дальняя плоскость считается от зеркала в комнату. Сама камера отражения
    // стоит за стеклом, и у круглого M01 кровать иначе оказывается за far 5.4.
    const back = virtualCamera.position.distanceTo(group.center);
    virtualCamera.far = back + FAR;
    fog.near = back + FOG_NEAR;
    fog.far = back + FAR;
    virtualCamera.updateMatrixWorld(true);
    virtualCamera.matrixWorldInverse.copy(virtualCamera.matrixWorld).invert();
    virtualCamera.updateProjectionMatrix();

    _plane.setFromNormalAndCoplanarPoint(group.normal, group.center);
    _plane.applyMatrix4(virtualCamera.matrixWorldInverse);
    _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
    const proj = virtualCamera.projectionMatrix;
    _q.x = (Math.sign(_clip.x) + proj.elements[8]) / proj.elements[0];
    _q.y = (Math.sign(_clip.y) + proj.elements[9]) / proj.elements[5];
    _q.z = -1;
    _q.w = (1 + proj.elements[10]) / proj.elements[14];
    _clip.multiplyScalar(2 / _clip.dot(_q));
    proj.elements[2] = _clip.x;
    proj.elements[6] = _clip.y;
    proj.elements[10] = _clip.z + 1 - 0.003;
    proj.elements[14] = _clip.w;

    // Выборка той же проекцией, которой нарисован буфер. Иначе круглое M01
    // берёт нижний край кадра: с расстояния видны только ноги и тёмная кровать.
    textureMatrixWrite.set(
      0.5, 0, 0, 0.5,
      0, 0.5, 0, 0.5,
      0, 0, 0.5, 0.5,
      0, 0, 0, 1,
    );
    textureMatrixWrite.multiply(virtualCamera.projectionMatrix);
    textureMatrixWrite.multiply(virtualCamera.matrixWorldInverse);
    // Круглое M01 висит ниже глаз и без сдвига берёт ноги и пол.
    // Сдвигаем выборку вверх, камеру отражения не крутим: иначе косой срез
    // оставляет в круге пустую стену.
    if (String(group.id).startsWith("m01")) {
      _bias.makeTranslation(0, 0.096, 0);
      textureMatrixWrite.premultiply(_bias);
    }
    shader.uniforms.mirrorCenter.value.copy(group.center);
    shader.uniforms.mirrorNormal.value.copy(group.normal);
  }

  function showReadyBuffer() {
    const ready = writeRt;
    writeRt = readRt;
    readRt = ready;
    textureMatrixRead.copy(textureMatrixWrite);
    shader.uniforms.tDiffuse.value = readRt.texture;
  }

  function renderReflection(group) {
    const hidden = [];
    const seen = new Set();
    for (const other of groups) {
      for (const mesh of other.meshes) {
        // Прячем всю тумбу/шкаф: сзади зеркала иначе в кадр отражения
        // попадает тёмная спинка, и круглое M01 само себя закрашивает.
        const holder = holderOf(mesh) || mesh;
        if (seen.has(holder)) continue;
        seen.add(holder);
        if (holder.visible) {
          holder.visible = false;
          hidden.push(holder);
        }
      }
    }
    const fogWas = scene.fog;
    const fogMesh = fogNode();
    const fogMeshVis = fogMesh ? fogMesh.visible : false;
    if (fogMesh) fogMesh.visible = false;
    // Топочная в стекле коридора и спальни не видна, а сотни её мешей
    // съедают кадр отражения: картинка в зеркале тогда дёргается.
    const topo = topoNode();
    const topoWas = topo ? topo.visible : false;
    if (topo) topo.visible = false;
    if (fogColor) fog.color.copy(fogColor());
    scene.fog = fog;
    const girl = girlNode();
    const girlWasDrawn = [];
    const girlSeen = new Set();
    const girlHairWas = [];
    if (girl) {
      girl.traverse((obj) => {
        if (/^mixamorig:?Head$/i.test(obj.name || "") || /^mixamorig:?Neck$/i.test(obj.name || "")) {
          obj.scale.set(1, 1, 1);
        }
        if (!obj.isMesh) return;
        if (/hair|eyelash/i.test(obj.name || "")) {
          girlHairWas.push([obj, obj.visible]);
          obj.visible = true;
        }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (!mat || girlSeen.has(mat)) continue;
          girlSeen.add(mat);
          girlWasDrawn.push([mat, mat.colorWrite, mat.depthWrite]);
          mat.colorWrite = true;
          mat.depthWrite = true;
        }
      });
    }

    const smallHidden = hideSmallFarMeshes(group);
    fitTarget();
    const prevTarget = renderer.getRenderTarget();
    const prevXr = renderer.xr.enabled;
    const prevShadow = renderer.shadowMap.needsUpdate;
    renderer.xr.enabled = false;
    renderer.shadowMap.needsUpdate = false;
    // Тень рисуется уже после смены номера кадра и помечает скелет обновлённым.
    // Следующий кадр отражения тогда пропускает кости, и Софи в стекле
    // на один кадр остаётся в прошлой позе: лицо прыгает вбок и возвращается.
    scene.updateMatrixWorld(true);
    scene.traverse((obj) => {
      if (!obj.isSkinnedMesh || !obj.skeleton) return;
      obj.skeleton.update();
      if (obj.skeleton.boneTexture) obj.skeleton.boneTexture.needsUpdate = true;
    });
    renderer.setRenderTarget(writeRt);
    renderer.clear();
    renderer.render(scene, virtualCamera);
    renderer.setRenderTarget(prevTarget);
    showReadyBuffer();
    renderer.xr.enabled = prevXr;
    renderer.shadowMap.needsUpdate = prevShadow;
    scene.fog = fogWas;
    if (fogMesh) fogMesh.visible = fogMeshVis;
    if (topo) topo.visible = topoWas;
    for (const mesh of hidden) mesh.visible = true;
    for (const mesh of smallHidden) mesh.visible = true;
    for (const [obj, vis] of girlHairWas) obj.visible = vis;
    for (const [mat, colorWrite, depthWrite] of girlWasDrawn) {
      mat.colorWrite = colorWrite;
      mat.depthWrite = depthWrite;
    }
    updated += 1;
  }

  async function prewarm(yieldFrame) {
    if (isLite || !renderer || !scene || !camera) return;
    warming = true;
    try {
    rebuild();
    scanAge = 0;
    fitTarget();
    const touched = [];
    for (const group of groups) {
      for (const mesh of group.meshes) {
        showReflection(mesh);
        touched.push(mesh);
      }
    }
    try {
      if (typeof renderer.compileAsync === "function") await renderer.compileAsync(scene, camera);
      else renderer.compile(scene, camera);
    } catch (err) {
      console.warn("mirror shader", err);
    }
    const warmCam = new THREE.PerspectiveCamera(camera.fov, camera.aspect, 0.08, 40);
    const girl = girlNode();
    const girlWasVisible = girl ? girl.visible : false;
    if (girl) girl.visible = true;
    try {
      if (typeof renderer.compileAsync === "function") await renderer.compileAsync(scene, virtualCamera);
    } catch (err) {
      console.warn("mirror girl shader", err);
    }
    for (const group of groups) {
      warmCam.position.copy(group.center).addScaledVector(group.normal, 2.4);
      warmCam.up.set(0, 1, 0);
      warmCam.lookAt(group.center);
      warmCam.updateMatrixWorld(true);
      placeVirtualCamera(group, warmCam);
      renderReflection(group);
      if (yieldFrame) await yieldFrame();
    }
    if (girl) girl.visible = girlWasVisible;
    // Живой кадр тура смотрит уже своей камерой: один такой кадр здесь,
    // иначе первый подход снова собирает отражение и клинит ход.
    const live = pickGroup();
    if (live) {
      placeVirtualCamera(live);
      renderReflection(live);
      if (yieldFrame) await yieldFrame();
    }
    for (const mesh of touched) restoreMesh(mesh);
    lastKey = "";
    activeId = "";
    lastCam.set(1e9, 1e9, 1e9);
    } finally {
      warming = false;
    }
  }

  function update() {
    if (warming || isLite || !renderer || !scene || !camera) return;
    scanAge += 1;
    // Полный обход сцены и лучи сторон зеркала — только если зеркал ещё нет
    // или раз в несколько секунд. На подходе к зеркалу это давало паузу.
    // Полный обход сцены на ходу даёт рывок. Пока зеркала уже найдены,
    // повторно ищем их редко: в экскурсии шкафы и круглое зеркало не ездят.
    if (!groups.length || scanAge > 900) {
      scanAge = 0;
      rebuild();
    }
    const group = pickGroup();
    if (!group) {
      if (activeId) {
        for (const item of groups) {
          for (const mesh of item.meshes) restoreMesh(mesh);
        }
        activeId = "";
      }
      return;
    }
    if (activeId && activeId !== group.id) {
      for (const item of groups) {
        if (item.id === group.id) continue;
        for (const mesh of item.meshes) restoreMesh(mesh);
      }
    }
    camera.getWorldPosition(_cam);
    const girl = girlNode();
    const girlLive = !!(girl && girl.visible);
    const moved = _cam.distanceToSquared(lastCam) > MOVE_EPS2
      || 1 - Math.abs(camera.quaternion.dot(lastQuat)) > 1e-5
      || lastKey !== group.id
      || girlLive;
    if (moved) {
      placeVirtualCamera(group);
      renderReflection(group);
      lastCam.copy(_cam);
      lastQuat.copy(camera.quaternion);
      lastKey = group.id;
    }
    for (const mesh of group.meshes) showReflection(mesh);
    activeId = group.id;
  }

  function stats() {
    return {
      groups: groups.map((group) => ({
        id: group.id,
        meshes: group.meshes.length,
        center: group.center.toArray().map((v) => +v.toFixed(3)),
        normal: group.normal.toArray().map((v) => +v.toFixed(3)),
      })),
      activeId,
      updated,
      size: [readRt.width, readRt.height],
      buffers: 2,
    };
  }

  return { update, stats, rebuild, prewarm };
}
