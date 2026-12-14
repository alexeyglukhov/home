/**
 * Морская черепаха под диском земли.
 * Модель: Hawksbill Sea Turtle (DigitalLife3D Model 50A), CC BY-NC 4.0 —
 * клип «Swim Cycle». Столб — дочерний к панцирю: растёт из макушки вверх в диск.
 */
import * as THREE from "three";

const noRaycast = () => {};
const SWIM_SPEED = 0.28;
const YAW_SPEED = 0.012;
/** Зазор панцирь→диск (доля радиуса диска). */
const PILLAR_GAP_R = 0.06;
/** Толщина диска (трава 0.02 − низ льда −0.85), чтобы столб прошёл насквозь. */
const DISK_THICK = 0.87;

function iceLookInPlace(mat) {
  mat.transparent = false;
  mat.opacity = 1;
  mat.depthWrite = true;
  mat.depthTest = true;
  mat.alphaTest = 0;
  mat.side = THREE.FrontSide;
  mat.fog = false;
  mat.emissive = new THREE.Color(0xe8eef5);
  mat.emissiveIntensity = 0.035;
  if ("roughness" in mat) mat.roughness = Math.min(mat.roughness ?? 0.55, 0.48);
  if ("metalness" in mat) mat.metalness = Math.min(mat.metalness ?? 0, 0.04);
  if ("envMapIntensity" in mat) mat.envMapIntensity = 0.9;
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <color_fragment>",
      `#include <color_fragment>
{
  float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  vec3 iced = mix(vec3(0.88, 0.92, 0.96), diffuseColor.rgb, 0.82);
  float keepDark = 1.0 - smoothstep(0.04, 0.28, lum);
  diffuseColor.rgb = mix(iced, diffuseColor.rgb, keepDark);
  diffuseColor.a = 1.0;
}`,
    );
  };
  mat.needsUpdate = true;
  return mat;
}

export function mountSpaceTurtle({ scene, loader, url, diskPoint, diskRadius }) {
  const underRoot = new THREE.Group();
  underRoot.name = "space-turtle-underworld";
  underRoot.visible = false;
  scene.add(underRoot);

  const root = new THREE.Group();
  root.name = "space-turtle";
  underRoot.add(root);

  const glow = new THREE.PointLight(0xf7fbff, 0, 0, 1.5);
  glow.name = "space-turtle-glow";
  glow.castShadow = false;
  underRoot.add(glow);

  const hemi = new THREE.HemisphereLight(0xf3f8ff, 0x243044, 0);
  underRoot.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xffffff, 0);
  keyLight.castShadow = false;
  underRoot.add(keyLight);
  underRoot.add(keyLight.target);
  const fillSide = new THREE.DirectionalLight(0xd5e8ff, 0);
  fillSide.castShadow = false;
  underRoot.add(fillSide);
  underRoot.add(fillSide.target);
  const faceLight = new THREE.DirectionalLight(0xffffff, 0);
  faceLight.castShadow = false;
  underRoot.add(faceLight);
  underRoot.add(faceLight.target);

  /** @type {THREE.Object3D | null} */
  let modelRoot = null;
  /** @type {THREE.SkinnedMesh[]} */
  let skinnedMeshes = [];
  /** @type {THREE.AnimationMixer | null} */
  let mixer = null;
  /** @type {THREE.Mesh | null} */
  let pillar = null;
  let ready = false;
  let age = 0;
  let nativeSpan = 1;
  let nativeHeight = 0.2;
  /** Макушка панциря в локали root при scale=1. */
  let nativeShellTop = 0.2;
  let wantVisible = false;
  const _v = new THREE.Vector3();
  const _mid = new THREE.Vector3();
  const _size = new THREE.Vector3();
  const _head = new THREE.Vector3();
  const _box = new THREE.Box3();

  // ~3.5 МБ — не конкурировать с первым кадром дома через медленный туннель.
  const startTurtleLoad = () => loader.load(
    url,
    (gltf) => {
      const model = gltf.scene;
      modelRoot = model;
      /** @type {THREE.Material | null} */
      let shellMat = null;
      model.traverse((obj) => {
        if (obj.isSkinnedMesh) skinnedMeshes.push(obj);
        if (!obj.isMesh) return;
        const src = Array.isArray(obj.material) ? obj.material : [obj.material];
        const next = src.map((m) => iceLookInPlace(m.clone()));
        obj.material = next.length === 1 ? next[0] : next;
        if (!shellMat && /mesh_0/i.test(obj.name)) {
          shellMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        }
        obj.castShadow = false;
        obj.receiveShadow = true;
        obj.frustumCulled = false;
        obj.raycast = noRaycast;
      });
      if (!shellMat && skinnedMeshes[0]) {
        const m = skinnedMeshes[0].material;
        shellMat = Array.isArray(m) ? m[0] : m;
      }

      root.add(model);
      model.position.set(0, 0, 0);
      model.scale.setScalar(1);
      root.scale.setScalar(1);
      root.position.set(0, 0, 0);
      root.rotation.set(0, 0, 0);

      // Столб — ребёнок root: растёт из макушки панциря вместе с черепахой.
      const pillarMat = new THREE.MeshStandardMaterial({
        color: shellMat?.color ? shellMat.color.clone() : new THREE.Color(0xb9c2cc),
        map: shellMat?.map || null,
        roughness: shellMat?.roughness ?? 0.45,
        metalness: shellMat?.metalness ?? 0.04,
        emissive: new THREE.Color(0xdde6f0),
        emissiveIntensity: 0.12,
        envMapIntensity: 0.9,
        fog: false,
        side: THREE.DoubleSide,
      });
      iceLookInPlace(pillarMat);
      pillarMat.skinning = false;
      pillarMat.side = THREE.DoubleSide;
      pillarMat.emissiveIntensity = Math.max(pillarMat.emissiveIntensity, 0.1);
      // Чуть шире на концах — врастание в панцирь и в диск.
      const pillarGeom = new THREE.CylinderGeometry(1.12, 1.12, 1, 28, 1);
      pillarGeom.translate(0, 0.5, 0);
      pillar = new THREE.Mesh(pillarGeom, pillarMat);
      pillar.name = "space-turtle-shell-pillar";
      pillar.castShadow = false;
      pillar.receiveShadow = true;
      pillar.frustumCulled = false;
      pillar.raycast = noRaycast;
      root.add(pillar);

      mixer = new THREE.AnimationMixer(model);
      const clips = gltf.animations || [];
      const swim =
        clips.find((c) => /swim/i.test(c.name)) ||
        clips.find((c) => /glide/i.test(c.name)) ||
        clips[0];
      if (swim) {
        const action = mixer.clipAction(swim);
        action.reset().setLoop(THREE.LoopRepeat, Infinity).play();
        action.timeScale = SWIM_SPEED;
        mixer.update(0);
      } else {
        console.warn("у черепахи нет клипа swim");
      }

      root.updateMatrixWorld(true);
      for (const mesh of skinnedMeshes) {
        if (mesh.skeleton) mesh.skeleton.update();
        mesh.updateMatrixWorld(true);
      }

      _box.setFromObject(model);
      _box.getCenter(_mid);
      model.position.set(-_mid.x, 0, -_mid.z);
      model.updateMatrixWorld(true);

      _box.setFromObject(model);
      nativeSpan = Math.max(_box.max.x - _box.min.x, _box.max.z - _box.min.z, 0.05);
      nativeHeight = Math.max(0.05, _box.max.y - _box.min.y);
      nativeShellTop = _box.max.y;

      ready = true;
      underRoot.visible = wantVisible;
    },
    undefined,
    (err) => console.warn("черепаха не загрузилась", err),
  );
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(startTurtleLoad, { timeout: 5000 });
  } else {
    setTimeout(startTurtleLoad, 1500);
  }

  function setVisible(v) {
    wantVisible = !!v;
    underRoot.visible = wantVisible && ready;
    if (!underRoot.visible) {
      keyLight.intensity = 0;
      fillSide.intensity = 0;
      faceLight.intensity = 0;
      glow.intensity = 0;
      hemi.intensity = 0;
    }
  }

  function tick(dt) {
    if (!wantVisible || !ready || !modelRoot || !pillar) return;
    underRoot.visible = true;
    const step = Math.min(0.05, Math.max(0, dt || 0));
    age += step;
    if (mixer) mixer.update(step);

    const disk = diskPoint();
    const R = Math.max(20, diskRadius());
    const s = R / nativeSpan;
    const h = nativeHeight * s;
    const gap = Math.max(R * PILLAR_GAP_R, 3);
    // Глубоко в панцирь и сквозь диск наружу (на сторону травы).
    const embedShell = Math.max(h * 0.32, gap * 0.55);
    const embedDisk = Math.max(DISK_THICK + 0.25, gap * 0.5);

    root.scale.setScalar(s);
    root.rotation.y = age * YAW_SPEED;
    // Макушка панциря на disk.y - gap.
    root.position.set(disk.x, disk.y - gap - nativeShellTop * s, disk.z);

    // Столб: изнутри панциря → зазор → сквозь диск.
    const worldLen = gap + embedShell + embedDisk;
    const localLen = worldLen / s;
    const localR = Math.max(0.008, (R * 0.009) / s);
    pillar.position.set(0, nativeShellTop - embedShell / s, 0);
    pillar.scale.set(localR, localLen, localR);
    pillar.rotation.set(0, 0, 0);
    pillar.visible = true;

    root.updateMatrixWorld(true);

    _mid.set(disk.x, disk.y - gap - h * 0.55, disk.z);
    _size.set(R * 2, h, R * 2);

    const headBone =
      modelRoot.getObjectByName("Head.001_Hawksbill.armature") ||
      modelRoot.getObjectByName("Head.003_Hawksbill.armature") ||
      modelRoot.getObjectByName("head") ||
      modelRoot.getObjectByName("Head");
    if (headBone) headBone.getWorldPosition(_head);
    else _head.set(_mid.x, _mid.y + h * 0.1, _mid.z + R * 0.2);

    glow.position.copy(_mid);
    glow.intensity = 1.45 + 0.25 * Math.sin(age * 0.7);
    glow.distance = Math.max(_size.x, _size.z) * 1.35;

    const lightOrbit = age * 0.28;
    const arm = Math.max(_size.x, _size.z) * 0.85;
    keyLight.position.set(
      _mid.x + Math.cos(lightOrbit) * arm,
      _mid.y + h * 0.3,
      _mid.z + Math.sin(lightOrbit) * arm,
    );
    keyLight.target.position.copy(_mid);
    keyLight.target.updateMatrixWorld();
    keyLight.intensity = 2.3;
    fillSide.position.set(
      _mid.x - Math.cos(lightOrbit) * arm * 0.7,
      _mid.y + h * 0.08,
      _mid.z - Math.sin(lightOrbit) * arm * 0.7,
    );
    fillSide.target.position.copy(_mid);
    fillSide.target.updateMatrixWorld();
    fillSide.intensity = 1.05;

    faceLight.position.set(_head.x, _head.y - h * 0.12, _head.z + arm * 0.28);
    faceLight.target.position.copy(_head);
    faceLight.target.updateMatrixWorld();
    faceLight.intensity = 1.9;
    hemi.intensity = 0.95;
  }

  return { tick, setVisible, root: underRoot };
}
