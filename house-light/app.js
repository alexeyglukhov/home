import * as THREE from "three";
import { OrbitControls } from "./vendor/OrbitControls.js";
import { GLTFLoader } from "./vendor/GLTFLoader.js";
import { KTX2Loader } from "./vendor/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "./vendor/meshopt_decoder.module.js";
import { mergeVertices } from "./vendor/utils/BufferGeometryUtils.js";
import { ensureMirrorEnvMap } from "./furniture-mirror-prep.js?v=4";
import { createMirrorReflect } from "./furniture-mirror-reflect.js?v=44";
import { createTourGirl } from "./tour-girl.js?v=135";
import geo from "./geometry.js?v=21";
import { FURNITURE_LINES } from "./furniture-sketch.js?v=4";
import { FURNITURE_D } from "./furniture-d.js?v=7";
import { WALL_LINES } from "./wall-sketch.js?v=2";
import { buildFacadeOverlays, paintFacadeFaces, wallFace } from "./facade-overlay.js?v=110";
import { FACADE_CHOICES, applyFacadeStyle, syncInteriorSurfaces } from "./facade-styles.js?v=102";
import { buildVariantD2, d2WalkBoxes, d2FenceSegments } from "./variant-d2.js?v=98";
import { buildVariantD3, d3WalkBoxes, d3FenceSegments } from "./variant-d3.js?v=20";
import { buildVariantD4, d4WalkBoxes, d4FenceSegments, D4_WINDOWS, D4_BASE } from "./variant-d4.js?v=34";
import { buildVariantD4 as buildVariantD6, d4WalkBoxes as d6WalkBoxes, d4FenceSegments as d6FenceSegments, D4_WINDOWS as D6_WINDOWS, D4_BASE as D6_BASE } from "./variant-d6.js?v=44";
import { buildVariant31, v31WalkBoxes, v31FenceSegments, V31_WINDOWS, V31_BASE } from "./variant-31.js?v=61";
import { buildVariant31a, v31aWalkBoxes, v31aFenceSegments, V31A_WINDOWS, V31A_BASE } from "./variant-31a.js?v=31";
import { buildVariant31b, v31bWalkBoxes, v31bFenceSegments, V31B_WINDOWS, V31B_BASE } from "./variant-31b.js?v=45";
import { buildVariant31d, v31dWalkBoxes, v31dFenceSegments, V31D_WINDOWS, V31D_BASE } from "./variant-31d.js?v=216";
import { buildVariant31c, v31cWalkBoxes, v31cFenceSegments, V31C_WINDOWS, V31C_BASE } from "./variant-31c.js?v=135";
import { createD2Tour, createTourDaylight, D3_WINDOWS } from "./tour-d2.js?v=270";
import { createTourStaticBatch } from "./tour-static-batch.js?v=10";
import { syncPrintSheets } from "./print-sheets.js?v=48";
import { mountFurnitureCatalog } from "./furniture-catalog.js?v=76";
import { mountCharacterCatalog } from "./character-catalog.js?v=10";
import { createTourFurniturePlace } from "./furniture-tour-place.js?v=298";
import { buildTopochnayaV3, topoCameraRigs, V31D_TOPO_CLEAR } from "./topochnaya-v3.js?v=101";
import { prepareCarModel, carTireMinY } from "./car-prepare.js?v=8";
import { mountSpaceTurtle } from "./space-turtle.js?v=36";

const panel = document.getElementById("panel");
const dateInput = document.getElementById("date");
const timeInput = document.getElementById("time");
const timePlayBtn = document.getElementById("time-play");
const clock = document.getElementById("clock");
const sunInfo = document.getElementById("sun");
const roofToggle = document.getElementById("roof");
const canopyToggle = document.getElementById("canopy");
const sceneBusyEl = document.getElementById("scene-busy");
const sceneBusyMsg = document.getElementById("scene-busy-msg");
const sceneBusyBar = document.getElementById("scene-busy-bar");
let sceneBusyDepth = 0;

function showSceneBusy(msg = "Готовим сцену…", progress = null, opts = {}) {
  sceneBusyDepth += 1;
  if (sceneBusyEl) {
    sceneBusyEl.hidden = false;
    // blocking только поднимаем; вложенный show (мебель block:false) не снимает
    // полноэкранный оверлей смены варианта — иначе «бар пропал, а тормоз остался».
    if (opts.block === true) sceneBusyEl.classList.add("blocking");
    else if (sceneBusyDepth === 1) sceneBusyEl.classList.remove("blocking");
  }
  if (sceneBusyMsg) sceneBusyMsg.textContent = msg;
  if (sceneBusyBar) {
    if (progress == null || !Number.isFinite(progress)) sceneBusyBar.style.width = "18%";
    else sceneBusyBar.style.width = `${Math.max(0, Math.min(100, progress * 100))}%`;
  }
  // OrbitControls игнорит wheel, пока state !== NONE (залипший drag).
  // Сброс при появлении индикатора — чтобы зум снова работал.
  if (typeof controls !== "undefined" && controls && !opts.block) {
    try {
      controls.enabled = false;
      controls.enabled = true;
    } catch {
      /* ignore */
    }
  }
}

function updateSceneBusy(msg, progress = null) {
  if (sceneBusyMsg && msg != null && msg !== "") sceneBusyMsg.textContent = msg;
  if (sceneBusyBar && progress != null && Number.isFinite(progress)) {
    sceneBusyBar.style.width = `${Math.max(0, Math.min(100, progress * 100))}%`;
  }
}

function hideSceneBusy() {
  sceneBusyDepth = Math.max(0, sceneBusyDepth - 1);
  if (sceneBusyDepth === 0 && sceneBusyEl) {
    sceneBusyEl.hidden = true;
    sceneBusyEl.classList.remove("blocking");
  }
}

/** Принудительно снять busy (мебель/сбой) — не оставлять залипший blocking-оверлей. */
function forceHideSceneBusy() {
  sceneBusyDepth = 0;
  if (sceneBusyEl) {
    sceneBusyEl.hidden = true;
    sceneBusyEl.classList.remove("blocking");
  }
}

const GL_RETRY_KEY = "house-gl-retry";
const UA = navigator.userAgent || "";
const IS_ANDROID = /Android/i.test(UA);
const IS_COARSE =
  IS_ANDROID
  || /Mobi|iPhone|iPad/i.test(UA)
  || (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches)
  || (navigator.maxTouchPoints || 0) > 1;
/** Слабый/мобильный GPU: без теней и без лишних вариантов — иначе useProgram invalid.
 *  Дополняется после createRenderer по UNMASKED_RENDERER (SwiftShader/llvmpipe). */
let IS_LITE = IS_COARSE;
/** Бюджет Spot на телефоне/софте: иначе NUM_SPOT_LIGHTS → MAX_VERTEX_UNIFORM_VECTORS. */
const LITE_MAX_DAY_SPOTS = 6;
const LITE_MAX_ROOM_SPOTS = 8;
const LAMP_ON_EPS = 0.12;
/**
 * Порог ночного набора Spot: окна погашены, потолок и night-shadow включены.
 * prewarmDayNightShaders собирает только этот набор и дневной. Промежуток
 * (потолок уже visible, окна ещё тоже) даёт новый NUM_SPOT_LIGHTS — шейдер
 * линкуется с нуля и дом на это время не рисуется (canUse === false).
 */
const NIGHT_SET_K = 0.08;
/** ?variants=… из index.html — до сборки сцены, чтобы не строить чужие дома. */
const EARLY_ALLOWED = Array.isArray(window.__houseAllowedVariants) && window.__houseAllowedVariants.length
  ? window.__houseAllowedVariants.slice()
  : null;
function earlyWants(...ids) {
  if (!EARLY_ALLOWED) return true;
  return ids.some((id) => EARLY_ALLOWED.includes(id));
}
/** На IS_LITE без ?variants= — только A/A2 на старте; B/C/Д2 — лениво. */
function bootWants(...ids) {
  if (!earlyWants(...ids)) return false;
  if (!IS_LITE || EARLY_ALLOWED) return true;
  return ids.some((id) => id === "v2" || id === "d2");
}

function showGlBlocked(detail) {
  try { sessionStorage.removeItem(GL_RETRY_KEY); } catch { /* ignore */ }
  let el = document.getElementById("gl-blocked");
  if (!el) {
    el = document.createElement("div");
    el.id = "gl-blocked";
    el.setAttribute("role", "alert");
    el.style.cssText = [
      "position:fixed", "inset:0", "z-index:99999",
      "display:flex", "align-items:center", "justify-content:center",
      "padding:28px", "background:#141618", "color:#f3efe6",
      "font:15px/1.45 system-ui,sans-serif", "text-align:center",
    ].join(";");
    document.body.appendChild(el);
  }
  const safe = detail
    ? String(detail).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]))
    : "";
  el.innerHTML = `<div style="max-width:32rem"><p style="margin:0 0 12px;font-size:18px;font-weight:600">WebGL в этой вкладке выключен</p><p style="margin:0 0 8px;opacity:.9">Браузер не дал видеокарту: GL отключён. Это не ошибка дома и не второй рендерер. Обновление этой вкладки 3D не включит.</p><p style="margin:0;opacity:.9">Откройте <b>http://127.0.0.1:8766/</b> в обычном окне Chrome или Firefox. Если там то же самое — закройте браузер целиком и запустите снова.</p>${safe ? `<p style="margin:14px 0 0;opacity:.55;font-size:12px">${safe}</p>` : ""}</div>`;
}

function createRenderer() {
  try {
    return new THREE.WebGLRenderer({
      antialias: !IS_COARSE,
      alpha: false,
      depth: true,
      stencil: false,
      // На телефоне/эмуляторе без preserveDrawingBuffer screencap часто «пустой» фон.
      preserveDrawingBuffer: IS_COARSE,
      powerPreference: IS_COARSE ? "low-power" : "high-performance",
      failIfMajorPerformanceCaveat: false,
    });
  } catch (error) {
    const msg = String(error?.message || error || "");
    showGlBlocked(msg);
    // Не location.reload(): после «context loss and was blocked» reload только усугубляет блок.
    return null;
  }
}
const renderer = createRenderer();
if (!renderer) {
  throw new Error("WEBGL_BLOCKED");
}
// ПК без GPU / VM: софтверный GL тоже валит шейдеры при десятках Spot.
{
  try {
    const gl = renderer.getContext();
    const dbg = gl && gl.getExtension("WEBGL_debug_renderer_info");
    const gpu = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : "";
    if (/SwiftShader|llvmpipe|softpipe|Microsoft Basic|Apple Software/i.test(gpu)) {
      IS_LITE = true;
    }
    window.__houseGlRenderer = gpu || "(unknown)";
  } catch { /* ignore */ }
}
window.__houseIsLite = IS_LITE;
// Телефон/Android/софт: DPR=1, без теней и clipping — иначе шейдеры не линкуются (useProgram invalid).
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, IS_LITE ? 1 : 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.localClippingEnabled = !IS_LITE;
renderer.shadowMap.enabled = !IS_LITE;
// Только через needsUpdate: autoUpdate=true печёт тени каждый кадр и после
// смены варианта даёт многосекундный фриз («ледяной диск») без busy.
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.type = IS_LITE ? THREE.BasicShadowMap : THREE.PCFShadowMap;
// Не включать: LINK_STATUS до конца линковки либо фризит кадр, либо ложный провал.
// Пока программа не готова, кадр пропускает WebGLProgram.canUse.
renderer.debug.checkShaderErrors = false;
renderer.setClearColor(0xd5e2ef);
renderer.domElement.style.cssText = "position:fixed;inset:0;z-index:1;touch-action:none;transform:translateZ(0);-webkit-transform:translateZ(0)";
document.body.appendChild(renderer.domElement);
let frameHandle = 0;
let glAlive = true;
window.addEventListener("pagehide", () => {
  cancelAnimationFrame(frameHandle);
  frameHandle = 0;
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
  else if (glAlive && !frameHandle) frameHandle = requestAnimationFrame(frame);
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && glAlive && !frameHandle) {
    frameHandle = requestAnimationFrame(frame);
  }
});
renderer.domElement.addEventListener("webglcontextlost", (event) => {
  event.preventDefault();
  glAlive = false;
  cancelAnimationFrame(frameHandle);
  frameHandle = 0;
  showGlBlocked("webglcontextlost");
});
renderer.domElement.addEventListener("webglcontextrestored", () => {
  glAlive = true;
  try { sessionStorage.removeItem(GL_RETRY_KEY); } catch { /* ignore */ }
  if (!frameHandle) frameHandle = requestAnimationFrame(frame);
});

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(66, window.innerWidth / window.innerHeight, 0.35, 900);
// Слой комнатного света: иначе Point/Spot только на ROOM_LIT_LAYER не попадают в список ламп камеры.
camera.layers.enable(1);
camera.layers.enable(2); // уличный свет навесов (не фасад)
camera.position.set(24, 36, -52);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(-2, 0.4, -6);
// Осмотр/редактирование: можно уйти под землю и смотреть снизу.
// В экскурсии снова ограничиваем (см. startTour/stopTour).
controls.maxPolarAngle = Math.PI;
controls.minPolarAngle = 0;
controls.update();

// Env-карта только для зеркальных материалов мебели (не scene.environment).
// На Android PMREM часто валит контекст до первого кадра дома.
if (!IS_LITE) ensureMirrorEnvMap(renderer);

const mirrorFogDay = new THREE.Color(0xc4bdb2);
const mirrorFogNight = new THREE.Color(0x2c333c);
const mirrorReflect = createMirrorReflect({
  scene,
  renderer,
  camera,
  isLite: IS_LITE,
  fogColor: () => {
    const el = typeof sunElevation === "number" ? sunElevation : 20;
    const k = Math.max(0, Math.min(1, (4 - el) / 8));
    return mirrorFogDay.clone().lerp(mirrorFogNight, k);
  },
});
const tourGirl = IS_LITE ? null : createTourGirl({
  scene,
  ground: (e, n) => walkGround(e, n),
  clearWall: (e, n, eyeE, eyeN, yaw) => keepTourGirlOutOfWalls(e, n, eyeE, eyeN, yaw),
});

const FILL_LIGHT = 0.38;
const SKY_LIGHT = 0.28;
const fillLight = new THREE.AmbientLight(0xffffff, FILL_LIGHT);
const skyLight = new THREE.HemisphereLight(0xd5e2ef, 0x8aa86a, SKY_LIGHT);
scene.add(fillLight, skyLight);

const sun = new THREE.DirectionalLight(0xfff2d8, 3.2);
sun.castShadow = !IS_LITE;
// 4096 на ±40 м вокруг центра участка: тексель ≈ 2 см, рама окна 6 см занимает
// несколько текселей. PCF (не Soft) и маленький radius — граница тени не каша.
{
  const maxTex = renderer.capabilities.maxTextureSize || 2048;
  const sunMap = IS_LITE ? 512 : Math.min(4096, maxTex);
  sun.shadow.mapSize.set(sunMap, sunMap);
}
sun.shadow.bias = -0.00025;
sun.shadow.normalBias = 0.015;
sun.shadow.radius = 0.4;
const SUN_SHADOW_FOCUS = new THREE.Vector3(-2, 1, -7.5);
{
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -40;
  sc.right = sc.top = 40;
  sc.near = 1;
  sc.far = 180;
  sc.updateProjectionMatrix();
  // Девушка экскурсии на слое 3: в кадр не попадает, тень должна быть.
  sc.layers.enable(3);
}
scene.add(sun);
scene.add(sun.target);
let _shadowSunPos = null;

// Тексель солнечной тени ≈ 80 м / 4096 ≈ 2 см. Меши радиусом мельче ~3 см
// читаемой тени всё равно не дают, а вызовы в shadow pass дают — снимаем с них
// castShadow. Длинные тонкие предметы (перила, стойки) имеют большой радиус
// ограничивающей сферы и не трогаются.
const _pruneScale = new THREE.Vector3();
function pruneTinyShadowCasters(root) {
  if (!root) return;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.castShadow || obj.userData._casterChecked) return;
    obj.userData._casterChecked = true;
    const geo = obj.geometry;
    if (!geo) return;
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    const bs = geo.boundingSphere;
    if (!bs) return;
    obj.getWorldScale(_pruneScale);
    const r = bs.radius * Math.max(Math.abs(_pruneScale.x), Math.abs(_pruneScale.y), Math.abs(_pruneScale.z));
    if (r < 0.032) obj.castShadow = false;
  });
}

/**
 * Скрытые варианты всё равно в scene и каждый кадр гоняют updateMatrixWorld
 * по тысячам мешей. Заморозка matrixAutoUpdate на невидимых корнях — без
 * изменения картинки (их и так не рисуют).
 */
function freezeInvisibleBranch(root, freeze) {
  if (!root) return;
  root.traverse((obj) => {
    obj.matrixAutoUpdate = !freeze;
  });
  if (!freeze) root.updateMatrixWorld(true);
}

function syncHiddenVariantMatrixFreeze() {
  const tops = [
    sharedGroup, northDriveGroup, variant2Group, variantBGroup, variantCGroup,
    variantD2Group, variantD3Group, variantD4Group, variantD6Group,
    variant31Group, variant31aGroup, variant31bGroup, variant31cGroup, variant31dGroup,
    topochnayaGroup, greenhouseGroup,
  ];
  for (const g of tops) {
    if (!g) continue;
    // Под диском .visible временно false — смотрим intentional (_diskVisSaved).
    const intended = g.userData._diskVisSaved != null ? !!g.userData._diskVisSaved : g.visible;
    freezeInvisibleBranch(g, !intended);
  }
}

/** Фонарь экскурсии — всегда в сцене (dim), без смены NUM_POINT_LIGHTS.
 *  Не на камере: каждый кадр стоит на потолке над игроком (XZ камеры, Y ≈ потолок). */
const tourHeadLight = new THREE.PointLight(0xfff1de, 1e-4, 9, 1.85);
tourHeadLight.castShadow = false;
tourHeadLight.name = "tour-follow-ceiling";
scene.add(tourHeadLight);
scene.add(camera);
/** Над глазом (~1.75) до потолка (~2.9): +1.15 м. */
const TOUR_FOLLOW_CEIL_ABOVE_EYE = 1.15;

/** Луна: направление + диск с фазами (астрономические az/el как у солнца). */
const moon = new THREE.DirectionalLight(0xc8d6ff, 0);
moon.castShadow = false;
scene.add(moon);
scene.add(moon.target);

const MOON_TEX_SIZE = 256;
const moonPhaseCanvas = document.createElement("canvas");
moonPhaseCanvas.width = MOON_TEX_SIZE;
moonPhaseCanvas.height = MOON_TEX_SIZE;
const moonPhaseCtx = moonPhaseCanvas.getContext("2d", { willReadFrequently: true });
const moonPhaseTex = new THREE.CanvasTexture(moonPhaseCanvas);
moonPhaseTex.colorSpace = THREE.SRGBColorSpace;
moonPhaseTex.needsUpdate = true;
let moonPhasePaintKey = "";

const moonDisk = new THREE.Mesh(
  new THREE.PlaneGeometry(5.2, 5.2),
  new THREE.MeshBasicMaterial({
    map: moonPhaseTex,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    fog: false,
    toneMapped: false,
  }),
);
moonDisk.visible = false;
moonDisk.renderOrder = -5;
moonDisk.frustumCulled = false;
scene.add(moonDisk);

/**
 * Небесный купол: фото Poly Haven CC0 на сфере.
 * День → закат (синий→красный у горизонта, солнце краснеет) → ночь со звёздами;
 * утро обратно: звёзды блекнут → жёлтый рассвет → голубой день.
 */
const skyDomeCenter = new THREE.Vector3(0, 0, 0);
let skyDomeRadius = 150;
/** Радиус описанной окружности участка (для градиента земли). */
let skyDomeSiteR = 40;
/** Трава участка без плитки — приглушённый естественный зелёный. */
const PLOT_GRASS = 0xa3b882;
/** Светло-зелёный у основания купола. */
const GROUND_RIM_GREEN = 0xe6eddc;
const _domeDir = new THREE.Vector3();
const _domePos = new THREE.Vector3();
const _skyPole = new THREE.Vector3();
const _skyQ = new THREE.Quaternion();
const _skyQ2 = new THREE.Quaternion();
const _skyM4 = new THREE.Matrix4();
const _skyEast = new THREE.Vector3();
const _skyNorth = new THREE.Vector3();
const _skyUp = new THREE.Vector3(0, 1, 0);

const SKY_NIGHT_URL = "./textures/sky/night-milkyway-4k.jpg?v=33";
/** День: mirrored little-clouds на полной полусфере. */
const SKY_DAY_URL = "./textures/sky/little-clouds.jpg?v=13";
const SKY_SUNSET_URL = "./textures/sky/sunset-4k.jpg?v=1";
const SKY_SUNRISE_URL = "./textures/sky/sunrise-4k.jpg?v=1";
/** Фрагмент дневного неба (белое облако + синь) с α=1 в центре и квадратичным краем. */
const SKY_DAY_ZENITH_CLOUD_URL = "./textures/sky/little-clouds-zenith.png?v=3";
/** Маленькое облачко в зените (рад от полюса до края). */
const DAY_ZENITH_CLOUD_ANG = 0.44;
/** Доля U яркого солнца на equirect-панорамах. */
const SKY_DAY_SUN_U = 0.5;
const SKY_SUNSET_SUN_U = 0.6045;
const SKY_SUNRISE_SUN_U = 0.6006;
/** Сдвиг ночной панорамы (рад): подгонка шва/севера кадра к кадастровому северу. */
const SKY_NIGHT_AZ0 = 0.35;
/** Фаза LST, при которой снимок «совпадает» с местным небом (подстройка). */
const SKY_NIGHT_LST0 = 4.2;

function skySmoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Веса слоёв неба по высоте солнца (°). morning=true → рассветные цвета.
 * Короткие сумерки/рассвет → длинная ночь. Пороги по el (°): сезон уже
 * заложен в sunPosition (зимой солнце ниже дольше — ночь сама длиннее). */
function skyPhaseWeights(elDeg, morning) {
  // День почти полный выше ~5°, быстро гаснет у горизонта.
  const day = skySmoothstep(-1, 5, elDeg);
  // Ночь почти полная уже при el ≲ −4°; звёзды вспыхивают сразу после заката.
  const night = 1 - skySmoothstep(-5, 1, elDeg);
  // Узкий колокол сумерек (±~3–4° вокруг горизонта).
  const twRaw = Math.exp(-0.5 * Math.pow((elDeg - 0.2) / 3.2, 2));
  const twilight = twRaw * (1 - night * 0.55) * (1 - day * 0.35);
  const sunrise = morning ? twilight : 0;
  const sunset = morning ? 0 : twilight;
  let s = day + night + sunrise + sunset;
  if (s < 1e-6) s = 1;
  return {
    day: day / s,
    night: night / s,
    sunrise: sunrise / s,
    sunset: sunset / s,
    // clear/свет: быстро темнеет после заката
    darkness: Math.max(0, Math.min(1, (2 - elDeg) / 7)),
    morning,
  };
}

/** Пороги шкалы = границы сумерек из skyPhaseWeights (−5° / +5°). */
const TIME_MARK_DAWN_START_EL = -5;
const TIME_MARK_DAWN_END_EL = 5;
const TIME_MARK_SUNSET_START_EL = 5;
const TIME_MARK_SUNSET_END_EL = -5;

const TIME_MARK_ICONS = {
  // Краешек жёлтого солнца над горизонтом + короткие лучики вверх
  dawnStart: `<svg viewBox="0 0 16 14" aria-hidden="true" fill="none">
    <g stroke="#e0a020" stroke-width="1.15" stroke-linecap="round">
      <path d="M8 1.1v1.7M4.2 2.6l1 1.1M11.8 2.6l-1 1.1M2.4 5.2h1.7M12 5.2h1.6"/>
    </g>
    <path d="M1 10.2h14" stroke="#6b5a45" stroke-width="1.25" stroke-linecap="round"/>
    <path d="M4.1 10.2a3.9 3.9 0 0 1 7.8 0Z" fill="#f2c23a" stroke="#d49a18" stroke-width="0.7"/>
  </svg>`,
  // Полное белое солнце с явными лучиками
  dawnEnd: `<svg viewBox="0 0 16 14" aria-hidden="true" fill="none">
    <g stroke="#e8b84a" stroke-width="1.25" stroke-linecap="round">
      <path d="M8 .9v2.1M8 11v2.1M1.1 7h2.1M12.8 7h2.1"/>
      <path d="M3.05 2.3l1.5 1.5M11.45 10.2l1.5 1.5M3.05 11.7l1.5-1.5M11.45 3.8l1.5-1.5"/>
    </g>
    <circle cx="8" cy="7" r="3.15" fill="#fffaf0" stroke="#e2c878" stroke-width="0.85"/>
  </svg>`,
  // Половина заходящего красного солнца + красные лучики
  sunsetStart: `<svg viewBox="0 0 16 14" aria-hidden="true" fill="none">
    <g stroke="#e06030" stroke-width="1.15" stroke-linecap="round">
      <path d="M8 1.2v1.7M4.1 2.7l1 1.1M11.9 2.7l-1 1.1M2.2 5.4h1.7M12.1 5.4h1.7"/>
    </g>
    <path d="M1 10.2h14" stroke="#6b5a45" stroke-width="1.25" stroke-linecap="round"/>
    <path d="M3.7 10.2a4.3 4.3 0 0 1 8.6 0Z" fill="#e85a2e" stroke="#b83a18" stroke-width="0.7"/>
  </svg>`,
  // Светлый серп: диск + вырез цветом панели (без evenodd-ловушки → чёрный круг)
  // Белый серп на чёрном кружке
  sunsetEnd: `<svg viewBox="0 0 16 14" aria-hidden="true">
    <circle cx="8" cy="7" r="5.15" fill="#1a1c22"/>
    <circle cx="7.15" cy="7" r="3.35" fill="#f5f7fb"/>
    <circle cx="9.45" cy="6.15" r="2.85" fill="#1a1c22"/>
  </svg>`,
};

let _timeMarksDateKey = "";
let _timeMarksCache = null;

function sunElAtDayMinute(year, month, day, dayMin, lat, lon) {
  const hour = dayMin / 60;
  return sunPosition(year, month, day, hour, 0, lat, lon).el;
}

/** Минута суток, когда высота солнца пересекает targetEl (rising / setting). */
function findSunElCrossing(year, month, day, lat, lon, targetEl, rising) {
  let prevEl = sunElAtDayMinute(year, month, day, 0, lat, lon);
  let prevM = 0;
  const step = 4;
  for (let m = step; m <= 1440; m += step) {
    const el = sunElAtDayMinute(year, month, day, m, lat, lon);
    const crossed = rising
      ? prevEl < targetEl && el >= targetEl
      : prevEl > targetEl && el <= targetEl;
    if (crossed) {
      const span = el - prevEl;
      const t = Math.abs(span) < 1e-6 ? 0 : (targetEl - prevEl) / span;
      return Math.max(0, Math.min(1440, prevM + step * Math.max(0, Math.min(1, t))));
    }
    prevEl = el;
    prevM = m;
  }
  return null;
}

function computeDayTwilightMarks(year, month, day, lat, lon) {
  const dawnStart = findSunElCrossing(year, month, day, lat, lon, TIME_MARK_DAWN_START_EL, true);
  const dawnEnd = findSunElCrossing(year, month, day, lat, lon, TIME_MARK_DAWN_END_EL, true);
  const sunsetStart = findSunElCrossing(year, month, day, lat, lon, TIME_MARK_SUNSET_START_EL, false);
  const sunsetEnd = findSunElCrossing(year, month, day, lat, lon, TIME_MARK_SUNSET_END_EL, false);
  return [
    dawnStart != null && { id: "dawnStart", min: dawnStart, title: "Начало рассвета", icon: TIME_MARK_ICONS.dawnStart },
    dawnEnd != null && { id: "dawnEnd", min: dawnEnd, title: "Конец рассвета", icon: TIME_MARK_ICONS.dawnEnd },
    sunsetStart != null && { id: "sunsetStart", min: sunsetStart, title: "Начало заката", icon: TIME_MARK_ICONS.sunsetStart },
    sunsetEnd != null && { id: "sunsetEnd", min: sunsetEnd, title: "Конец заката", icon: TIME_MARK_ICONS.sunsetEnd },
  ].filter(Boolean);
}

function fmtClockMin(dayMin) {
  const m = Math.max(0, Math.min(1440, Math.round(dayMin)));
  if (m >= 1440) return "24:00";
  const h = Math.floor(m / 60) % 24;
  const mm = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function updateTimeScaleMarks(force = false) {
  const host = document.getElementById("time-marks");
  if (!host || !geo) return;
  const [year, month, day] = dateInput.value.split("-").map(Number);
  if (![year, month, day].every(Number.isFinite)) return;
  const key = `${year}-${month}-${day}`;
  if (!force && key === _timeMarksDateKey && _timeMarksCache) return;
  _timeMarksDateKey = key;
  _timeMarksCache = computeDayTwilightMarks(year, month, day, geo.lat, geo.lon);
  host.replaceChildren();
  for (const mark of _timeMarksCache) {
    const pct = (mark.min / 1440) * 100;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "time-mark";
    btn.dataset.min = String(Math.round(mark.min / 10) * 10);
    btn.style.left = `${pct}%`;
    btn.title = `${mark.title} · ${fmtClockMin(mark.min)}`;
    btn.setAttribute("aria-label", btn.title);
    btn.innerHTML = `${mark.icon}<span class="tick" aria-hidden="true"></span>`;
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      const snapped = Math.min(1440, Math.max(0, Number(btn.dataset.min) || 0));
      timeInput.value = String(snapped);
      if (tourActive) tourClockMin = minutesFromTimeInput();
      applySun(geo);
      saveView();
    });
    host.appendChild(btn);
  }
}

/** az/el → точка на внутренней сфере купола (только выше горизонта). */
function azElOnDome(azDeg, elDeg, out = _domePos) {
  const el = Math.max(0.02, elDeg) * (Math.PI / 180);
  const az = azDeg * (Math.PI / 180);
  _domeDir
    .copy(cadastralEast)
    .multiplyScalar(Math.sin(az) * Math.cos(el))
    .addScaledVector(cadastralNorth, Math.cos(az) * Math.cos(el));
  _domeDir.y = Math.sin(el);
  _domeDir.normalize();
  return out.copy(skyDomeCenter).addScaledVector(_domeDir, skyDomeRadius * 0.995);
}

function clampInsideSkyDome(x, z, margin = 4) {
  const dx = x - skyDomeCenter.x;
  const dz = z - skyDomeCenter.z;
  const maxR = Math.max(8, skyDomeRadius - margin);
  const d = Math.hypot(dx, dz);
  if (d <= maxR) return [x, z];
  const s = maxR / d;
  return [skyDomeCenter.x + dx * s, skyDomeCenter.z + dz * s];
}

function skyDomeHeightAt(x, z) {
  const dx = x - skyDomeCenter.x;
  const dz = z - skyDomeCenter.z;
  const r2 = dx * dx + dz * dz;
  const R2 = skyDomeRadius * skyDomeRadius;
  if (r2 >= R2) return skyDomeCenter.y + 0.5;
  return skyDomeCenter.y + Math.sqrt(R2 - r2);
}

function localSiderealRad(n, lonDeg) {
  let gmst = (280.46061837 + 360.98564736629 * n) % 360;
  if (gmst < 0) gmst += 360;
  let lst = (gmst + lonDeg) % 360;
  if (lst < 0) lst += 360;
  return (lst * Math.PI) / 180;
}

let skyDomeRoot = null;
let skyDayMesh = null;
let skyDayZenithCloud = null;
let skyDayZenithCloudMat = null;
let skyNightMesh = null;
let skySunriseMesh = null;
let skySunsetMesh = null;
let skyTwilightMesh = null;
let skyDayMat = null;
let skyNightMat = null;
let skySunriseMat = null;
let skySunsetMat = null;
let skyTwilightMat = null;
let skyTwilightCanvas = null;
let skyTwilightCtx = null;
let skyTwilightTex = null;
let skySunDisc = null;
let skyTexLoader = null;
let skyTexturesReady = false;
let lastTwilightPaintKey = "";

function makeSkySphereMat(map, opacity = 1) {
  return new THREE.MeshBasicMaterial({
    map,
    side: THREE.BackSide,
    transparent: true,
    opacity,
    // depthTest=true: купол только «за» домом, не перекрывает сцену
    depthWrite: false,
    depthTest: true,
    fog: false,
    toneMapped: false,
  });
}

function createDayZenithCloud() {
  const ang = DAY_ZENITH_CLOUD_ANG;
  skyDayZenithCloudMat = new THREE.MeshBasicMaterial({
    map: null,
    transparent: true,
    opacity: 1,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(1, 64), skyDayZenithCloudMat);
  mesh.name = "sky-day-zenith-cloud";
  mesh.frustumCulled = false;
  // После всех слоёв неба (день −45 … ночь −41): рассвет/закат/сумерки/звёзды не
  // просвечивают сквозь непрозрачный центр заплатки.
  mesh.renderOrder = -40;
  mesh.rotation.x = Math.PI / 2;
  // чуть под поверхностью купола
  mesh.position.set(0, Math.cos(ang) * 0.992, 0);
  mesh.scale.setScalar(Math.sin(ang));
  return mesh;
}

function loadDayZenithCloudMap() {
  if (!skyTexLoader || !skyDayZenithCloudMat) return;
  skyTexLoader.load(
    SKY_DAY_ZENITH_CLOUD_URL,
    (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      skyDayZenithCloudMat.map = tex;
      skyDayZenithCloudMat.needsUpdate = true;
    },
    undefined,
    () => {},
  );
}

function loadSkyMap(url, mat, mesh) {
  skyTexLoader.load(
    url,
    (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      // Без mipmap: быстрее upload 8k при рефреше, купол смотрим изнутри.
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = 1;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      mat.map = tex;
      mat.needsUpdate = true;
      if (mesh) mesh.visible = mat.opacity > 0.01;
    },
    undefined,
    () => {},
  );
}

/** Процедурный градиент зенит→горизонт (синий→красный / синий→жёлтый). */
function paintTwilightGradient(elDeg, morning, strength) {
  if (!skyTwilightCtx) return;
  const key = `${morning ? 1 : 0}|${elDeg.toFixed(1)}|${strength.toFixed(2)}`;
  if (key === lastTwilightPaintKey) return;
  lastTwilightPaintKey = key;
  const w = skyTwilightCanvas.width;
  const h = skyTwilightCanvas.height;
  const ctx = skyTwilightCtx;
  // сила заката/рассвета у горизонта
  const warm = Math.max(0, Math.min(1, strength));
  const dark = Math.max(0, Math.min(1, (2 - elDeg) / 10));
  let zenith;
  let mid;
  let horiz;
  if (morning) {
    // рассвет: желтеет у горизонта, зенит синеет/светлеет
    zenith = `rgb(${Math.round(30 + 40 * (1 - dark))},${Math.round(50 + 70 * (1 - dark))},${Math.round(90 + 90 * (1 - dark))})`;
    mid = `rgb(${Math.round(70 + 90 * warm)},${Math.round(100 + 70 * warm)},${Math.round(140 - 40 * warm)})`;
    horiz = `rgb(${Math.round(255)},${Math.round(190 + 40 * (1 - dark))},${Math.round(90 + 40 * (1 - warm))})`;
  } else {
    // закат: краснеет у горизонта
    zenith = `rgb(${Math.round(20 + 30 * (1 - dark))},${Math.round(35 + 50 * (1 - dark))},${Math.round(70 + 80 * (1 - dark))})`;
    mid = `rgb(${Math.round(90 + 80 * warm)},${Math.round(50 + 30 * (1 - dark))},${Math.round(70 + 20 * (1 - warm))})`;
    horiz = `rgb(${Math.round(220 + 35 * warm)},${Math.round(60 + 40 * (1 - dark))},${Math.round(40 + 20 * (1 - warm))})`;
  }
  // v=1 зенит (верх canvas при flipY), v=0.5 горизонт
  const g = ctx.createLinearGradient(0, 0, 0, h * 0.55);
  g.addColorStop(0, zenith);
  g.addColorStop(0.45, mid);
  g.addColorStop(1, horiz);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h * 0.55);
  // низ (надир) — чёрный
  ctx.fillStyle = `rgb(${Math.round(8 * (1 - dark))},${Math.round(6 * (1 - dark))},${Math.round(10 * (1 - dark))})`;
  ctx.fillRect(0, h * 0.55, w, h * 0.45);
  // мягкая засветка вокруг азимута солнца (центр кадра ≈ шов; реальный поворот мешем)
  if (warm > 0.05) {
    const cx = w * 0.5;
    const cy = h * 0.48;
    const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, w * 0.35);
    if (morning) {
      rg.addColorStop(0, `rgba(255,230,140,${0.55 * warm})`);
      rg.addColorStop(0.4, `rgba(255,180,80,${0.25 * warm})`);
      rg.addColorStop(1, "rgba(255,140,40,0)");
    } else {
      rg.addColorStop(0, `rgba(255,120,40,${0.55 * warm})`);
      rg.addColorStop(0.35, `rgba(220,40,30,${0.3 * warm})`);
      rg.addColorStop(1, "rgba(120,20,60,0)");
    }
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, w, h * 0.55);
  }
  skyTwilightTex.needsUpdate = true;
}

function createSkyDome() {
  const root = new THREE.Group();
  root.name = "sky-dome";

  // Ночь/сумерки: полная сфера. День: верхняя полусфера с little-clouds.
  const geo = new THREE.SphereGeometry(1, 96, 64);
  const geoDay = new THREE.SphereGeometry(1, 96, 48, 0, Math.PI * 2, 0, Math.PI / 2);
  skyDayMat = makeSkySphereMat(null, 1);
  skyNightMat = makeSkySphereMat(null, 0);
  skySunriseMat = makeSkySphereMat(null, 0);
  skySunsetMat = makeSkySphereMat(null, 0);
  skyNightMat.color.setRGB(1, 1, 1);

  skyTwilightCanvas = document.createElement("canvas");
  skyTwilightCanvas.width = 1024;
  skyTwilightCanvas.height = 512;
  skyTwilightCtx = skyTwilightCanvas.getContext("2d");
  skyTwilightTex = new THREE.CanvasTexture(skyTwilightCanvas);
  skyTwilightTex.colorSpace = THREE.SRGBColorSpace;
  skyTwilightTex.wrapS = THREE.RepeatWrapping;
  skyTwilightTex.wrapT = THREE.ClampToEdgeWrapping;
  skyTwilightMat = makeSkySphereMat(skyTwilightTex, 0);

  skyDayMesh = new THREE.Mesh(geoDay, skyDayMat);
  skyDayZenithCloud = createDayZenithCloud();
  skyDayMesh.add(skyDayZenithCloud);
  skySunriseMesh = new THREE.Mesh(geo, skySunriseMat);
  skySunsetMesh = new THREE.Mesh(geo, skySunsetMat);
  skyTwilightMesh = new THREE.Mesh(geo, skyTwilightMat);
  skyNightMesh = new THREE.Mesh(geo, skyNightMat);
  const layers = [skyDayMesh, skySunriseMesh, skySunsetMesh, skyTwilightMesh, skyNightMesh];
  layers.forEach((m, i) => {
    m.frustumCulled = false;
    m.renderOrder = -45 + i;
    m.visible = false;
    root.add(m);
  });
  skyDayMesh.visible = true;

  // диск солнца не рисуем — только DirectionalLight
  skySunDisc = null;

  scene.add(root);
  skyDomeRoot = root;

  skyTexLoader = new THREE.TextureLoader();
  loadSkyMap(SKY_DAY_URL, skyDayMat, skyDayMesh);
  loadDayZenithCloudMap();
  loadSkyMap(SKY_NIGHT_URL, skyNightMat, skyNightMesh);
  loadSkyMap(SKY_SUNRISE_URL, skySunriseMat, skySunriseMesh);
  loadSkyMap(SKY_SUNSET_URL, skySunsetMat, skySunsetMesh);
  skyTexturesReady = true;

  layoutSkyDome();
  return root;
}

function layoutSkyDome() {
  if (skyDomeRoot) {
    skyDomeRoot.position.copy(skyDomeCenter);
    const R = skyDomeRadius;
    // чуть разные радиусы — меньше z-fight при прозрачности
    if (skyDayMesh) skyDayMesh.scale.setScalar(R);
    if (skySunriseMesh) skySunriseMesh.scale.setScalar(R * 0.999);
    if (skySunsetMesh) skySunsetMesh.scale.setScalar(R * 0.9985);
    if (skyTwilightMesh) skyTwilightMesh.scale.setScalar(R * 0.998);
    if (skyNightMesh) skyNightMesh.scale.setScalar(R * 0.997);
  }
  layoutFarGround();
}

/** +Z меша (шов/«север» equirect) → кадастровый север в XZ. */
function skyHorizonBasisQuat(out = _skyQ) {
  _skyUp.set(0, 1, 0);
  const yaw = Math.atan2(cadastralNorth.x, cadastralNorth.z);
  return out.setFromAxisAngle(_skyUp, yaw);
}

function orientSkyMeshToSun(mesh, sunDir, texSunU) {
  if (!mesh || !sunDir) return;
  skyHorizonBasisQuat(_skyQ);
  const sx = sunDir.dot(cadastralEast);
  const sz = sunDir.dot(cadastralNorth);
  const sunAz = Math.atan2(sx, sz);
  const texSunAz = texSunU * Math.PI * 2;
  _skyQ2.setFromAxisAngle(_skyUp.set(0, 1, 0), sunAz - texSunAz);
  _skyQ.multiply(_skyQ2);
  mesh.quaternion.copy(_skyQ);
}

function orientNightSkyDome(skyEpoch) {
  if (!skyNightMesh) return;
  const lonDeg = skyEpoch?.lon ?? 27.5;
  const lst = skyEpoch && Number.isFinite(skyEpoch.n) ? localSiderealRad(skyEpoch.n, lonDeg) : 0;
  skyHorizonBasisQuat(_skyQ);
  _skyQ2.setFromAxisAngle(_skyUp.set(0, 1, 0), SKY_NIGHT_AZ0 - (lst - SKY_NIGHT_LST0));
  _skyQ.multiply(_skyQ2);
  skyNightMesh.quaternion.copy(_skyQ);
}

function syncSkyDome(elDeg, sunAzDeg, skyEpoch, sunDir = null) {
  if (viewVariant === "topo3") {
    if (skyDomeRoot) skyDomeRoot.visible = false;
    return;
  }
  if (!skyDomeRoot) createSkyDome();
  skyDomeRoot.visible = true;

  const morning = sunAzDeg < 180;
  const w = skyPhaseWeights(elDeg, morning);

  const applyLayer = (mat, mesh, op) => {
    if (!mat || !mesh) return;
    const o = Math.max(0, Math.min(1, op));
    mat.opacity = o;
    mesh.visible = o > 0.01 && (!!mat.map || mat === skyTwilightMat);
  };
  // Плавный кроссфейд всех слоёв по весам (день гаснет, ночь светлеет одновременно).
  applyLayer(skyDayMat, skyDayMesh, w.day);
  applyLayer(skySunriseMat, skySunriseMesh, w.sunrise);
  applyLayer(skySunsetMat, skySunsetMesh, w.sunset);
  applyLayer(skyNightMat, skyNightMesh, w.night);

  // процедурный градиент поверх фото сумерек (синий→красный / синий→жёлтый)
  const twStr = Math.max(w.sunrise, w.sunset);
  paintTwilightGradient(elDeg, morning, twStr);
  applyLayer(skyTwilightMat, skyTwilightMesh, twStr * 0.35);

  // лёгкий тёплый тинт дневного неба у горизонта солнца
  const warm = skySmoothstep(16, 2, elDeg);
  if (skyDayMat) {
    if (morning) skyDayMat.color.setRGB(1, 1 - 0.08 * warm, 1 - 0.18 * warm);
    else skyDayMat.color.setRGB(1, 1 - 0.22 * warm, 1 - 0.28 * warm);
  }
  if (skyDayZenithCloud && skyDayZenithCloudMat && skyDayMat) {
    // Центр заплатки (α=1 в текстуре) остаётся абсолютно непрозрачным, пока день заметен:
    // не привязываем к w.day напрямую (иначе утром/вечером/зимой заплатка «просвечивает»).
    // Гаснет только когда день почти исчез (ночь/глубокие сумерки).
    const patchOp = skySmoothstep(0.04, 0.4, w.day);
    skyDayZenithCloudMat.opacity = patchOp;
    skyDayZenithCloudMat.color.copy(skyDayMat.color); // тот же тёплый тинт, что у купола
    // Заплатка — потомок skyDayMesh: когда купол скрыт, она не рисуется сама. Не копируем
    // skyDayMesh.visible: пока грузится текстура, он false, а sync может не повторяться.
    skyDayZenithCloud.visible = patchOp > 0.01;
  }

  if (w.night > 0.01) orientNightSkyDome(skyEpoch);
  if (w.day > 0.01) orientSkyMeshToSun(skyDayMesh, sunDir, SKY_DAY_SUN_U);
  if (w.sunrise > 0.01) orientSkyMeshToSun(skySunriseMesh, sunDir, SKY_SUNRISE_SUN_U);
  if (w.sunset > 0.01) orientSkyMeshToSun(skySunsetMesh, sunDir, SKY_SUNSET_SUN_U);
  if (twStr > 0.01) orientSkyMeshToSun(skyTwilightMesh, sunDir, 0.5);

  return w;
}

function ensureSkyDomeMetrics() {
  // контур участка (план) → центр и R ≈ 3× радиуса описанной окружности
  const plot = [
    [-18.0, 22.877],
    [32.835, 22.877],
    [39.044, -10.647],
    [-12.963, -4.345],
  ];
  let sx = 0;
  let sy = 0;
  for (const [x, y] of plot) {
    sx += x;
    sy += y;
  }
  sx /= plot.length;
  sy /= plot.length;
  const [ce, cn] = planToWorld(sx, sy);
  skyDomeCenter.set(ce, 0, cn);
  let siteR = 0;
  for (const [x, y] of plot) {
    const [e, n] = planToWorld(x, y);
    siteR = Math.max(siteR, Math.hypot(e - ce, n - cn));
  }
  skyDomeSiteR = siteR;
  skyDomeRadius = Math.max(80, siteR * 3);
  if (camera) {
    // Запас: под диском черепаха и столбы уходят на ~2R вниз.
    camera.far = Math.max(camera.far, skyDomeRadius * 4);
    camera.updateProjectionMatrix();
  }
  if (controls) {
    controls.maxDistance = skyDomeRadius * 0.92;
  }
  layoutSkyDome();
}

const DAY_CLEAR = 0xd5e2ef;
const NIGHT_CLEAR = 0x000000;
const SUNRISE_CLEAR = 0xffd89a;
const SUNSET_CLEAR = 0xff7a4a;
/** 1 с реального = 1 мин суток → за 1 мин реального проходит 1 час (×60). */
const TOUR_TIME_SCALE = 60;
/** Минуты суток 0…1440 в экскурсии (полный день/ночь); null вне тура. */
let tourClockMin = null;
/** Прокрутка времени в режиме редактирования (вне экскурсии). */
let editTimeRunning = false;
let editClockMin = null;
let editTimeSunAge = 0;
let editTimeUiAge = 0;
let editTimeSliderAge = 0;

function minutesFromTimeInput() {
  const v = Number(timeInput.value);
  return Number.isFinite(v) ? v : 540;
}

const TIME_PLAY_KEY = "house-light-time-play";

function persistTimePlay() {
  try {
    localStorage.setItem(TIME_PLAY_KEY, editTimeRunning ? "1" : "0");
  } catch {
    /* ignore */
  }
}

function setEditTimeRunning(on) {
  editTimeRunning = !!on;
  if (editTimeRunning) {
    editClockMin = minutesFromTimeInput();
    editTimeSunAge = TOUR_SUN_PERIOD;
    editTimeUiAge = 0;
    editTimeSliderAge = 0;
  } else if (editClockMin != null) {
    timeInput.value = String(Math.min(1440, Math.max(0, Math.round(editClockMin / 10) * 10)));
    editClockMin = null;
  }
  persistTimePlay();
  if (!timePlayBtn) return;
  timePlayBtn.setAttribute("aria-pressed", editTimeRunning ? "true" : "false");
  const label = editTimeRunning ? "Пауза времени" : "Запустить время";
  timePlayBtn.setAttribute("aria-label", label);
  timePlayBtn.title = label;
}

function restoreTimePlay() {
  try {
    if (localStorage.getItem(TIME_PLAY_KEY) === "1") setEditTimeRunning(true);
  } catch {
    /* ignore */
  }
}

function tickEditTime(dt) {
  if (!editTimeRunning || tourActive) return;
  if (editClockMin == null) editClockMin = minutesFromTimeInput();
  editClockMin = (editClockMin + dt * (TOUR_TIME_SCALE / 60)) % 1440;
  editTimeSunAge += dt;
  if (editTimeSunAge >= TOUR_SUN_PERIOD) {
    editTimeSunAge = 0;
    applySun(geo);
  }
  editTimeUiAge += dt;
  if (editTimeUiAge >= TOUR_CLOCK_UI_PERIOD) {
    editTimeUiAge = 0;
    const dayMin = ((editClockMin % 1440) + 1440) % 1440;
    const clockH = Math.floor(dayMin / 60) % 24;
    const clockM = Math.floor(dayMin % 60);
    clock.textContent = `${String(clockH).padStart(2, "0")}:${String(clockM).padStart(2, "0")}`;
  }
  editTimeSliderAge += dt;
  if (editTimeSliderAge >= TOUR_SLIDER_PERIOD) {
    editTimeSliderAge = 0;
    timeInput.value = String(Math.round(editClockMin));
  }
}
/** Накопитель для редкого обновления shadow-map в экскурсии. */
let tourShadowAge = 0;
/** Rebuild теней в экскурсии ~2 Гц (не вместе с каждым applySun). */
/** В туре тени обновляем реже — FPS важнее свежести карты. */
const TOUR_SHADOW_PERIOD = 1.6;
/** Пока камера почти стоит — тени реже (картинка та же: солнце/мебель не двигаются). */
const TOUR_SHADOW_IDLE_PERIOD = 3.2;
const _tourShadowCam = new THREE.Vector3();
let _tourShadowCamInit = false;
/** В туре не печём все карты в одном кадре: очередь, один источник на спокойный кадр. */
const tourShadowQueue = [];
const tourShadowAutoPrev = new Map();
const _tourShadowStep = new THREE.Vector3();
let _tourShadowStepInit = false;

function tourShadowLights() {
  const out = [];
  if (sun?.castShadow && sun.shadow) out.push(sun);
  scene.traverse((o) => {
    if (!o.isLight || o === sun || !o.castShadow || !o.shadow || !o.visible) return;
    out.push(o);
  });
  return out;
}

function holdTourShadowAuto() {
  for (const light of tourShadowLights()) {
    const sh = light.shadow;
    if (tourShadowAutoPrev.has(sh)) continue;
    tourShadowAutoPrev.set(sh, sh.autoUpdate !== false);
    sh.autoUpdate = false;
  }
}

function releaseTourShadowAuto() {
  for (const [sh, prev] of tourShadowAutoPrev) sh.autoUpdate = prev;
  tourShadowAutoPrev.clear();
  tourShadowQueue.length = 0;
  _tourShadowStepInit = false;
}

function enqueueTourShadowRefresh() {
  holdTourShadowAuto();
  tourShadowQueue.length = 0;
  for (const light of tourShadowLights()) tourShadowQueue.push(light);
}

/** Осмотр тоже не печёт все карты одним кадром: иначе смена времени и ночь клинят сцену. */
function enqueueInspectShadowRefresh() {
  if (tourActive || IS_LITE) return;
  holdTourShadowAuto();
  tourShadowQueue.length = 0;
  for (const light of tourShadowLights()) tourShadowQueue.push(light);
}

/** Взгляд или шаг в этом кадре — карту не трогаем. */
function tourMotionBusy() {
  const lookBusy = performance.now() < tourLookBurstUntil;
  let moved = false;
  if (!_tourShadowStepInit) {
    _tourShadowStep.copy(camera.position);
    _tourShadowStepInit = true;
  } else {
    moved = camera.position.distanceToSquared(_tourShadowStep) > 1e-5;
    _tourShadowStep.copy(camera.position);
  }
  return lookBusy || moved || tourBootJobs.length > 0;
}

function refreshGirlShadow(now) {
  if (!tourGirl?.root?.visible || !renderer?.shadowMap) return;
  const girl = tourGirl.root.position;
  const moved = !_girlShadowPosInit || girl.distanceToSquared(_girlShadowPos) > 0.0002;
  // На ходу карта каждый кадр: иначе тень отстаёт и остаётся на старом месте.
  if (!moved && now - _girlShadowAt < 120) return;
  _girlShadowAt = now;
  _girlShadowPos.copy(girl);
  _girlShadowPosInit = true;
  let any = false;
  if (sun?.castShadow && sun.intensity > 0.05 && sun.shadow) {
    sun.shadow.needsUpdate = true;
    any = true;
  } else {
    // Все ночные карты, куда Софи попадает: одна ближайшая оставляла чужую тень на полу.
    for (const spot of nightShadowSpots) {
      if (!spot.visible || !(spot.intensity > 0.05) || !spot.castShadow || !spot.shadow) continue;
      const reach = (spot.distance || 8) + 1.2;
      if (spot.position.distanceToSquared(girl) > reach * reach) continue;
      spot.shadow.needsUpdate = true;
      any = true;
    }
  }
  if (any) renderer.shadowMap.needsUpdate = true;
}

function pumpOneTourShadow() {
  if (!renderer?.shadowMap) return;
  if (tourActive) {
    renderer.shadowMap.needsUpdate = false;
    if (tourMotionBusy()) return;
  } else if (!tourShadowQueue.length) {
    return;
  } else {
    renderer.shadowMap.needsUpdate = false;
  }
  const light = tourShadowQueue.shift();
  if (!light?.shadow) return;
  light.shadow.autoUpdate = false;
  light.shadow.needsUpdate = true;
  renderer.shadowMap.needsUpdate = true;
  if (!tourActive && !tourShadowQueue.length) releaseTourShadowAuto();
}
/** Не писать timeInput каждый кадр — иначе DOM/лайаут «залипает». */
let tourSliderAge = 0;
const TOUR_SLIDER_PERIOD = 0.5;
/** Подпись часов — чаще слайдера, реже чем каждый кадр. */
let tourClockUiAge = 0;
const TOUR_CLOCK_UI_PERIOD = 0.1;
/** Солнце/небо в туре — не каждый кадр. */
let tourSunAge = 0;
/** Солнце в туре: реже applySun (было 0.08 → ~12 Гц + shadow rebuild = просадки на ходу). */
const TOUR_SUN_PERIOD = 0.55;
/** До этого момента (performance.now) не двигаем часы/солнце/тени — вход без «прыжка». */
let tourLightFreezeUntil = 0;
/** Стартовые минуты тура — держим, пока freeze; иначе ×60 сразу сдвигает солнце. */
let tourClockMinFrozen = null;
let _lastDaylightEl = NaN;
/** Фоновые задачи старта экскурсии (без фриза главного потока). */
const tourBootJobs = [];
function enqueueTourBoot(fn) {
  tourBootJobs.push(fn);
}
function clearTourBootJobs() {
  tourBootJobs.length = 0;
}
function pumpTourBootJobs(budgetMs = 3.5) {
  if (!tourBootJobs.length) return;
  const t0 = performance.now();
  while (tourBootJobs.length && performance.now() - t0 < budgetMs) {
    const job = tourBootJobs.shift();
    try { job(); } catch (err) { console.warn("tour boot job", err); }
  }
}

function lerpHex(a, b, t) {
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const br = (b >> 16) & 255;
  const bg = (b >> 8) & 255;
  const bb = b & 255;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

function nightFactorFromEl(el) {
  // короткий сумеречный хвост: 1 при el ≲ −4°, 0 при el ≳ 3°
  return Math.max(0, Math.min(1, (3 - el) / 7));
}

function syncNightSky(el, sunDir, moonState = null, skyEpoch = null, sunAzDeg = 180) {
  if (viewVariant === "topo3") {
    if (skyDomeRoot) skyDomeRoot.visible = false;
    moonDisk.visible = false;
    moon.intensity = 0;
    return;
  }
  const morning = sunAzDeg < 180;
  const phase = syncSkyDome(el, sunAzDeg, skyEpoch, sunDir) || skyPhaseWeights(el, morning);
  const night = phase.darkness;
  const tw = Math.max(phase.sunrise || 0, phase.sunset || 0);
  const twClear = morning ? SUNRISE_CLEAR : SUNSET_CLEAR;
  let clear = lerpHex(DAY_CLEAR, NIGHT_CLEAR, night);
  if (tw > 0.02) clear = lerpHex(clear, twClear, tw * 0.65);
  renderer.setClearColor(clear);

  // Осмотр и экскурсия — одна и та же заливка (иначе при входе в тур «прыгает» картинка).
  // Ночью ambient почти гасим: иначе участок и фасады «горят» без причины.
  const dayFill = FILL_LIGHT;
  const daySky = SKY_LIGHT;
  // Ночь: слабый ambient — чуть серее тени, без «горящего» фасада.
  fillLight.intensity = dayFill * (1 - night) + 0.028 * night;
  skyLight.intensity = daySky * (1 - night) + 0.02 * night;
  let skyCol = lerpHex(0xd5e2ef, 0x1a2438, night);
  // Сумерки: лёгкое тепло, без красной заливки интерьеров.
  if (tw > 0.02) skyCol = lerpHex(skyCol, morning ? 0xffe8c4 : 0xffd2a8, tw * 0.35);
  skyLight.color.setHex(skyCol);
  skyLight.groundColor.setHex(lerpHex(PLOT_GRASS, 0x1a1814, night));
  if (typeof syncIceDiskLighting === "function") syncIceDiskLighting(night);

  // Луна: только свет, без диска на куполе.
  moonDisk.visible = false;
  if (moonState && Number.isFinite(moonState.el)) {
    const mEl = moonState.el;
    const mAz = moonState.az;
    const frac = Math.max(0, Math.min(1, moonState.fraction ?? 0));
    const up = mEl > 0.3;
    const elev = Math.max(0, Math.sin((mEl * Math.PI) / 180));
    const lit = frac * elev;
    moon.intensity = up ? lit * (0.1 + 0.22 * night) : 0;
    if (up) {
      const azR = (mAz * Math.PI) / 180;
      const elR = (Math.max(0.5, mEl) * Math.PI) / 180;
      const mdir = new THREE.Vector3()
        .addScaledVector(cadastralEast, Math.sin(azR) * Math.cos(elR))
        .addScaledVector(cadastralNorth, Math.cos(azR) * Math.cos(elR));
      mdir.y = Math.sin(elR);
      mdir.normalize();
      moon.position.copy(skyDomeCenter).addScaledVector(mdir, 90);
      moon.target.position.copy(skyDomeCenter).setY(1);
      moon.target.updateMatrixWorld();
    }
  } else {
    moon.intensity = 0;
  }
}

const sharedGroup = new THREE.Group();
const northDriveGroup = new THREE.Group();
const northGroup = new THREE.Group();
const westGroup = new THREE.Group();
const variant2Group = new THREE.Group();
const variantBGroup = new THREE.Group();
const variantCGroup = new THREE.Group();
const variantD2Group = new THREE.Group();
const variantD3Group = new THREE.Group();
const variantD4Group = new THREE.Group();
const variantD6Group = new THREE.Group();
const variant31Group = new THREE.Group();
const variant31aGroup = new THREE.Group();
const variant31bGroup = new THREE.Group();
const variant31dGroup = new THREE.Group();
const variant31cGroup = new THREE.Group();
const tourFurnitureBucket = new THREE.Group();
tourFurnitureBucket.name = "tour-furniture-bucket";
scene.add(tourFurnitureBucket);
const topochnayaGroup = new THREE.Group();
topochnayaGroup.name = "topochnaya-v3-root";
topochnayaGroup.visible = false;
const greenhouseGroup = new THREE.Group();
const houseRig = new THREE.Group();
let v2House = null;
let v2HouseD2 = null;
let roofDims = null;
// Лампы есть для режима topo3; в остальных вариантах syncTopoStandaloneLights гасит intensity.
const topoBuilt = buildTopochnayaV3();
topochnayaGroup.add(topoBuilt.group);
scene.add(sharedGroup, northDriveGroup, variant2Group, variantBGroup, variantCGroup, variantD2Group, variantD3Group, variantD4Group, variantD6Group, variant31Group, variant31aGroup, variant31bGroup, variant31cGroup, variant31dGroup, topochnayaGroup);
variant2Group.visible = true;
variantBGroup.visible = false;
variantCGroup.visible = false;
variantD2Group.visible = false;
variantD3Group.visible = false;
variantD4Group.visible = false;
variantD6Group.visible = false;
variant31Group.visible = false;
variant31aGroup.visible = false;
variant31bGroup.visible = false;
variant31cGroup.visible = false;
variant31dGroup.visible = false;
let bucket = sharedGroup;

/** Верх диска земли (трава вне участка) = верх газона на участке (addSlab plot 0…0.02). */
const GROUND_DISK_Y = 0.02;
/** Белый низ — ниже цоколя/плит дома, чтобы снизу не просвечивало пятно. */
const GROUND_BOTTOM_Y = -0.85;
const ground = new THREE.Mesh(
  new THREE.CircleGeometry(1, 8),
  new THREE.MeshLambertMaterial({ vertexColors: true }),
);
ground.rotation.x = -Math.PI / 2;
ground.position.y = GROUND_DISK_Y;
ground.receiveShadow = true;
// Подложка уходит назад по глубине — не просвечивает сквозь тонкие стены 3.1* на скользящих углах.
ground.material.polygonOffset = true;
ground.material.polygonOffsetFactor = 4;
ground.material.polygonOffsetUnits = 4;
ground.renderOrder = -2;
ground.name = "far-ground";
scene.add(ground);

/** Бесшовная текстура льда (периодический value-noise, без градиентов и разомкнутых штрихов). */
function createIceTexture(size = 1024) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(size, size);
  const d = img.data;

  function hash2(ix, iy, seed) {
    let n = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 1274126177)) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }

  /** x,y ∈ [0,1); freq — целое → бесшовно на торе. */
  function valueNoise(x, y, freq, seed) {
    const fx = ((x % 1) + 1) % 1 * freq;
    const fy = ((y % 1) + 1) % 1 * freq;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const ux = tx * tx * (3 - 2 * tx);
    const uy = ty * ty * (3 - 2 * ty);
    const x1 = (x0 + 1) % freq;
    const y1 = (y0 + 1) % freq;
    const x0w = ((x0 % freq) + freq) % freq;
    const y0w = ((y0 % freq) + freq) % freq;
    const v00 = hash2(x0w, y0w, seed);
    const v10 = hash2(x1, y0w, seed);
    const v01 = hash2(x0w, y1, seed);
    const v11 = hash2(x1, y1, seed);
    return v00 * (1 - ux) * (1 - uy) + v10 * ux * (1 - uy) + v01 * (1 - ux) * uy + v11 * ux * uy;
  }

  function fbm(x, y, octaves, baseFreq, seed) {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    let f = baseFreq;
    for (let o = 0; o < octaves; o++) {
      sum += amp * valueNoise(x, y, f, seed + o * 131);
      norm += amp;
      amp *= 0.5;
      f *= 2;
    }
    return sum / norm;
  }

  const inv = 1 / size;
  for (let py = 0; py < size; py++) {
    const v = (py + 0.5) * inv;
    for (let px = 0; px < size; px++) {
      const u = (px + 0.5) * inv;
      // Domain warp — тоже периодический
      const wx = u + 0.12 * (fbm(u, v, 4, 4, 11) - 0.5);
      const wy = v + 0.12 * (fbm(u, v, 4, 4, 29) - 0.5);
      const frost = fbm(wx, wy, 5, 4, 47);
      const grain = fbm(u * 0.97 + 0.03, v * 0.97 + 0.02, 3, 16, 73);
      // Прожилки: |noise−0.5| → тонкие линии без разрывов на краю тайла
      const veinRaw = Math.abs(fbm(wx + 0.17, wy - 0.09, 4, 6, 101) - 0.5);
      const vein = Math.pow(1 - Math.min(1, veinRaw * 5.5), 2.4);
      const vein2Raw = Math.abs(fbm(wx - 0.21, wy + 0.13, 3, 8, 157) - 0.5);
      const vein2 = Math.pow(1 - Math.min(1, vein2Raw * 7.0), 2.8);

      const base = 0.88 + frost * 0.12 + (grain - 0.5) * 0.04;
      const sparkle = Math.max(0, frost - 0.58) * 0.4;
      let r = base * 245 + sparkle * 28 - vein * 22 - vein2 * 14;
      let g = base * 250 + sparkle * 22 - vein * 12 - vein2 * 8;
      let b = 255 - vein * 4 + sparkle * 8 + vein2 * 2;
      const i = (py * size + px) * 4;
      d[i] = Math.max(0, Math.min(255, r));
      d[i + 1] = Math.max(0, Math.min(255, g));
      d[i + 2] = Math.max(0, Math.min(255, b));
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy?.() || 4);
  tex.needsUpdate = true;
  return tex;
}

const iceDiskTex = createIceTexture(1024);
const iceDiskNightHint = 0x6e8498; // ночь: приглушённый лёд, не почти-чёрный

function makeIceDiskMaterial(side = THREE.FrontSide, opts = {}) {
  return new THREE.MeshStandardMaterial({
    map: iceDiskTex,
    color: 0xf2f9fd,
    roughness: 0.38,
    metalness: 0.12,
    envMapIntensity: 0.55,
    side,
    depthWrite: true,
    polygonOffset: !!opts.polygonOffset,
    polygonOffsetFactor: opts.polygonOffsetFactor || 0,
    polygonOffsetUnits: opts.polygonOffsetUnits || 0,
  });
}

const groundIceBottomMat = makeIceDiskMaterial(THREE.FrontSide);
const groundIceRimMat = makeIceDiskMaterial(THREE.DoubleSide, {
  polygonOffset: true,
  polygonOffsetFactor: 2,
  polygonOffsetUnits: 2,
});
const groundIceEdgeMat = makeIceDiskMaterial(THREE.DoubleSide, {
  polygonOffset: true,
  polygonOffsetFactor: -2,
  polygonOffsetUnits: -2,
});
const iceDiskMats = [groundIceBottomMat, groundIceRimMat, groundIceEdgeMat];

let underDiskFogReady = false;

/** Днём низ в тени (нормаль вниз) — подсветить; ночью приглушить без яркого свечения. */
function syncIceDiskLighting(night = 0) {
  const n = Math.max(0, Math.min(1, night));
  const day = new THREE.Color(0xf4fafd);
  const dark = new THREE.Color(iceDiskNightHint);
  const col = day.clone().lerp(dark, n * 0.58);
  const dayFill = 1 - n;
  for (const mat of iceDiskMats) {
    mat.color.copy(col);
    mat.roughness = 0.34 + n * 0.22;
    mat.metalness = 0.12 * (1 - n * 0.4);
    mat.envMapIntensity = 0.55 * (1 - n * 0.45);
  }
  // Низ и юбка почти не получают солнце — мягкая заливка; кайма сверху — почти без.
  groundIceBottomMat.emissive.setHex(0xd8eaf6);
  groundIceBottomMat.emissiveIntensity = 0.55 * dayFill + 0.1 * n;
  groundIceRimMat.emissive.setHex(0xc8deee);
  groundIceRimMat.emissiveIntensity = 0.38 * dayFill + 0.09 * n;
  groundIceEdgeMat.emissive.setHex(0x243848);
  groundIceEdgeMat.emissiveIntensity = 0.06 * n;
  for (const mat of iceDiskMats) mat.needsUpdate = true;
  if (underDiskFogReady) {
    underDiskFogMat.color.copy(day.clone().lerp(dark, n * 0.5));
  }
}

/** Низ диска: лёд, непрозрачный при взгляде снизу. */
const groundBottom = new THREE.Mesh(
  new THREE.CircleGeometry(1, 8),
  groundIceBottomMat,
);
groundBottom.rotation.x = Math.PI / 2; // нормаль вниз
groundBottom.position.y = GROUND_BOTTOM_Y;
groundBottom.receiveShadow = false;
groundBottom.castShadow = false;
groundBottom.frustumCulled = false;
groundBottom.renderOrder = -3;
groundBottom.name = "far-ground-bottom";
scene.add(groundBottom);

/** Юбка/кромка льда — только под плоскостью травы. */
const groundRim = new THREE.Mesh(
  new THREE.CylinderGeometry(1, 1, 1, 64, 1, true),
  groundIceRimMat,
);
groundRim.receiveShadow = false;
groundRim.castShadow = false;
groundRim.frustumCulled = false;
groundRim.renderOrder = -2;
groundRim.name = "far-ground-rim";
scene.add(groundRim);

/** Ледяная полоса сверху: широкое Ring. */
const groundEdge = new THREE.Mesh(
  new THREE.RingGeometry(0.9, 1, 64),
  groundIceEdgeMat,
);
groundEdge.rotation.x = -Math.PI / 2;
groundEdge.position.y = GROUND_DISK_Y + 0.004;
groundEdge.receiveShadow = true;
groundEdge.castShadow = false;
groundEdge.frustumCulled = false;
groundEdge.renderOrder = -1;
groundEdge.name = "far-ground-edge";
scene.add(groundEdge);

/**
 * Туман только внутри толщины диска (вид сверху/трава не трогаем).
 * Сфера у камеры: near иначе пробивает полость и видны низ стен/обрывки.
 */
const underDiskFogMat = new THREE.MeshBasicMaterial({
  color: 0xeef6fb,
  side: THREE.BackSide,
  // transparent + огромный renderOrder: рисуется последним, поверх стекла/подписей/неба.
  transparent: true,
  opacity: 1,
  depthTest: false,
  depthWrite: false,
  fog: false,
  toneMapped: false,
});
const underDiskFog = new THREE.Mesh(
  new THREE.SphereGeometry(8, 20, 14),
  underDiskFogMat,
);
underDiskFog.frustumCulled = false;
underDiskFog.renderOrder = 1e6;
underDiskFog.visible = false;
underDiskFog.name = "under-disk-fog";
scene.add(underDiskFog);
underDiskFogReady = true;

/** Луч вниз стартует с этой высоты: выше — полы, плитка, плиты, трава уже не могут быть над камерой. */
const DISK_FOG_RAY_TOP = 1.05;
const _fogRaycaster = new THREE.Raycaster();
const _fogRayOrigin = new THREE.Vector3();
const _fogRayDown = new THREE.Vector3(0, -1, 0);
const _fogViewDir = new THREE.Vector3();
const _fogNormal = new THREE.Vector3();
const _fogNormalMat = new THREE.Matrix3();
const _fogHits = [];
let underDiskFogOn = false;

/** Корни, на которых лежат «верхние грани»: трава, кайма, дом, плитка, плиты, цоколь. */
function diskFogRayRoots() {
  return [
    ground, groundEdge, sharedGroup, northDriveGroup,
    variant2Group, variantBGroup, variantCGroup,
    variantD2Group, variantD3Group, variantD4Group, variantD6Group,
    variant31Group, variant31aGroup, variant31bGroup, variant31cGroup, variant31dGroup,
    topochnayaGroup,
  ];
}

function diskFogRaycastTree(obj, raycaster, out) {
  if (!obj || !obj.visible) return;
  if (obj.isMesh && obj.name !== "under-disk-fog" && obj.material) {
    obj.raycast(raycaster, out);
  }
  const ch = obj.children;
  for (let i = 0; i < ch.length; i++) diskFogRaycastTree(ch[i], raycaster, out);
}

/**
 * Камера ниже какой-либо горизонтальной грани (трава, плитка, пол, плита, цоколь)?
 * Луч идёт СВЕРХУ вниз, поэтому односторонние грани (видимые только сверху) тоже ловятся.
 * margin — запас на near-плоскость: поверхность пропадает раньше, чем камера её пересекла.
 */
function cameraUnderSurface(camY, margin) {
  const reachY = camY - margin;
  if (reachY >= DISK_FOG_RAY_TOP) return false;
  _fogRayOrigin.set(camera.position.x, DISK_FOG_RAY_TOP, camera.position.z);
  _fogRaycaster.set(_fogRayOrigin, _fogRayDown);
  _fogRaycaster.near = 0;
  _fogRaycaster.far = DISK_FOG_RAY_TOP - reachY;
  _fogHits.length = 0;
  for (const root of diskFogRayRoots()) diskFogRaycastTree(root, _fogRaycaster, _fogHits);
  for (const hit of _fogHits) {
    const face = hit.face;
    if (!face || !hit.object) continue;
    _fogNormalMat.getNormalMatrix(hit.object.matrixWorld);
    _fogNormal.copy(face.normal).applyMatrix3(_fogNormalMat).normalize();
    // Только горизонтальные грани; вертикальные стены не считаем.
    if (Math.abs(_fogNormal.y) > 0.35) {
      _fogHits.length = 0;
      return true;
    }
  }
  _fogHits.length = 0;
  return false;
}

/**
 * Погружение: пока камера выше верхних граней — обычная сцена. Как только она
 * уходит ниже травы/плитки/пола — сплошной туман без просвета. Ниже дна диска
 * (с запасом на near) туман сразу пропадает: вид на нижнюю сторону диска.
 */
function syncUnderDiskFog() {
  // В туре не включать: цвет тумана ≈ clear/body → «пропали трава и дом».
  if (tourActive) {
    underDiskFogOn = false;
    underDiskFog.visible = false;
    return;
  }
  const y = camera.position.y;
  const near = camera.near || 0.35;
  camera.getWorldDirection(_fogViewDir);
  // Взгляд вниз — поверхность режется near сильнее, чем при горизонтальном взгляде.
  const down = Math.max(0, -_fogViewDir.y);
  const hold = underDiskFogOn ? 0.08 : 0; // гистерезис против мерцания у границы
  const margin = near * (0.3 + 0.75 * down) + 0.02 + hold;

  const exitY = GROUND_BOTTOM_Y - near * 1.15 - (underDiskFogOn ? 0.0 : 0.05);
  let inside = false;
  if (y > exitY) {
    // Всё ниже верхней грани травы — туман в любом случае (трава везде под камерой).
    inside = y < GROUND_DISK_Y + margin || cameraUnderSurface(y, margin);
  }
  underDiskFogOn = inside;
  underDiskFog.visible = inside;
  if (inside) underDiskFog.position.copy(camera.position);
}

/**
 * Оптимизация: ниже диска — только низ/черепаха/столбы;
 * выше — дом, небо, участок; подземелье не рисуем.
 */
let diskWorldSide = "above"; // 'above' | 'below'
let spaceTurtleApi = null;
const UNDER_DISK_CLEAR = 0x05080f;

function aboveWorldRoots() {
  return [
    sharedGroup, northDriveGroup,
    variant2Group, variantBGroup, variantCGroup,
    variantD2Group, variantD3Group, variantD4Group, variantD6Group,
    variant31Group, variant31aGroup, variant31bGroup, variant31cGroup, variant31dGroup,
    topochnayaGroup, greenhouseGroup,
    tourFurnitureBucket, // иначе под диском дом скрыт, а мебель «летает» на чёрном
    ground, groundEdge,
  ];
}

/**
 * Видимость «верхнего» мира с учётом режима под диском.
 * Если сейчас below — пишем в _diskVisSaved и оставляем hidden; иначе обычный visible.
 * Иначе setVariant/расстановка затирают флаги, а syncDiskWorldLayers потом
 * восстанавливает устаревший save → дом+трава пропадают до выхода камеры вверх.
 */
function setAboveRootVisible(root, visible) {
  if (!root) return;
  // Только реальный режим below. Не смотреть на хвост _diskVisSaved —
  // иначе setVariant прячет дом+траву, пока syncDiskWorldLayers не «вынырнет».
  if (diskWorldSide === "below") {
    root.userData._diskVisSaved = !!visible;
    root.visible = false;
    return;
  }
  delete root.userData._diskVisSaved;
  root.visible = !!visible;
}

function syncDiskWorldLayers() {
  const y = camera.position.y;
  // Вход: внутри толщины, ближе ко дну (−0.85), не сразу под травой (0.02).
  // Слишком ранний вход (y≈0) прятал дом при низком орбите → мебель на чёрном.
  // Слишком поздний (ниже дна) — дом виден снизу до появления льда.
  const enterY = GROUND_BOTTOM_Y + 0.18; // ≈ −0.67
  const exitY = GROUND_DISK_Y + 0.28;
  // В туре не уходим «под диск»: влёт с орбиты (ENTRY_VMAX) на кадр пробивает
  // enterY → дом hidden + clear чёрный («всё темнеет»), потом выныр и applySun.
  if (diskWorldSide === "above" && y < enterY && !tourActive) diskWorldSide = "below";
  else if (diskWorldSide === "below" && (y > exitY || tourActive)) diskWorldSide = "above";

  const below = diskWorldSide === "below";
  for (const root of aboveWorldRoots()) {
    if (!root) continue;
    if (below) {
      if (root.userData._diskVisSaved == null) root.userData._diskVisSaved = root.visible;
      root.visible = false;
    } else if (root.userData._diskVisSaved != null) {
      root.visible = root.userData._diskVisSaved;
      delete root.userData._diskVisSaved;
    }
  }
  if (skyDomeRoot) {
    if (below) {
      if (skyDomeRoot.userData._diskVisSaved == null) {
        skyDomeRoot.userData._diskVisSaved = skyDomeRoot.visible;
      }
      skyDomeRoot.visible = false;
    } else if (skyDomeRoot.userData._diskVisSaved != null) {
      skyDomeRoot.visible = skyDomeRoot.userData._diskVisSaved;
      delete skyDomeRoot.userData._diskVisSaved;
    }
  }
  // Низ диска виден снизу; сверху достаточно травы/кайма.
  groundBottom.visible = below;
  groundRim.visible = true;
  if (spaceTurtleApi) {
    if (below) spaceTurtleApi.ensureLoaded?.().catch?.(() => {});
    spaceTurtleApi.setVisible(below);
  }

  const ghost = scene.getObjectByName("tour-furniture-ghost");
  if (ghost && below) ghost.visible = false;

  if (below) {
    renderer.setClearColor(UNDER_DISK_CLEAR);
  } else if (syncDiskWorldLayers._wasBelow) {
    // Вернуть небо/солнце после выхода из-под диска.
    // В туре не зовём applySun — ложный below на влёте давал «темнеет → опять ок».
    if (!tourActive) applySun(geo);
    else renderer.setClearColor(typeof sunElevation === "number" && sunElevation > 0.4 ? DAY_CLEAR : NIGHT_CLEAR);
  }
  syncDiskWorldLayers._wasBelow = below;
}

syncIceDiskLighting(0);

/** Круг до края купола: трава → светлая кайма; белый обод — отдельным широким кольцом. */
function layoutFarGround() {
  const R = Math.max(20, skyDomeRadius * 0.998);
  // 5–10 м ширины: на горизонте полоска сплошная, не «пунктир».
  const whiteW = Math.min(10, Math.max(5, R * 0.04));
  const grassR = Math.max(2, R - whiteW);
  const solidR = Math.min(grassR * 0.85, Math.max(8, skyDomeSiteR * 1.02));
  const geo = new THREE.CircleGeometry(grassR, 256);
  const pos = geo.attributes.position;
  const cols = new Float32Array(pos.count * 3);
  const c0 = new THREE.Color(PLOT_GRASS);
  const c1 = new THREE.Color(GROUND_RIM_GREEN);
  const tmp = new THREE.Color();
  const span = Math.max(1e-3, grassR - solidR);
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getY(i));
    let t = r <= solidR ? 0 : Math.min(1, (r - solidR) / span);
    t = t * t * (3 - 2 * t);
    tmp.copy(c0).lerp(c1, t);
    cols[i * 3] = tmp.r;
    cols[i * 3 + 1] = tmp.g;
    cols[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(cols, 3));
  if (ground.geometry) ground.geometry.dispose();
  ground.geometry = geo;
  ground.position.set(skyDomeCenter.x, GROUND_DISK_Y, skyDomeCenter.z);

  if (groundEdge.geometry) groundEdge.geometry.dispose();
  groundEdge.geometry = new THREE.RingGeometry(grassR, R, 384, 4);
  groundEdge.position.set(skyDomeCenter.x, GROUND_DISK_Y + 0.004, skyDomeCenter.z);

  if (groundBottom.geometry) groundBottom.geometry.dispose();
  groundBottom.geometry = new THREE.CircleGeometry(Math.max(1, R * 0.997), 256);
  groundBottom.position.set(skyDomeCenter.x, GROUND_BOTTOM_Y, skyDomeCenter.z);

  if (groundRim.geometry) groundRim.geometry.dispose();
  const rimTop = GROUND_DISK_Y - 0.03;
  const rimBot = GROUND_BOTTOM_Y;
  const rimR = Math.max(1, R * 0.998);
  const rimH = Math.max(0.05, rimTop - rimBot);
  groundRim.geometry = new THREE.CylinderGeometry(rimR, rimR, rimH, 384, 1, true);
  groundRim.position.set(skyDomeCenter.x, (rimTop + rimBot) * 0.5, skyDomeCenter.z);

  // Крупный тайл (~35–45 м), бесшовный — без сетки квадратов.
  const iceRepeat = Math.max(2, Math.round(R / 40));
  iceDiskTex.repeat.set(iceRepeat, iceRepeat);
  iceDiskTex.needsUpdate = true;
}

function pushTri(pos, a, b, c) {
  pos.push(...a, ...b, ...c);
}

function geometryFromTriangles(tris, weld = false) {
  // Сначала плоские нормали по треугольникам; weld склеивает только одинаковые pos+normal —
  // скат одного тона без фасетов, конёк без градиента (нормали разных скатов не сливаются).
  const pos = [];
  for (const [a, b, c] of tris) pushTri(pos, a, b, c);
  let geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geom.computeVertexNormals();
  if (!weld) return geom;
  const nAttr = geom.getAttribute("normal");
  for (let i = 0; i < nAttr.count; i++) {
    nAttr.setXYZ(
      i,
      Math.round(nAttr.getX(i) * 1e3) / 1e3,
      Math.round(nAttr.getY(i) * 1e3) / 1e3,
      Math.round(nAttr.getZ(i) * 1e3) / 1e3
    );
  }
  nAttr.needsUpdate = true;
  geom = mergeVertices(geom, 1e-3);
  return geom;
}

function solidFromTris(tris, y0, y1) {
  const pos = [];
  for (const tri of tris) {
    const top = tri.map(([x, , z]) => [x, y1, z]);
    const bot = tri.map(([x, , z]) => [x, y0, z]);
    pushTri(pos, top[0], top[1], top[2]);
    pushTri(pos, bot[0], bot[2], bot[1]);
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      pushTri(pos, bot[i], bot[j], top[j]);
      pushTri(pos, bot[i], top[j], top[i]);
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geom.computeVertexNormals();
  return geom;
}

function prismGeometry(parts) {
  const pos = [];
  for (const part of parts) {
    const ring = part.ring.map(([x, , z]) => [x, z]);
    const y0 = part.y0;
    const y1 = part.y1;
    const v = [];
    for (const y of [y0, y1]) {
      for (const [x, z] of ring) v.push([x, y, z]);
    }
    const faces = [
      [0, 1, 2], [0, 2, 3],
      [4, 6, 5], [4, 7, 6],
      [0, 4, 5], [0, 5, 1],
      [1, 5, 6], [1, 6, 2],
      [2, 6, 7], [2, 7, 3],
      [3, 7, 4], [3, 4, 0],
    ];
    for (const [i, j, k] of faces) pushTri(pos, v[i], v[j], v[k]);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geom.computeVertexNormals();
  return geom;
}

function skirtGeometry(bottom, top) {
  const pos = [];
  const n = bottom.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    pushTri(pos, bottom[i], bottom[j], top[j]);
    pushTri(pos, bottom[i], top[j], top[i]);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geom.computeVertexNormals();
  return geom;
}

let finishRole = null;
let sectionHeight = null;

function stampSection(mesh, geom) {
  if (sectionHeight == null || !mesh || mesh.userData.roof) return;
  const role = mesh.userData.finish;
  if (role === "roof" || role === "gutter" || role === "plinth" || role === "base") return;
  if (!geom.boundingBox) geom.computeBoundingBox();
  const box = geom.boundingBox;
  if (!box) return;
  mesh.updateWorldMatrix(true, false);
  const world = box.clone().applyMatrix4(mesh.matrixWorld);
  if (world.max.y <= sectionHeight * 0.5 + 0.02) return;
  mesh.userData.section = sectionHeight;
}

function stampOverlay(mesh) {
  if (!mesh) return;
  mesh.userData.overlay = true;
  mesh.userData.exteriorNoRoomLit = true;
  mesh.layers.set(0);
  mesh.userData.baseColor = mesh.material.color.getHex();
  if (sectionHeight != null) mesh.userData.section = sectionHeight;
  if (mesh.material) {
    mesh.material.depthWrite = true;
    mesh.material.transparent = false;
    // Без отрицательного PO: иначе панели пробивают скат при орбите. От стены — геометрический proud.
    mesh.material.polygonOffset = false;
    const hex = mesh.userData.baseColor;
    const wrightBand = hex === 0xfaf6ee;
    mesh.renderOrder = wrightBand ? 4 : 2;
  }
}

function withFinish(role, fn) {
  const prev = finishRole;
  finishRole = role;
  try {
    return fn();
  } finally {
    finishRole = prev;
  }
}

let canopyStamp = false;

function withCanopy(fn) {
  const prev = canopyStamp;
  canopyStamp = true;
  try {
    return fn();
  } finally {
    canopyStamp = prev;
  }
}

function stampCanopy(mesh) {
  if (!mesh || !canopyStamp) return mesh;
  mesh.userData.canopy = true;
  return mesh;
}

function sealRoofMaterial(mat) {
  if (!mat) return;
  mat.transparent = false;
  mat.opacity = 1;
  mat.depthWrite = true;
  mat.depthTest = true;
  // Нормали уже по скатам (mergeVertices) — без flatShading и без ряби по треугольникам.
  mat.flatShading = false;
  mat.side = THREE.DoubleSide;
  // PO на кровле запрещён: bias зависит от наклона грани → «куски» и мерцание при орбите.
  mat.polygonOffset = false;
  if (mat.emissive) mat.emissive.setHex(0x000000);
  mat.needsUpdate = true;
}

function asRoof(mesh) {
  if (!mesh) return mesh;
  mesh.userData.roof = true;
  // Кровля навеса: и «Крыша», и «Навес» — прячется, если выключен любой из них.
  if (canopyStamp) mesh.userData.canopy = true;
  // Без теней на скате — иначе PCF даёт пятнистую «окраску».
  mesh.receiveShadow = false;
  if (mesh.material) {
    sealRoofMaterial(mesh.material);
    mesh.renderOrder = Math.max(mesh.renderOrder || 0, 6);
  }
  registerTourHitMesh(mesh);
  if (mesh.userData.finish === "door") registerTourDoorLeaf(mesh);
  return mesh;
}

function asCanopy(mesh) {
  if (!mesh) return mesh;
  mesh.userData.canopy = true;
  return mesh;
}

function addMesh(geom, color, cast = true) {
  const mesh = new THREE.Mesh(
    geom,
    new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide })
  );
  mesh.castShadow = !!cast;
  mesh.receiveShadow = true;
  if (finishRole) {
    mesh.userData.finish = finishRole;
    mesh.userData.baseColor = mesh.material.color.getHex();
    if (finishRole === "wall" && (bucket === variant31Group || bucket === variant31aGroup || bucket === variant31bGroup || bucket === variant31cGroup || bucket === variant31dGroup)) {
      mesh.userData.finishTop = 6.5;
      // Без отрицательного PO — иначе стены пробивают скат при орбите.
      mesh.material.polygonOffset = false;
      // DoubleSide — глубина закрывает плафоны с улицы.
      // Не в ROOM_LIT_LAYER: иначе наружная грань восточной стены светится «снаружи».
      mesh.material.side = THREE.DoubleSide;
      mesh.layers.set(0);
      mesh.userData.exteriorNoRoomLit = true;
    }
    if (finishRole === "roof" || finishRole === "soffit") {
      sealRoofMaterial(mesh.material);
      mesh.receiveShadow = false;
      mesh.renderOrder = Math.max(mesh.renderOrder || 0, 6);
      mesh.userData.exteriorNoRoomLit = true;
      mesh.layers.disable(1);
    }
  }
  if (canopyStamp) mesh.userData.canopy = true;
  bucket.add(mesh);
  stampSection(mesh, geom);
  if (
    finishRole === "wall"
    || finishRole === "frame"
    || finishRole === "roof"
    || finishRole === "soffit"
  ) {
    registerTourHitMesh(mesh);
  }
  if (finishRole === "door" && mesh.userData.roof) registerTourDoorLeaf(mesh);
  return mesh;
}

function addBeam(a, b, size, color, cast = true) {
  const ax = new THREE.Vector3(a[0], a[1], a[2]);
  const bx = new THREE.Vector3(b[0], b[1], b[2]);
  const dir = bx.clone().sub(ax);
  if (dir.lengthSq() < 1e-8) return null;
  dir.normalize();
  const helper = Math.abs(dir.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const n1 = new THREE.Vector3().crossVectors(dir, helper).normalize();
  const n2 = new THREE.Vector3().crossVectors(dir, n1).normalize();
  const h = size / 2;
  const corner = (p, s1, s2) => [
    p.x + (n1.x * s1 + n2.x * s2) * h,
    p.y + (n1.y * s1 + n2.y * s2) * h,
    p.z + (n1.z * s1 + n2.z * s2) * h,
  ];
  const signs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const A = signs.map(([s1, s2]) => corner(ax, s1, s2));
  const B = signs.map(([s1, s2]) => corner(bx, s1, s2));
  const tris = [];
  const q = (p, r, s, t) => tris.push([p, r, s], [p, s, t]);
  q(A[0], A[1], A[2], A[3]);
  q(B[0], B[2], B[1], B[3]);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    q(A[i], B[i], B[j], A[j]);
  }
  return addMesh(geometryFromTriangles(tris), color, cast);
}

/** Дни от J2000.0 (UTC), час Минск = UTC+3. */
function daysSinceJ2000(year, month, day, hour, minute) {
  const totalSec = (Number(hour) || 0) * 3600 + (Number(minute) || 0) * 60;
  const h = Math.floor(totalSec / 3600) % 24;
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const utc = Date.UTC(year, month - 1, day, h, m, s) - 3 * 3600 * 1000;
  return utc / 86400000 + 2440587.5 - 2451545.0;
}

function wrap360(x) {
  let t = x % 360;
  if (t < 0) t += 360;
  return t;
}

function equatorialToAzEl(ra, dec, n, lat, lon) {
  const rad = Math.PI / 180;
  let gmst = (280.46061837 + 360.98564736629 * n) % 360;
  if (gmst < 0) gmst += 360;
  const ha = gmst * rad + lon * rad - ra;
  const latR = lat * rad;
  const sinEl = Math.sin(latR) * Math.sin(dec) + Math.cos(latR) * Math.cos(dec) * Math.cos(ha);
  const el = Math.asin(Math.max(-1, Math.min(1, sinEl)));
  const cosAz = (Math.sin(dec) - Math.sin(el) * Math.sin(latR)) / (Math.cos(el) * Math.cos(latR) + 1e-12);
  let az = Math.acos(Math.max(-1, Math.min(1, cosAz)));
  if (Math.sin(ha) > 0) az = Math.PI * 2 - az;
  let azDeg = (az * 180) / Math.PI;
  azDeg = ((azDeg % 360) + 360) % 360;
  return { az: azDeg, el: (el * 180) / Math.PI };
}

/** hour/minute могут быть дробными (плавное солнце в экскурсии ×30). */
function sunPosition(year, month, day, hour, minute, lat, lon) {
  const n = daysSinceJ2000(year, month, day, hour, minute);
  const rad = Math.PI / 180;
  const g = wrap360(357.528 + 0.9856003 * n) * rad;
  let lam = wrap360(280.460 + 0.9856474 * n) * rad;
  lam += rad * (1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g));
  const eps = (23.439 - 0.0000004 * n) * rad;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  return equatorialToAzEl(ra, dec, n, lat, lon);
}

/** Луна: az/el + фаза (доля освещённости, угол лимба). Низкая точность Meeus, для визуализации. */
function moonPosition(year, month, day, hour, minute, lat, lon) {
  const n = daysSinceJ2000(year, month, day, hour, minute);
  const rad = Math.PI / 180;
  const L = wrap360(218.316 + 13.176396 * n) * rad;
  const M = wrap360(134.963 + 13.064993 * n) * rad;
  const F = wrap360(93.272 + 13.229350 * n) * rad;
  const lonE = L + 6.289 * rad * Math.sin(M);
  const latE = 5.128 * rad * Math.sin(F);
  const dist = 385001 - 20905 * Math.cos(M); // км
  const eps = (23.439 - 0.0000004 * n) * rad;
  const cosEps = Math.cos(eps);
  const sinEps = Math.sin(eps);
  const ra = Math.atan2(
    Math.sin(lonE) * cosEps - Math.tan(latE) * sinEps,
    Math.cos(lonE),
  );
  const dec = Math.asin(
    Math.sin(latE) * cosEps + Math.cos(latE) * sinEps * Math.sin(lonE),
  );
  const { az, el } = equatorialToAzEl(ra, dec, n, lat, lon);

  // Солнце (эклиптика) для фазы
  const g = wrap360(357.528 + 0.9856003 * n) * rad;
  let sLam = wrap360(280.460 + 0.9856474 * n) * rad;
  sLam += rad * (1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g));
  const sRa = Math.atan2(Math.cos(eps) * Math.sin(sLam), Math.cos(sLam));
  const sDec = Math.asin(Math.sin(eps) * Math.sin(sLam));
  const phi = Math.acos(
    Math.max(
      -1,
      Math.min(
        1,
        Math.sin(sDec) * Math.sin(dec)
          + Math.cos(sDec) * Math.cos(dec) * Math.cos(sRa - ra),
      ),
    ),
  );
  const sdist = 149598000;
  const inc = Math.atan2(sdist * Math.sin(phi), dist - sdist * Math.cos(phi));
  const angle = Math.atan2(
    Math.cos(sDec) * Math.sin(sRa - ra),
    Math.sin(sDec) * Math.cos(dec)
      - Math.cos(sDec) * Math.sin(dec) * Math.cos(sRa - ra),
  );
  const fraction = (1 + Math.cos(inc)) / 2;
  const phase = 0.5 + (0.5 * inc * (angle < 0 ? -1 : 1)) / Math.PI;
  return { az, el, fraction, phase, angle, waxing: angle < 0 };
}

function moonPhaseNameRu(phase) {
  const p = ((phase % 1) + 1) % 1;
  if (p < 0.03 || p >= 0.97) return "новолуние";
  if (p < 0.22) return "растущий серп";
  if (p < 0.28) return "первая четверть";
  if (p < 0.47) return "растущая";
  if (p < 0.53) return "полнолуние";
  if (p < 0.72) return "убывающая";
  if (p < 0.78) return "последняя четверть";
  return "старый серп";
}

/** Реалистичный диск: сфера + терминатор по фазе (CanvasTexture). */
function paintMoonPhaseDisk(fraction, limbAngle) {
  const key = `${fraction.toFixed(3)}:${limbAngle.toFixed(2)}`;
  if (key === moonPhasePaintKey) return;
  moonPhasePaintKey = key;
  const s = MOON_TEX_SIZE;
  const ctx = moonPhaseCtx;
  const img = ctx.createImageData(s, s);
  const data = img.data;
  const iPhase = Math.acos(Math.max(-1, Math.min(1, 2 * fraction - 1)));
  const ca = Math.cos(limbAngle);
  const sa = Math.sin(limbAngle);
  // Свет: i=0 полнолуние (к камере), i=π новолуние
  let lx = Math.sin(iPhase);
  let ly = 0;
  let lz = Math.cos(iPhase);
  const rx = lx * ca - ly * sa;
  const ry = lx * sa + ly * ca;
  lx = rx;
  ly = ry;
  const r = (s - 2) * 0.5;
  const cx = s * 0.5;
  const cy = s * 0.5;
  for (let py = 0; py < s; py++) {
    for (let px = 0; px < s; px++) {
      const o = (py * s + px) * 4;
      const nx = (px - cx) / r;
      const ny = (cy - py) / r;
      const rr = nx * nx + ny * ny;
      if (rr > 1) {
        data[o + 3] = 0;
        continue;
      }
      const nz = Math.sqrt(Math.max(0, 1 - rr));
      // лёгкий рельеф «морей»
      const mare = 0.82 + 0.18 * Math.sin(nx * 7.1 + ny * 3.3) * Math.sin(nx * 2.4 - ny * 5.1);
      const ndotl = nx * lx + ny * ly + nz * lz;
      const lit = Math.max(0, ndotl);
      // пепельный свет на тёмной стороне
      const amb = 0.07 + 0.04 * nz;
      const shade = amb + (1 - amb) * Math.pow(lit, 0.92);
      const baseR = 220 * mare;
      const baseG = 214 * mare;
      const baseB = 198 * mare;
      data[o] = Math.round(baseR * shade);
      data[o + 1] = Math.round(baseG * shade);
      data[o + 2] = Math.round(baseB * shade);
      const edge = Math.max(0, Math.min(1, (1 - Math.sqrt(rr)) * r * 0.35));
      data[o + 3] = Math.round(255 * Math.min(1, edge + 0.85));
    }
  }
  ctx.putImageData(img, 0, 0);
  moonPhaseTex.needsUpdate = true;
}

let sunElevation = 24;
let _heldLightCompile = null;

function nightLightSetOn(el) {
  return Math.max(0, Math.min(1, (4 - el) / 8)) > NIGHT_SET_K;
}

/** 0 у горизонта, 1 к полуденной высоте (~36°). Ниже горизонта тень не рисуем. */
function sunShadowStrength(el) {
  if (!(el > 0)) return 0;
  const t = Math.min(1, el / 36);
  const s = t * t * (3 - 2 * t);
  return 0.2 + 0.8 * s;
}

let _sunInfoAge = 0;
let _lastSunInfoKey = "";

function applySun(geo) {
  const [year, month, day] = dateInput.value.split("-").map(Number);
  const minutes = tourClockMin != null
    ? tourClockMin
    : (editTimeRunning && editClockMin != null ? editClockMin : Number(timeInput.value));
  const dayMin = ((minutes % 1440) + 1440) % 1440;
  // дробные минуты → непрерывный азимут/высота (не рывки раз в сим-минуту)
  const hour = dayMin / 60;
  const minute = 0;
  // В экскурсии / авто-времени часы пишет frame() с троттлингом.
  if (!tourActive && !editTimeRunning) {
    if (Number(timeInput.value) >= 1440 && tourClockMin == null) {
      clock.textContent = "24:00";
    } else {
      const clockH = Math.floor(dayMin / 60) % 24;
      const clockM = Math.floor(dayMin % 60);
      clock.textContent = `${String(clockH).padStart(2, "0")}:${String(clockM).padStart(2, "0")}`;
    }
  }
  const skyN = daysSinceJ2000(year, month, day, hour, minute);
  const { az, el } = sunPosition(year, month, day, hour, minute, geo.lat, geo.lon);
  const moonState = moonPosition(year, month, day, hour, minute, geo.lat, geo.lon);
  const prevEl = sunElevation;
  sunElevation = el;
  if (_prewarmDisplayEl != null && !_heldLightCompile) _prewarmDisplayEl = el;
  const azR = (az * Math.PI) / 180;
  const elR = (el * Math.PI) / 180;
  const up = Math.sin(elR);
  const horiz = Math.cos(elR);
  // Север и восток — как стрелка «С» на листе, не оси мира.
  const dir = new THREE.Vector3()
    .addScaledVector(cadastralEast, Math.sin(azR) * horiz)
    .addScaledVector(cadastralNorth, Math.cos(azR) * horiz);
  dir.y = up;
  sun.target.position.copy(SUN_SHADOW_FOCUS);
  sun.position.copy(SUN_SHADOW_FOCUS).addScaledVector(dir, 90);
  sun.target.updateMatrixWorld();
  // Солнце сдвинулось — тени. В туре не здесь: applySun редкий, а rebuild
  // делает frame() по TOUR_SHADOW_PERIOD (иначе двойной hit и рывки FPS).
  if (!_shadowSunPos || _shadowSunPos.distanceToSquared(sun.position) > 0.0025) {
    _shadowSunPos = (_shadowSunPos || new THREE.Vector3()).copy(sun.position);
    if (!tourActive) enqueueInspectShadowRefresh();
  }
  const above = el > -0.8;
  const morning = az < 180;
  // Закат/рассвет: свет теплее и слабее; ночью — 0
  const elevFactor = Math.max(0, Math.min(1, (el + 1.5) / 10));
  sun.intensity = above ? (morning ? 3.8 : 4.2) * Math.max(0.12, elevFactor) : 0;
  // Полдень — густая тень, рассвет и закат — бледная. Ночью карта не затемняет.
  sun.shadow.intensity = sunShadowStrength(el);
  if (el > 18) {
    sun.color.setHex(0xfff5e6);
  } else if (morning) {
    // восход: мягко желтеет (без оранжево-красной заливки стен)
    sun.color.setHex(el > 8 ? 0xffefd2 : el > 2 ? 0xffe2b0 : 0xffd59a);
  } else {
    // закат: тёплый, но не красный — иначе интерьер «горит»
    sun.color.setHex(el > 8 ? 0xffe6c8 : el > 2 ? 0xffd7b0 : 0xffc89a);
  }
  // castShadow НЕ выключаем на ночь: off→on пересоздаёт shadow map и фризит сцену на десятки секунд.
  // Ночью intensity=0, карта теней просто простаивает.
  if (!sun.castShadow && above && el > 2.4) sun.castShadow = true;
  _pendingShadowOn = false;
  // Подпись солнца — не чаще ~2 Гц в туре (дорого для DOM).
  const infoKey = `${el.toFixed(0)}|${az.toFixed(0)}|${morning ? 1 : 0}`;
  if (!tourActive || infoKey !== _lastSunInfoKey) {
    _lastSunInfoKey = infoKey;
    const side = az < 179.5 ? "восточная половина" : az > 180.5 ? "западная половина" : "юг";
    const night = nightFactorFromEl(el);
    const moonPct = Math.round((moonState.fraction || 0) * 100);
    const moonBit = `Луна: ${moonPhaseNameRu(moonState.phase)}, ${moonPct}% · h ${moonState.el.toFixed(0)}° · az ${moonState.az.toFixed(0)}°.`;
    sunInfo.textContent = above && el > 0.4
      ? `Солнце: высота ${el.toFixed(0)}°, азимут ${az.toFixed(0)}° от севера, ${side}. ${moonBit}`
      : night > 0.5
        ? `Ночь (солнце ${el.toFixed(0)}°). ${moonBit}`
        : morning
          ? `Рассвет (солнце ${el.toFixed(0)}°). ${moonBit}`
          : `Закат (солнце ${el.toFixed(0)}°). ${moonBit}`;
  }
  syncNightSky(el, dir, moonState, {
    n: skyN,
    lat: geo.lat,
    lon: geo.lon,
    dayMin,
  }, az);
  updateTimeScaleMarks();
  if (_heldLightCompile) return;
  if (
    !IS_LITE
    && _prewarmCompileEl == null
    && nightLightSetOn(el) !== nightLightSetOn(prevEl)
  ) {
    startHeldLightCompile(prevEl, el);
    return;
  }
  scheduleInteriorLights(false);
  // Тень включим в pumpInteriorLightJobs (с busy), не синхронно в applySun.
}

/** Смена дня и ночи: сначала собрать шейдеры в скрытом буфере, живой кадр держит текущий свет. */
function startHeldLightCompile(displayEl, compileEl) {
  if (_heldLightCompile || !renderer) return;
  _heldLightCompile = (async () => {
    _prewarmDisplayEl = displayEl;
    _prewarmCompileEl = compileEl;
    try {
      applyPrewarmLightSet(compileEl);
      await compileHeldScene();
    } catch (err) {
      console.warn("light set compile", err);
    } finally {
      _prewarmCompileEl = null;
      _prewarmDisplayEl = null;
      _heldLightCompile = null;
      try { applySun(geo); } catch (err) { console.warn("light set apply", err); }
      try { syncInteriorLights(true); } catch (err) { console.warn("light set lights", err); }
    }
  })();
}

const PLINTH = 0.3;
const plinthColor = 0xcfc6b8;
bucket = houseRig;
addMesh(solidFromTris(geo.floor, 0, PLINTH), plinthColor);
sectionHeight = geo.wallHeight + PLINTH;
const houseWalls = addMesh(prismGeometry(geo.walls), 0xe7e1d6);
const houseFloor = addMesh(geometryFromTriangles(geo.floor), 0xf4f0e6, false);
houseWalls.position.y = PLINTH;
houseFloor.position.y = PLINTH;

const HIP_TRIS = [
  [[4.310, 13.100, 4.710], [-0.400, 17.810, 0.000], [-0.400, -0.400, 0.000]],
  [[-0.400, -0.400, 0.000], [6.355, 6.355, 6.755], [6.355, 8.235, 6.755]],
  [[-0.400, -0.400, 0.000], [6.355, 8.235, 6.755], [4.310, 10.280, 4.710]],
  [[-0.400, -0.400, 0.000], [4.310, 10.280, 4.710], [4.310, 13.100, 4.710]],
  [[-0.400, 17.810, 0.000], [4.310, 13.100, 4.710], [9.020, 17.810, 0.000]],
  [[9.020, 14.990, 0.000], [9.020, 17.810, 0.000], [4.310, 13.100, 4.710]],
  [[4.310, 13.100, 4.710], [4.310, 10.280, 4.710], [9.020, 14.990, 0.000]],
  [[13.110, 14.990, 0.000], [9.020, 14.990, 0.000], [4.310, 10.280, 4.710]],
  [[4.310, 10.280, 4.710], [6.355, 8.235, 6.755], [13.110, 14.990, 0.000]],
  [[13.110, -0.400, 0.000], [13.110, 14.990, 0.000], [6.355, 8.235, 6.755]],
  [[6.355, 8.235, 6.755], [6.355, 6.355, 6.755], [13.110, -0.400, 0.000]],
  [[13.110, -0.400, 0.000], [6.355, 6.355, 6.755], [-0.400, -0.400, 0.000]],
];

// Вальма основного объёма с ендовой на уступе. Крыльцо без своей крыши.
function addHouseHip() {
  const yEave = geo.wallHeight + PLINTH;
  const tan = Math.tan((22 * Math.PI) / 180);
  const lift = (p) => {
    const [x, z] = planToWorld(p[0], p[1]);
    return [x, yEave + p[2] * tan, z];
  };
  const orient = (a, b, c) => {
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    return ny < 0 ? [a, c, b] : [a, b, c];
  };
  const tris = HIP_TRIS.map(([a, b, c]) => orient(lift(a), lift(b), lift(c)));
  const roofMesh = new THREE.Mesh(
    geometryFromTriangles(tris),
    new THREE.MeshLambertMaterial({ color: 0x3a4148, side: THREE.DoubleSide })
  );
  roofMesh.castShadow = true;
  roofMesh.receiveShadow = true;
  roofMesh.userData.roof = true;
  bucket.add(roofMesh);

  const fascia = [];
  const eave = [
    [-0.4, -0.4],
    [13.11, -0.4],
    [13.11, 14.99],
    [9.02, 14.99],
    [9.02, 17.81],
    [-0.4, 17.81],
  ].map(([x, y]) => planToWorld(x, y));
  for (let i = 0; i < eave.length; i++) {
    const j = (i + 1) % eave.length;
    const a = [eave[i][0], yEave - 0.2, eave[i][1]];
    const b = [eave[j][0], yEave - 0.2, eave[j][1]];
    const c = [eave[j][0], yEave, eave[j][1]];
    const d = [eave[i][0], yEave, eave[i][1]];
    fascia.push([a, b, c], [a, c, d]);
  }
  const fasciaMesh = new THREE.Mesh(
    geometryFromTriangles(fascia),
    new THREE.MeshLambertMaterial({ color: 0x6b4f3a, side: THREE.DoubleSide })
  );
  fasciaMesh.castShadow = true;
  fasciaMesh.receiveShadow = true;
  fasciaMesh.userData.roof = true;
  bucket.add(fasciaMesh);
}

// План на участке зеркален по X так же, как контур дома.
// Кадастровый север — не ось Z, а стрелка «С» вверх листа.
const PLAN_W = 12.71;
const AZ_X = Math.atan2(0.945323, 0.326137);
const AZ_Y = Math.atan2(-0.326137, 0.945323);
const CE = 1.68147143500927;
const CN = 14.03576476268919;

function planToWorld(x, y) {
  const xm = PLAN_W - x;
  const east = xm * Math.sin(AZ_X) + y * Math.sin(AZ_Y);
  const north = xm * Math.cos(AZ_X) + y * Math.cos(AZ_Y);
  return [east - CE, north - CN];
}

function worldToPlan(east, north) {
  const E = east + CE;
  const N = north + CN;
  const sX = Math.sin(AZ_X);
  const sY = Math.sin(AZ_Y);
  const cX = Math.cos(AZ_X);
  const cY = Math.cos(AZ_Y);
  const det = sX * cY - sY * cX;
  const xm = (E * cY - sY * N) / det;
  const y = (sX * N - E * cX) / det;
  return [PLAN_W - xm, y];
}

/** Концы плана-отрезка → две точки на окружности купола вдоль той же прямой. */
function planSegmentToDomeEnds(p0, p1, rScale = 0.995) {
  const [e0, n0] = planToWorld(p0[0], p0[1]);
  const [e1, n1] = planToWorld(p1[0], p1[1]);
  const mx = (e0 + e1) * 0.5;
  const my = (n0 + n1) * 0.5;
  let dx = e1 - e0;
  let dy = n1 - n0;
  const len = Math.hypot(dx, dy) || 1;
  dx /= len;
  dy /= len;
  const R = skyDomeRadius * rScale;
  const fx = mx - skyDomeCenter.x;
  const fy = my - skyDomeCenter.z;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - R * R;
  const disc = b * b - 4 * c;
  if (disc < 0) return [p0, p1];
  const s = Math.sqrt(disc);
  const t0 = (-b - s) * 0.5;
  const t1 = (-b + s) * 0.5;
  return [
    worldToPlan(mx + dx * t0, my + dy * t0),
    worldToPlan(mx + dx * t1, my + dy * t1),
  ];
}

const tourPoseOf = {};
function rememberTour(id, here, look) {
  const [e, n] = planToWorld(here[0], here[1]);
  const [e1, n1] = planToWorld(look[0], look[1]);
  tourPoseOf[id] = { east: e, north: n, yaw: Math.atan2(e1 - e, n1 - n) };
}

function planDeltaToWorld(dx, dy) {
  const x = -dx * Math.sin(AZ_X) + dy * Math.sin(AZ_Y);
  const z = -dx * Math.cos(AZ_X) + dy * Math.cos(AZ_Y);
  return new THREE.Vector3(x, 0, z).normalize();
}

// Стороны света листа на кадастре, в текущих осях модели.
// Север — вверх листа, восток — вправо. Азимут солнца от севера по часовой.
const cadastralEast = new THREE.Vector3(-0.7872695095567074, 0, -0.6166090490110745);
const cadastralNorth = new THREE.Vector3(-0.6166090490110745, 0, 0.7872695095567074);

ensureSkyDomeMetrics();
createSkyDome();
layoutSkyDome();

addHouseHip();

function shapeFromPlan(pts) {
  const flat = pts.map(([x, y]) => {
    const [e, n] = planToWorld(x, y);
    return [e, -n];
  });
  let area = 0;
  for (let i = 0; i < flat.length; i++) {
    const [x1, y1] = flat[i];
    const [x2, y2] = flat[(i + 1) % flat.length];
    area += x1 * y2 - x2 * y1;
  }
  if (area < 0) flat.reverse();
  const shape = new THREE.Shape();
  flat.forEach(([x, y], i) => (i === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y)));
  return shape;
}

const walkSurfaces = [];

/**
 * Реестры коллизий/экскурсии — заполняются при сборке меша (промежуточный вид),
 * без scene.traverse при входе в экскурсию.
 * footByGroup: Group → полигоны [e,n][] с minEdge/maxEdge.
 */
const footByGroup = new Map();
const carFootHolders = [];
const tourDoorLeaves = [];
const tourHitMeshes = [];
const walkCacheByVariant = new Map(); // variantId → { foot: poly[], car: poly[] }
/** Кэш мешей для луча влёта; объявлен рано — showRoofs/loadView сбрасывают до tourEntryHitTargets. */
let tourHitTargetsLive = null;

function measureFootPoly(foot) {
  if (foot.minEdge != null) return foot;
  let minEdge = Infinity;
  let maxEdge = 0;
  for (let i = 0; i < foot.length; i++) {
    const a = foot[i];
    const b = foot[(i + 1) % foot.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < minEdge) minEdge = len;
    if (len > maxEdge) maxEdge = len;
  }
  foot.minEdge = minEdge;
  foot.maxEdge = maxEdge;
  return foot;
}

function registerWalkFoot(mesh, foot) {
  if (!mesh || !foot?.length) return;
  measureFootPoly(foot);
  mesh.userData.foot = foot;
  let list = footByGroup.get(bucket);
  if (!list) {
    list = [];
    footByGroup.set(bucket, list);
  }
  list.push(foot);
  registerTourHitMesh(mesh);
}

function registerCarFoot(holder) {
  if (!holder || carFootHolders.includes(holder)) return;
  carFootHolders.push(holder);
}

function registerTourDoorLeaf(mesh) {
  if (!mesh || tourDoorLeaves.includes(mesh)) return;
  tourDoorLeaves.push(mesh);
}

function registerTourHitMesh(mesh) {
  if (!mesh || tourHitMeshes.includes(mesh)) return;
  tourHitMeshes.push(mesh);
}

function addSlab(pts, y0, height, color, cast = false) {
  const geom = new THREE.ExtrudeGeometry(shapeFromPlan(pts), { depth: height, bevelEnabled: false });
  geom.rotateX(-Math.PI / 2);
  geom.translate(0, y0, 0);
  const mesh = addMesh(geom, color, cast);
  const top = y0 + height;
  const hex = typeof color === "number" ? color : null;
  // Уличные плиты (газон/отмостка/двор) — не комнатный PointLight. Не по цвету пола внутри.
  if (
    hex === PLOT_GRASS
    || hex === 0xd4cfc4
    || hex === 0xe6d3b0
    || hex === 0xb4b4ae
    || hex === 0xc5c0b6
  ) {
    mesh.userData.exteriorNoRoomLit = true;
    mesh.layers.disable(1); // ROOM_LIT_LAYER (addSlab раньше объявления константы)
  }
  if (height > 0 && height <= 0.6 && top <= 1.2 && pts.length >= 3) {
    mesh.userData.walkTop = top;
    mesh.userData.walkPoly = pts.map(([x, y]) => {
      const [e, n] = planToWorld(x, y);
      return [e, n];
    });
    walkSurfaces.push(mesh);
    registerTourHitMesh(mesh);
  }
  return mesh;
}

function planBox(quad, y0, y1, color, cast = true) {
  const ring = quad.map(([x, y]) => {
    const [e, n] = planToWorld(x, y);
    return [e, 0, n];
  });
  const mesh = addMesh(prismGeometry([{ ring, y0, y1 }]), color, cast);
  const height = y1 - y0;
  const foot = ring.map(([e, , n]) => [e, n]);
  let minEdge = Infinity;
  let maxEdge = 0;
  for (let i = 0; i < foot.length; i++) {
    const a = foot[i];
    const b = foot[(i + 1) % foot.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < minEdge) minEdge = len;
    if (len > maxEdge) maxEdge = len;
  }
  // В плане перемычка совпадает с проёмом, но выше головы — сквозь неё ходят. Подоконник пересекает корпус и остаётся стеной.
  const bodyLo = 0.4;
  const bodyHi = 1.55;
  const overlap = Math.min(y1, bodyHi) - Math.max(y0, bodyLo);
  // ≤1.25: кухонный остров глубиной 1 м тоже непроходим (раньше ≤0.9 — сквозь остров)
  const hitsBody = overlap >= 0.12 && minEdge >= 0.02 && minEdge <= 1.25;
  const rail = y0 < 1.35 && y1 > 0.4 && height >= 0.05 && minEdge >= 0.02 && minEdge <= 0.2 && maxEdge >= 1.2;
  const fenceLike = rail
    || (hitsBody && minEdge <= 0.15 && height >= 1.0 && height <= 1.7 && maxEdge >= 1.5);
  if (fenceLike) foot.kind = "fence";
  if (finishRole !== "frame" && finishRole !== "door" && (hitsBody || rail)) {
    registerWalkFoot(mesh, foot);
  }
  return mesh;
}

const FRAME = 0x6b3e24;

function addOpeningFrame(x0, x1, y0, y1, z0, z1, withSill) {
  const savedFinish = finishRole;
  finishRole = "frame";
  const fw = 0.07;
  const bite = 0.015;
  const proud = 0.012;
  const alongX = x1 - x0 >= y1 - y0;
  if (alongX) {
    const ya = y0 - proud;
    const yb = y1 + proud;
    const left = x0 - bite;
    const right = x1 + bite;
    planBox([[left, ya], [x0 + fw, ya], [x0 + fw, yb], [left, yb]], z0, z1, FRAME);
    planBox([[x1 - fw, ya], [right, ya], [right, yb], [x1 - fw, yb]], z0, z1, FRAME);
    planBox([[left, ya], [right, ya], [right, yb], [left, yb]], z1 - fw, z1, FRAME);
    if (withSill) planBox([[left, ya], [right, ya], [right, yb], [left, yb]], z0, z0 + fw, FRAME);
  } else {
    const xa = x0 - proud;
    const xb = x1 + proud;
    const near = y0 - bite;
    const far = y1 + bite;
    planBox([[xa, near], [xb, near], [xb, y0 + fw], [xa, y0 + fw]], z0, z1, FRAME);
    planBox([[xa, y1 - fw], [xb, y1 - fw], [xb, far], [xa, far]], z0, z1, FRAME);
    planBox([[xa, near], [xb, near], [xb, far], [xa, far]], z1 - fw, z1, FRAME);
    if (withSill) planBox([[xa, near], [xb, near], [xb, far], [xa, far]], z0, z0 + fw, FRAME);
  }
  finishRole = savedFinish;
}

function segmentQuad(a, b, half) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = (dy / len) * half;
  const ny = (-dx / len) * half;
  return [
    [a[0] + nx, a[1] + ny],
    [b[0] + nx, b[1] + ny],
    [b[0] - nx, b[1] - ny],
    [a[0] - nx, a[1] - ny],
  ];
}

/**
 * Панели забора (1,5 м, толщина 0,06, от нуля): трава вне участка лежит на GROUND_DISK_Y,
 * а не на нуле — без опускания нижняя кромка висит над землёй. Заглубляем ниже кромки травы.
 */
const FENCE_PANEL_H = 1.5;
const FENCE_PANEL_HALF = 0.06;
const FENCE_SINK = 0.06;

function addWallRun(a, b, half, y0, y1, color) {
  const isFencePanel =
    y0 === 0 && Math.abs(y1 - FENCE_PANEL_H) < 1e-6 && Math.abs(half - FENCE_PANEL_HALF) < 1e-6;
  const base = isFencePanel ? GROUND_DISK_Y - FENCE_SINK : y0;
  planBox(segmentQuad(a, b, half), base, y1, color);
}

const sillZ = PLINTH + geo.sill;
const headZ = PLINTH + geo.head;
const houseWindows = [
  [5.46, 6.96, 0.0, 0.5],
  [1.51, 2.96, 0.0, 0.5],
  [9.61, 10.66, 3.6, 4.1],
  [6.19, 7.66, 16.0, 16.5],
  [1.11, 2.06, 16.9, 17.4],
  [12.31, 12.71, 6.35, 7.85],
  [12.31, 12.71, 9.55, 11.05],
  [8.71, 9.16, 1.15, 3.2],
  [7.91, 8.36, 14.85, 15.9],
  [0.06, 0.51, 6.15, 7.7],
  [0.06, 0.51, 11.85, 13.4],
  [12.26, 12.71, 12.85, 14.1],
  [11.01, 12.71, 14.1, 14.6],
];
for (const [x0, x1, y0, y1] of houseWindows) {
  addOpeningFrame(x0, x1, y0, y1, sillZ, headZ, true);
}
addOpeningFrame(5.31, 6.19, 16.0, 16.5, PLINTH, headZ, false);
addOpeningFrame(10.66, 11.56, 3.6, 4.1, PLINTH, headZ, false);
sectionHeight = null;

// Стол 1,0×1,5 м и 6 кресел на террасе. Длинная сторона вдоль стены зала,
// проход к двери остаётся около 0,9 м.
{
  const floor = PLINTH;
  const tx0 = 10.05;
  const tx1 = 11.55;
  const ty0 = 1.19;
  const ty1 = 2.19;
  const top = floor + 0.75;
  const wood = 0x9a7049;
  const legC = 0x5c4033;
  planBox([[tx0, ty0], [tx1, ty0], [tx1, ty1], [tx0, ty1]], top - 0.045, top, wood);
  const inset = 0.1;
  const ls = 0.07;
  for (const [ex, ny] of [
    [tx0 + inset, ty0 + inset],
    [tx1 - inset - ls, ty0 + inset],
    [tx0 + inset, ty1 - inset - ls],
    [tx1 - inset - ls, ty1 - inset - ls],
  ]) {
    planBox([[ex, ny], [ex + ls, ny], [ex + ls, ny + ls], [ex, ny + ls]], floor, top - 0.045, legC);
  }
  const addChair = (cx, cy, face) => {
    const s = 0.46;
    const h = s / 2;
    const x0 = cx - h;
    const x1 = cx + h;
    const y0 = cy - h;
    const y1 = cy + h;
    const seat = floor + 0.45;
    const t = 0.045;
    planBox([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], seat - 0.04, seat, 0xd7c4a8);
    for (const [ex, ny] of [
      [x0 + 0.04, y0 + 0.04],
      [x1 - 0.04 - t, y0 + 0.04],
      [x0 + 0.04, y1 - 0.04 - t],
      [x1 - 0.04 - t, y1 - 0.04 - t],
    ]) {
      planBox([[ex, ny], [ex + t, ny], [ex + t, ny + t], [ex, ny + t]], floor, seat - 0.04, legC);
    }
    const back = {
      n: [[x0, y0], [x1, y0], [x1, y0 + t], [x0, y0 + t]],
      s: [[x0, y1 - t], [x1, y1 - t], [x1, y1], [x0, y1]],
      e: [[x0, y0], [x0 + t, y0], [x0 + t, y1], [x0, y1]],
      w: [[x1 - t, y0], [x1, y0], [x1, y1], [x1 - t, y1]],
    };
    planBox(back[face], seat, floor + 0.92, legC);
  };
  const gap = 0.29;
  const midY = (ty0 + ty1) / 2;
  for (const cx of [tx0 + 0.375, tx0 + 1.125]) {
    addChair(cx, ty0 - gap, "n");
    addChair(cx, ty1 + gap, "s");
  }
  addChair(tx0 - gap, midY, "e");
  addChair(tx1 + gap, midY, "w");
}

// Стол и стулья зала — по контурам плана.
{
  const floor = PLINTH;
  const wood = 0x5c4033;
  planBox([[9.62, 8.68], [11.10, 8.68], [11.10, 9.42], [9.62, 9.42]], floor + 0.70, floor + 0.75, wood);
  for (const [ex, ny] of [[9.70, 8.76], [11.02, 8.76], [9.70, 9.28], [11.02, 9.28]]) {
    planBox([[ex, ny], [ex + 0.06, ny], [ex + 0.06, ny + 0.06], [ex, ny + 0.06]], floor, floor + 0.70, wood);
  }
  const addChair = (cx, cy, face) => {
    const s = 0.46;
    const h = s / 2;
    const x0 = cx - h;
    const x1 = cx + h;
    const y0 = cy - h;
    const y1 = cy + h;
    const top = floor + 0.45;
    const t = 0.045;
    planBox([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], top - 0.04, top, 0xd7c4a8);
    const back = {
      n: [[x0, y0], [x1, y0], [x1, y0 + t], [x0, y0 + t]],
      s: [[x0, y1 - t], [x1, y1 - t], [x1, y1], [x0, y1]],
      e: [[x0, y0], [x0 + t, y0], [x0 + t, y1], [x0, y1]],
      w: [[x1 - t, y0], [x1, y0], [x1, y1], [x1 - t, y1]],
    };
    planBox(back[face], top, floor + 0.90, wood);
  };
  addChair(9.97, 8.38, "n");
  addChair(10.78, 8.38, "n");
  addChair(9.98, 9.67, "s");
  addChair(10.78, 9.67, "s");
  addChair(9.34, 9.02, "e");
  addChair(11.40, 9.02, "w");
}

// Спинка параллельно восточной стене, на 0,5 м ближе к телевизору.
// Одинаковый проход до стульев стола и до окна террасы.
{
  const floor = PLINTH;
  const fab = 0xd7c4a8;
  const wood = 0x5c4033;
  const xBack = 12.216 - 2;
  const depth = 0.9;
  const xFront = xBack - depth;
  const y0 = 4.775;
  const y1 = 7.475;
  const seat = floor + 0.45;
  const backT = 0.16;
  const arm = 0.12;
  planBox([[xFront, y0], [xBack, y0], [xBack, y1], [xFront, y1]], floor + 0.12, seat, fab);
  planBox([[xBack - backT, y0], [xBack, y0], [xBack, y1], [xBack - backT, y1]], seat, floor + 0.95, fab);
  planBox([[xFront, y0], [xBack, y0], [xBack, y0 + arm], [xFront, y0 + arm]], seat, floor + 0.62, fab);
  planBox([[xFront, y1 - arm], [xBack, y1 - arm], [xBack, y1], [xFront, y1]], seat, floor + 0.62, fab);
  for (const [lx, ly] of [
    [xFront + 0.06, y0 + 0.06],
    [xBack - 0.14, y0 + 0.06],
    [xFront + 0.06, y1 - 0.14],
    [xBack - 0.14, y1 - 0.14],
  ]) {
    planBox([[lx, ly], [lx + 0.08, ly], [lx + 0.08, ly + 0.08], [lx, ly + 0.08]], floor, floor + 0.12, wood);
  }
}

// Тумба, саундбар и телевизор 72" напротив дивана, у западной стены зала.
{
  const floor = PLINTH;
  const wallX = 6.52;
  const cy = (4.775 + 7.475) / 2;
  const standW = 1.8;
  const standD = 0.42;
  const y0 = cy - standW / 2;
  const y1 = cy + standW / 2;
  const x1 = wallX + standD;
  const top = floor + 0.5;
  planBox([[wallX, y0], [x1, y0], [x1, y1], [wallX, y1]], floor + 0.08, top - 0.03, 0x8b5a2b);
  planBox([[wallX, y0], [x1, y0], [x1, y1], [wallX, y1]], top - 0.03, top, 0x6b3e24);
  const barW = 1.1;
  const barD = 0.09;
  planBox(
    [[wallX, cy - barW / 2], [wallX + barD, cy - barW / 2], [wallX + barD, cy + barW / 2], [wallX, cy + barW / 2]],
    top, top + 0.08, 0x1c1e22
  );
  const tvW = 72 * 0.0254 * 16 / Math.hypot(16, 9);
  const tvH = 72 * 0.0254 * 9 / Math.hypot(16, 9);
  const tvBottom = top + 0.12;
  const bezel = 0.025;
  planBox(
    [[wallX, cy - tvW / 2], [wallX + 0.05, cy - tvW / 2], [wallX + 0.05, cy + tvW / 2], [wallX, cy + tvW / 2]],
    tvBottom, tvBottom + tvH, 0x2a2a2a
  );
  planBox(
    [[wallX + 0.03, cy - tvW / 2 + bezel], [wallX + 0.055, cy - tvW / 2 + bezel],
      [wallX + 0.055, cy + tvW / 2 - bezel], [wallX + 0.03, cy + tvW / 2 - bezel]],
    tvBottom + bezel, tvBottom + tvH - bezel, 0x101216
  );
  const tower = (yA) => {
    const w = 0.18;
    const yB = yA + w;
    const xf = wallX + 0.22;
    planBox([[wallX, yA], [xf, yA], [xf, yB], [wallX, yB]], floor + 0.02, floor + 0.95, 0x8b5a2b);
    const inset = 0.015;
    planBox(
      [[xf - 0.006, yA + inset], [xf + 0.01, yA + inset], [xf + 0.01, yB - inset], [xf - 0.006, yB - inset]],
      floor + 0.08, floor + 0.88, 0x141414
    );
  };
  tower(y0 - 0.06 - 0.18);
  tower(y1 + 0.06);
}

// Угловая кухня: север до двери у x=8.2. Восток и остров выходят
// на 0,2 м за линию угла кладовой в зал. По бокам острова проход по 1 м. Навесных на востоке нет.
{
  const floor = PLINTH;
  const cab = 0xefe6d4;
  const top = 0x4e5963;
  const base = (x0, x1, y0, y1) => {
    planBox([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], floor + 0.10, floor + 0.88, cab);
  };
  const upper = (x0, x1, y0, y1) => {
    planBox([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], floor + 1.45, floor + 2.10, cab);
  };
  const cut = 11.801;
  const past = 0.2;
  const end = cut - past;
  base(8.28, 11.66, 13.50, 14.10);
  base(11.66, 12.26, end, 14.10);
  planBox([[8.28, 13.48], [12.26, 13.48], [12.26, 14.10], [8.28, 14.10]], floor + 0.88, floor + 0.92, top);
  planBox([[11.64, end], [12.26, end], [12.26, 13.48], [11.64, 13.48]], floor + 0.88, floor + 0.92, top);
  upper(8.32, 10.90, 13.72, 14.10);
  planBox([[11.20, 13.62], [11.70, 13.62], [11.70, 14.08], [11.20, 14.08]], floor + 0.92, floor + 0.95, 0x9aa3ab);
  planBox([[11.78, 12.05], [12.22, 12.05], [12.22, 12.45], [11.78, 12.45]], floor + 0.92, floor + 0.95, 0x1c1e22);
  const isleX0 = 8.164 + 1;
  const isleX1 = 11.64 - 1;
  base(isleX0, isleX1, end, end + 1);
  planBox(
    [[isleX0, end], [isleX1, end], [isleX1, end + 1], [isleX0, end + 1]],
    floor + 0.88, floor + 0.92, top
  );
}
northGroup.add(houseRig);

function addFloorNotes(rooms) {
  const markTris = [];
  const dash = 0.16;
  const dashGap = 0.1;
  const halfW = 0.012;
  for (const room of rooms) {
    const floorY = room[5];
    const boxes = room[8] || [[room[1], room[2], room[3], room[4]]];
    const rects = boxes.map(([x0, y0, x1, y1]) => [
      Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1),
    ]);
    const xs = [...new Set(rects.flatMap((r) => [r[0], r[2]]))].sort((a, b) => a - b);
    const ys = [...new Set(rects.flatMap((r) => [r[1], r[3]]))].sort((a, b) => a - b);
    const covers = (x, y) => rects.some(([xa, ya, xb, yb]) => x > xa && x < xb && y > ya && y < yb);
    const edges = [];
    const inset = 0.04;
    for (let i = 0; i < xs.length - 1; i++) {
      const x0 = xs[i];
      const x1 = xs[i + 1];
      const xm = (x0 + x1) / 2;
      for (const y of ys) {
        if (covers(xm, y + 1e-4) === covers(xm, y - 1e-4)) continue;
        const inward = covers(xm, y + 1e-4) ? 1 : -1;
        edges.push([x0, y + inward * inset, x1, y + inward * inset]);
      }
    }
    for (let j = 0; j < ys.length - 1; j++) {
      const y0 = ys[j];
      const y1 = ys[j + 1];
      const ym = (y0 + y1) / 2;
      for (const x of xs) {
        if (covers(x + 1e-4, ym) === covers(x - 1e-4, ym)) continue;
        const inward = covers(x + 1e-4, ym) ? 1 : -1;
        edges.push([x + inward * inset, y0, x + inward * inset, y1]);
      }
    }
    const y = floorY + 0.006;
    for (const [eu0, ev0, eu1, ev1] of edges) {
      const len = Math.hypot(eu1 - eu0, ev1 - ev0);
      if (len < 0.2) continue;
      const dx = (eu1 - eu0) / len;
      const dy = (ev1 - ev0) / len;
      for (let s = 0.03; s + 0.06 < len; s += dash + dashGap) {
        const s1 = Math.min(s + dash, len - 0.03);
        if (s1 - s < 0.05) continue;
        const at = (t, side) => {
          const [e, n] = planToWorld(eu0 + dx * t - dy * side, ev0 + dy * t + dx * side);
          return [e, y, n];
        };
        const a = at(s, -halfW);
        const b = at(s1, -halfW);
        const c = at(s1, halfW);
        const d = at(s, halfW);
        markTris.push([a, b, c], [a, c, d]);
      }
    }
  }
  const marks = new THREE.Mesh(
    geometryFromTriangles(markTris),
    new THREE.MeshLambertMaterial({
      color: 0x8d8982,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    })
  );
  marks.castShadow = false;
  marks.receiveShadow = false;
  marks.renderOrder = -1;
  bucket.add(marks);

  const face = '"DejaVu Sans", "Liberation Sans", sans-serif';
  // Как на плане: название 2,2, метраж 1,4. Кегль один на все комнаты.
  const namePx = 220;
  const metaPx = 140;
  const lineGap = 28;
  const probe = document.createElement("canvas").getContext("2d");
  const fmtM = (n) => n.toFixed(2).replace(".", ",");
  const eastAxis = planDeltaToWorld(1, 0);
  const northAxis = planDeltaToWorld(0, 1);
  const labelBasis = new THREE.Matrix4().makeBasis(
    eastAxis.clone().negate(),
    northAxis.clone().negate(),
    new THREE.Vector3(0, 1, 0)
  );
  const specs = [];
  for (const [name, x0, y0, x1, y1, floorY, lx, ly, boxes, areaFixed, bwFixed, bhFixed] of rooms) {
    const parts = boxes || [[x0, y0, x1, y1]];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let areaSum = 0;
    let best = 0;
    let bw = 0;
    let bd = 0;
    for (const [a, b, c, d0] of parts) {
      minX = Math.min(minX, a, c);
      maxX = Math.max(maxX, a, c);
      minY = Math.min(minY, b, d0);
      maxY = Math.max(maxY, b, d0);
      const pw = Math.abs(c - a);
      const pd = Math.abs(d0 - b);
      const pa = pw * pd;
      areaSum += pa;
      if (pa > best) {
        best = pa;
        bw = pw;
        bd = pd;
      }
    }
    const area = Number.isFinite(areaFixed) ? areaFixed : areaSum;
    const w = Number.isFinite(bwFixed) ? bwFixed : (bw || maxX - minX);
    const d = Number.isFinite(bhFixed) ? bhFixed : (bd || maxY - minY);
    const lines = [
      [name, namePx, 700],
      [`${fmtM(w)} × ${fmtM(d)}`, metaPx, 400],
      [`${fmtM(area)} м²`, metaPx, 400],
    ];
    let textW = 0;
    for (const [text, px, weight] of lines) {
      probe.font = `${weight} ${px}px ${face}`;
      textW = Math.max(textW, probe.measureText(text).width);
    }
    const textH = namePx + metaPx * 2 + lineGap * 2;
    specs.push({
      lines, textW, textH, w, d, floorY,
      x: lx ?? (x0 + x1) / 2,
      y: ly ?? (y0 + y1) / 2,
    });
  }
  let mPerPx = 0.30 / namePx;
  for (const spec of specs) {
    if (spec.w > 0.5) mPerPx = Math.min(mPerPx, (spec.w * 0.9) / spec.textW);
    if (spec.d > 0.5) mPerPx = Math.min(mPerPx, (spec.d * 0.82) / spec.textH);
  }
  for (const spec of specs) {
    const labelW = spec.textW * mPerPx;
    const labelH = spec.textH * mPerPx;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(2, Math.ceil(spec.textW));
    canvas.height = Math.max(2, Math.ceil(spec.textH));
    const g = canvas.getContext("2d");
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#000000";
    let y = 0;
    for (const [text, px, weight] of spec.lines) {
      y += px / 2;
      g.font = `${weight} ${px}px ${face}`;
      g.fillText(text, canvas.width / 2, y);
      y += px / 2 + lineGap;
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 1;
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(labelW, labelH),
      new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        alphaTest: 0.4,
        toneMapped: false,
        depthWrite: false,
      })
    );
    const [e, n] = planToWorld(spec.x, spec.y);
    label.renderOrder = 8;
    label.position.set(e, spec.floorY + 0.03, n);
    label.quaternion.setFromRotationMatrix(labelBasis);
    label.castShadow = false;
    label.receiveShadow = false;
    bucket.add(label);
  }
  addRoomCeilingLights(rooms);
}

/** Слабые потолочные точки по центрам комнат (равномерный свет внутри). */
// Гараж/Хозблок без авто-точки — хозпостройка на участке (не «Хоз.блок» внутри дома).
// Парковка/навес — только явные outdoor-лампы (иначе авто-полюса нет, а фасад светится).
const ROOM_LIGHT_SKIP = /терраса|крыльцо|парков|навес|двор|отмостк|улиц|газон|заезд|^гараж$|^хозблок$/i;
/** Яркость каталога × dim × scale. Three r15x+ — candela: без scale комната почти тёмная. */
const ROOM_LIGHT_DIM = 0.72;
const ROOM_LIGHT_INTEN_SCALE = 10;
/**
 * Потолочные — SpotLight вниз. Окклюзии без shadow map нет;
 * слои: комнаты → ROOM_LIT_LAYER, навесы → OUTDOOR_LIT_LAYER (не фасад).
 * Плафоны-меши только у уличных; внутри — невидимые источники (иначе «сквозь стены»).
 */
const ROOM_LIGHT_DIST = 4.0;
/** < 2: плавнее гаснет к краю (2 = жёсткий 1/r²). */
const ROOM_LIGHT_DECAY = 1.15;
/** Угол конуса потолочного спота (рад). Шире + penumbra — мягкая заливка комнаты. */
const ROOM_SPOT_ANGLE = 1.22;
const ROOM_SPOT_PENUMBRA = 0.92;
/** Комнатный свет только здесь. Фасад/кровля/газон/отмостка — слой 0. */
const ROOM_LIT_LAYER = 1;
/** Навес парковки / террасы: свет только на плитку/настил, не на стены дома. */
const OUTDOOR_LIT_LAYER = 2;
const EXTERIOR_NO_ROOM_LIT =
  /facade-overlay|far-ground|ground-rim|ground-edge|ground-bottom|under-disk|^blind$|отмостк|parking-tile|canopy-roof|fence|забор|^gate$|ворот/i;
/** Реестр потолочных ламп — без traverse при sync. */
const roomCeilingLights = [];
const roomLightGroups = [];
/**
 * Лампы НЕ в группе варианта: иначе при первом visible скачет NUM_*_LIGHTS,
 * все шейдеры перелинковываются и кадр «проваливается» в ледяной диск.
 */
const roomLightsRoot = new THREE.Group();
roomLightsRoot.name = "room-lights-root";
scene.add(roomLightsRoot);
let tourLightingArmed = false;
let _interiorLightEl = NaN;
/** Какой набор оконных Spot сейчас visible (не переключать без смены варианта). */
let _activeDaylightLit = null;

/**
 * Ночь: отдельные Spot с castShadow (пул создан один раз) стоят на потолках
 * гостиной, кухни, спален, кабинета, террасы и навеса. Днём пул спрятан:
 * тень даёт только солнце. Оконные Spot карту не имеют.
 */
/**
 * Заливка потолочными Spot (стены не в ROOM_LIT_LAYER — фасад не горит).
 * Fill без castShadow смягчает чёрные тени; держать ниже shadow-спотов.
 */
const NIGHT_FILL_K = 0.58;
/** Shadow-спот чуть слабее, fill чуть сильнее — тени серее, не угольные. */
const NIGHT_SPOT_K = 0.92;
const NIGHT_POINT_MAX = 16;
const NIGHT_SPOT_MAX = 18;
/** Под shadow-спотом оставляем долю fill, иначе тень «чёрная дыра». */
const NIGHT_SHADOW_FILL_K = 0.22;
/** Навес / терраса / крыльцо: ночью заметно, без выжигания плитки. */
const NIGHT_OUTDOOR_BOOST = 1.25;
const NIGHT_OUTDOOR_MAX = 14;
const NIGHT_SHADOW_TILT = 0.06;
let _nightShadowLampK = 0;
let _nightShadowAssignedKey = "";
let _nightHijackHomes = null;
let _nightHijackActive = false;
/** День+тур: сколько оконных Spot с тенью держим у камеры (остальные park). */
const TOUR_DAY_SPOT_POOL = 8;
let _tourDayPoolKey = "";
let _tourDayPoolActive = false;
let _lightDumpSent = false;

/** Снимок всех ламп → /api/debug-dump (откуда ночной «свет из окна»). */
function dumpLightsToServer(reason = "") {
  try {
    const lights = [];
    scene.traverse((o) => {
      if (!o.isLight) return;
      const p = o.position;
      lights.push({
        type: o.type,
        name: o.name || "",
        intensity: o.intensity,
        visible: o.visible,
        distance: o.distance ?? null,
        castShadow: !!o.castShadow,
        layers: o.layers?.mask,
        windowHome: !!o.userData?.windowHome,
        roomLight: !!o.userData?.roomLight,
        outdoor: !!o.userData?.outdoor,
        softExterior: !!o.userData?.softExterior,
        parked: !!o.userData?._parkedNight,
        x: +p.x.toFixed(3),
        y: +p.y.toFixed(3),
        z: +p.z.toFixed(3),
        parent: o.parent?.name || "",
      });
    });
    const el = typeof sunElevation === "number" ? sunElevation : null;
    const payload = {
      reason,
      t: Date.now(),
      el,
      lampK: el == null ? null : Math.max(0, Math.min(1, (4 - el) / 8)),
      variant: typeof viewVariant !== "undefined" ? viewVariant : null,
      cam: camera ? {
        x: +camera.position.x.toFixed(3),
        y: +camera.position.y.toFixed(3),
        z: +camera.position.z.toFixed(3),
      } : null,
      lights: lights
        .filter((L) => L.intensity > 1e-5 || L.windowHome || L.castShadow)
        .sort((a, b) => b.intensity - a.intensity),
    };
    fetch("/api/debug-dump", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => {});
  } catch (_) { /* ignore */ }
}

function activeDaylightSpotLights() {
  const g = _activeDaylightLit?.object;
  if (!g || g.visible === false) return [];
  const out = [];
  // traverse: споты могут быть не прямыми children группы.
  g.traverse((c) => {
    if (c.isSpotLight) out.push(c);
  });
  return out;
}

function meshBlocksRoomLit(o) {
  if (!o?.isMesh) return false;
  if (o.userData?.exteriorNoRoomLit) return true;
  if (o.userData?.roof || o.userData?.canopy) return true;
  // Панели Roof-d / фахверк — снаружи; если в ROOM_LIT_LAYER, спот «пробивает» фасад конусами.
  if (o.userData?.overlay) return true;
  if (o.userData?.facadeOverlay != null) return true;
  // Стены (в т.ч. перегородки) не принимают комнатный Spot — иначе фасад «снаружи» горит.
  if (o.userData?.finish === "wall") return true;
  // Рамы проёмов DoubleSide: наружная грань иначе ловит комнатный Spot у окон.
  if (o.userData?.finish === "frame") return true;
  // Стекло: иначе потолочный Spot «зажигает» проём как оконный свет.
  if (o.material?.transparent && (o.material.opacity ?? 1) < 0.4) return true;
  let n = o.name || "";
  let p = o.parent;
  while (p) {
    if (p.userData?.facadeOverlay != null || p.userData?.overlay) return true;
    if (p.name) {
      n += ` ${p.name}`;
      if (/facade-overlay/i.test(p.name)) return true;
    }
    p = p.parent;
  }
  const finish = String(o.userData?.finish || "");
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  const exteriorTint = mats.some((m) => {
    const hex = m?.color?.getHex?.();
    return (
      hex === 0xd4cfc4
      || hex === PLOT_GRASS
      || hex === 0xe6d3b0
      || hex === 0xb4b4ae
      || hex === 0xc5c0b6
      || hex === 0xefe6d4
      || hex === 0x5e666f // DARK_CLAD roof-d
      || hex === 0xd4a060 // WOOD_OAK
    );
  });
  const grassDisk = !!o.material?.vertexColors && /far-ground|plot-grass|газон/i.test(n);
  return (
    EXTERIOR_NO_ROOM_LIT.test(n)
    || /plinth|blind|цоколь|plot-grass|газон|soffit|exteriorNoRoomLit|column|base/i.test(finish)
    || finish === "roof"
    || finish === "soffit"
    || finish === "gutter"
    || /plot-grass|газон|far-ground|facade-overlay/i.test(n)
    || exteriorTint
    || grassDisk
  );
}

/** Интерьер (пол/мебель/внутренние стены) — layer 1; улица — только 0. */
function applyRoomLitReceivers(root) {
  if (!root) return;
  root.traverse((o) => {
    if (!o.isMesh) return;
    if (o.userData?.tourGirl) return;
    // Вернуть материалы после старых night-unlit экспериментов.
    if (o.userData._dayLitMat && o.material === o.userData._nightUnlitMat) {
      o.material = o.userData._dayLitMat;
    }
    if (meshBlocksRoomLit(o)) {
      // Только слой 0: луна/солнце/навес. Комнатный свет (layer 1) не достаёт.
      o.layers.set(0);
      o.userData.exteriorNoRoomLit = true;
      // Стекло: Standard/Lambert ловят Spot → проём «как оконный свет». Basic — нет.
      if (o.userData._glassBasic) o.castShadow = false;
      if (!o.userData._glassBasic) {
        const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
        const isGlass = mats.some((m) => m?.transparent && (m.opacity ?? 1) < 0.4);
        if (isGlass && mats.some((m) => m.isMeshStandardMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial)) {
          const src = mats[0];
          o.material = new THREE.MeshBasicMaterial({
            color: src.color?.clone?.() ?? 0xb7d4e4,
            transparent: true,
            opacity: Math.min(0.12, src.opacity ?? 0.12),
            depthWrite: false,
            side: src.side ?? THREE.DoubleSide,
          });
          o.receiveShadow = false;
          o.castShadow = false;
          o.userData._glassBasic = true;
        }
      }
      return;
    }
    if (o.userData?.finish === "wall" && o.material && !o.userData?.overlay) {
      o.material.side = THREE.DoubleSide;
      o.layers.set(0);
      o.userData.exteriorNoRoomLit = true;
      return;
    }
    o.layers.enable(0);
    o.layers.enable(ROOM_LIT_LAYER);
    // Настил террасы/навеса — outdoorLit. Мебель в bucket тоже: иначе стол на
    // террасе не принимает уличный Spot (только слой 1, а outdoor на слое 2).
    if (o.userData?.outdoorLit || root?.name === "tour-furniture-bucket") {
      o.layers.enable(OUTDOOR_LIT_LAYER);
    }
  });
}

/** Больше не подсвечиваем стены emissive — DoubleSide сразу «жжёт» фасад с улицы. */
function syncWallInteriorGlow(_nightK) {}

const GLASS_DAY_COLOR = 0xb7d4e4;
/** Ночь: тёплый полутон — с улицы виден lit интерьер; не чёрный щит. */
const GLASS_NIGHT_COLOR = 0x2c2418;
const GLASS_NIGHT_OPACITY = 0.22;

/** Ночь: стекло полупрозрачное — свет комнаты читается с улицы через проём. */
function syncGlassNight(nightOn) {
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
    const glass = mats.some((m) => m?.transparent && (m.opacity ?? 1) < 0.45)
      || o.userData?._glassBasic
      || (o.userData?.roof && mats.some((m) => m?.transparent));
    if (!glass) return;
    for (const m of mats) {
      if (!m?.transparent) continue;
      if (!o.userData._glassDayOpacity) o.userData._glassDayOpacity = m.opacity ?? 0.12;
      if (m.color) {
        if (!o.userData._glassDayColor) o.userData._glassDayColor = m.color.getHex();
        m.color.setHex(nightOn ? GLASS_NIGHT_COLOR : (o.userData._glassDayColor || GLASS_DAY_COLOR));
      }
      // Раньше opacity 0.82 + почти чёрный цвет — с улицы «свет выключили».
      m.opacity = nightOn ? GLASS_NIGHT_OPACITY : (o.userData._glassDayOpacity || 0.12);
    }
  });
}

/** Топочная-standalone (не embed): лампы гасим, если не режим topo3. */
function syncTopoStandaloneLights() {
  if (!topochnayaGroup) return;
  const on = viewVariant === "topo3" && topochnayaGroup.visible;
  topochnayaGroup.traverse((o) => {
    if (!o.isLight) return;
    if (o.userData._topoBaseI == null) o.userData._topoBaseI = o.intensity;
    o.intensity = on ? (o.userData._topoBaseI || 0) : 0;
    o.visible = on;
  });
}

/**
 * Стены непрозрачны для комнатного света: улица не в ROOM_LIT_LAYER.
 * Свет «на улицу» только визуально через стекло окон/дверей (внутри lit).
 */
function sealExteriorFromRoomLights() {
  for (const o of [ground, groundBottom, groundRim, groundEdge]) {
    if (!o) continue;
    o.userData.exteriorNoRoomLit = true;
    o.layers.set(0);
  }
  applyRoomLitReceivers(scene);
}

/**
 * Ночь: интерьер только ROOM_LIT_LAYER — иначе луна/ambient (слой 0, без теней)
 * «пробивают» стены и выглядят как свет из окон.
 * День: слой 0+1 — солнце и небо снова в комнатах.
 */
function setInteriorReceivesWorldLight(daytime) {
  scene.traverse((o) => {
    if (!o.isMesh) return;
    if (o.userData?.tourGirl) return;
    if (o.userData?.exteriorNoRoomLit || meshBlocksRoomLit(o)) {
      o.layers.set(0);
      return;
    }
    if (daytime) {
      o.layers.enable(0);
      o.layers.enable(ROOM_LIT_LAYER);
    } else {
      o.layers.disable(0);
      o.layers.enable(ROOM_LIT_LAYER);
    }
  });
}

function syncOutdoorGroundNight(_nightOn) {
  sealExteriorFromRoomLights();
  setInteriorReceivesWorldLight(!_nightOn);
  syncGlassNight(!!_nightOn);
  syncTopoStandaloneLights();
}

function setRoomLightLayer(light, interior) {
  if (!light?.layers) return;
  if (interior) {
    light.layers.set(ROOM_LIT_LAYER);
  } else {
    // Улица/навес — не слой 0 (иначе заливает фасад), а OUTDOOR_LIT_LAYER.
    light.layers.set(OUTDOOR_LIT_LAYER);
  }
}

/**
 * Three.js считает Spot в NUM_SPOT_LIGHTS по visible+layers, не по intensity.
 * Выключенная лампа (1e-4) всё равно раздувает шейдер → Android useProgram invalid.
 */
function contributeRoomLamp(lamp, intensity, interior) {
  if (!lamp) return false;
  const on = intensity > LAMP_ON_EPS;
  if (!on) {
    lamp.intensity = 0;
    lamp.visible = false;
    lamp.layers.set(31);
    return false;
  }
  lamp.visible = true;
  setRoomLightLayer(lamp, interior);
  lamp.intensity = intensity;
  return true;
}

/** Телефон: оставить не больше N оконных Spot (остальные — park). */
function applyLiteDaylightCap() {
  if (!IS_LITE) return;
  const spots = activeDaylightSpotLights().filter((s) => s.visible && !s.userData._parkedNight);
  if (spots.length <= LITE_MAX_DAY_SPOTS) return;
  spots.sort((a, b) => (b.userData?.base || 0) - (a.userData?.base || 0));
  for (const s of spots.slice(LITE_MAX_DAY_SPOTS)) parkWindowDaylightSpot(s);
}

/**
 * День + экскурсия: в шейдере только TOUR_DAY_SPOT_POOL оконных Spot с тенью
 * у ближайших к камере проёмов. Остальные park (visible=false) — иначе
 * NUM_SPOT_LIGHTS × PCF на каждый пиксель роняет FPS при поворотах.
 * castShadow не переключаем. Ночь — assignNightShadowSpots, пул дня молчит.
 *
 * @param {boolean} [force]
 * @param {{ prewarm?: boolean }} [opts] prewarm — до клика «Экскурсия» (под busy):
 *   иначе первый пул на старте тура меняет NUM_SPOT_LIGHTS → перекомпиляция
 *   шейдеров и «пропали дом/трава» на секунды.
 */
function assignTourDaylightPool(force = false, opts = {}) {
  // Экскурсия — то же освещение, что осмотр. Смена числа видимых Spot
  // пересобирает шейдер (NUM_SPOT_LIGHTS) и на кадр гасит пол и траву.
  void force;
  void opts;
  return;
  if (IS_LITE) return;
  if (!tourActive && !opts.prewarm) return;
  const el = typeof sunElevation === "number" ? sunElevation : 20;
  const lampK = Math.max(0, Math.min(1, (4 - el) / 8));
  if (lampK > 0.08 || el < 3.5) {
    _tourDayPoolActive = false;
    _tourDayPoolKey = "";
    return;
  }
  const all = activeDaylightSpotLights();
  if (!all.length) return;
  captureDaylightSpotHomes(all.filter((s) => !s.userData?._parkedNight && daylightSpotStillAtWindow(s)));

  const cx = camera.position.x;
  const cy = camera.position.y;
  const cz = camera.position.z;
  const homes = [];
  for (const spot of all) {
    const wh = spot.userData?.windowHome;
    if (!wh) continue;
    const h = _nightHijackHomes?.get(spot.uuid);
    const x = wh.x;
    const y = wh.y;
    const z = wh.z;
    const dx = x - cx;
    const dy = y - cy;
    const dz = z - cz;
    homes.push({
      uuid: spot.uuid,
      x, y, z,
      tx: wh.tx ?? h?.tx ?? x,
      ty: wh.ty ?? h?.ty ?? 0.2,
      tz: wh.tz ?? h?.tz ?? z,
      distance: wh.distance ?? h?.distance ?? spot.userData._dayDistance ?? 9.5,
      base: spot.userData.base || 4,
      d2: dx * dx + dy * dy + dz * dz,
    });
  }
  if (!homes.length) return;
  homes.sort((a, b) => a.d2 - b.d2);
  const chosen = homes.slice(0, TOUR_DAY_SPOT_POOL);
  const key = chosen.map((h) => h.uuid).join(",");
  // syncInteriorLights делает unpark+setElevation, потом зовёт пул.
  // Same-key return только если кап реально на месте — иначе снова 28 Spot.
  const visWin = all.filter((s) => s.visible && !s.userData?._parkedNight).length;
  if (_tourDayPoolActive && key === _tourDayPoolKey && visWin <= TOUR_DAY_SPOT_POOL) return;
  _tourDayPoolKey = key;

  // Слоты — только Spot с castShadow (карты уже созданы при сборке).
  const slots = all.filter((s) => s.castShadow).slice(0, TOUR_DAY_SPOT_POOL);
  if (!slots.length) return;

  for (const s of all) parkWindowDaylightSpot(s);

  const night = Math.max(0, Math.min(1, (4 - el) / 8));
  const day = el > 4 ? Math.max(0.55, Math.min(1, el / 22)) : el > 0 ? 0.28 : 0.04;
  for (let i = 0; i < slots.length && i < chosen.length; i++) {
    const spot = slots[i];
    const home = chosen[i];
    const hCap = _nightHijackHomes?.get(spot.uuid);
    spot.position.set(home.x, home.y, home.z);
    spot.target.position.set(home.tx, home.ty, home.tz);
    spot.target.updateMatrixWorld();
    spot.distance = home.distance;
    if (spot.userData._dayDistance == null) spot.userData._dayDistance = home.distance;
    spot.angle = hCap?.angle ?? 0.78;
    spot.penumbra = hCap?.penumbra ?? 0.55;
    spot.decay = hCap?.decay ?? 1.4;
    if (spot.shadow) {
      spot.shadow.radius = hCap?.radius ?? 1.25;
      spot.shadow.bias = hCap?.bias ?? -0.00025;
      spot.shadow.normalBias = hCap?.normalBias ?? 0.02;
      if (spot.shadow.camera) {
        spot.shadow.camera.near = hCap?.near ?? 0.25;
        spot.shadow.camera.far = hCap?.far ?? 9;
        spot.shadow.camera.updateProjectionMatrix();
      }
    }
    spot.userData._parkedNight = false;
    spot.userData.nightSrcUuid = "";
    spot.visible = true;
    // Не все окна «interior»: терраса/навес — OUTDOOR_LIT_LAYER, иначе нет теней уличной мебели.
    const outdoor = !!spot.userData?.outdoor || !!spot.userData?.windowHome?.outdoor;
    setRoomLightLayer(spot, !outdoor);
    spot.intensity = Math.max(1e-4, home.base * day * (1 - night));
  }
  _tourDayPoolActive = true;
  // После смены слотов всегда bake — иначе тени мебели остаются со старых карт.
  if (renderer?.shadowMap) renderer.shadowMap.needsUpdate = true;
}

/** Выход из тура: снова все дневные окна (тени мебели на осмотре). */
function clearTourDaylightPool() {
  if (!_tourDayPoolActive && !_tourDayPoolKey) return;
  _tourDayPoolActive = false;
  _tourDayPoolKey = "";
  if (IS_LITE) return;
  const el = typeof sunElevation === "number" ? sunElevation : 20;
  const lampK = Math.max(0, Math.min(1, (4 - el) / 8));
  if (lampK > 0.08) return;
  unparkWindowDaylightSpots();
  if (_activeDaylightLit) _activeDaylightLit.setElevation(el);
  applyLiteDaylightCap();
  if (renderer?.shadowMap) renderer.shadowMap.needsUpdate = true;
}

/** Телефон: оставить не больше N потолочных Spot (outdoor/alwaysCeiling в приоритете). */
function applyLiteRoomSpotCap() {
  if (!IS_LITE) return;
  const on = roomCeilingLights.filter(
    (l) => lampBelongsToView(l) && l.visible && (l.intensity || 0) > LAMP_ON_EPS,
  );
  if (on.length <= LITE_MAX_ROOM_SPOTS) return;
  on.sort((a, b) => {
    const sa = (a.userData?.outdoor ? 2000 : 0) + (a.userData?.alwaysCeiling ? 200 : 0) + (a.intensity || 0);
    const sb = (b.userData?.outdoor ? 2000 : 0) + (b.userData?.alwaysCeiling ? 200 : 0) + (b.intensity || 0);
    return sb - sa;
  });
  for (const lamp of on.slice(LITE_MAX_ROOM_SPOTS)) {
    contributeRoomLamp(lamp, 0, !lamp.userData?.outdoor);
  }
}

function captureDaylightSpotHomes(spots) {
  if (_nightHijackHomes) return;
  _nightHijackHomes = new Map();
  for (const spot of spots) {
    _nightHijackHomes.set(spot.uuid, {
      px: spot.position.x,
      py: spot.position.y,
      pz: spot.position.z,
      tx: spot.target.position.x,
      ty: spot.target.position.y,
      tz: spot.target.position.z,
      distance: spot.distance,
      angle: spot.angle,
      penumbra: spot.penumbra,
      decay: spot.decay,
      mapSizeX: spot.shadow.mapSize.x,
      mapSizeY: spot.shadow.mapSize.y,
      near: spot.shadow.camera.near,
      far: spot.shadow.camera.far,
      bias: spot.shadow.bias,
      normalBias: spot.shadow.normalBias,
      radius: spot.shadow.radius,
    });
  }
}

function restoreDaylightSpotHomes(spots) {
  if (!_nightHijackHomes) {
    _nightHijackActive = false;
    return;
  }
  for (const spot of spots) {
    const h = _nightHijackHomes.get(spot.uuid);
    if (!h) continue;
    spot.position.set(h.px, h.py, h.pz);
    spot.target.position.set(h.tx, h.ty, h.tz);
    spot.target.updateMatrixWorld();
    spot.distance = h.distance;
    spot.angle = h.angle;
    spot.penumbra = h.penumbra;
    spot.decay = h.decay;
    spot.shadow.mapSize.set(h.mapSizeX, h.mapSizeY);
    spot.shadow.bias = h.bias;
    spot.shadow.normalBias = h.normalBias;
    spot.shadow.radius = h.radius;
    spot.shadow.camera.near = h.near;
    spot.shadow.camera.far = h.far;
    spot.shadow.camera.updateProjectionMatrix();
    spot.userData.nightSrcUuid = "";
    // Слой 1 (комнатный), не outdoor: иначе днём окна не светят интерьер.
    setRoomLightLayer(spot, true);
    spot.intensity = 1e-4;
  }
  _nightHijackActive = false;
}

function lampBelongsToView(lamp) {
  const id = lamp?.userData?.variantId;
  if (id == null || id === "") return true;
  return id === viewVariant;
}

function lampGroupVisible(lamp) {
  let p = lamp;
  while (p) {
    if (p.visible === false) return false;
    p = p.parent;
  }
  return true;
}

/** Ночные карты: гостиная, кухня, спальни, кабинет, терраса, навес. Не крыльцо. */
const NIGHT_SHADOW_POOL = 12;
const nightShadowSpots = [];
let nightShadowRoot = null;

function lampRoomTitle(lamp) {
  return String(lamp?.name || "").replace(/^room-light:/, "");
}

function isNightShadowHome(lamp) {
  const n = lampRoomTitle(lamp);
  if (/Крыльцо/i.test(n)) return false;
  if (lamp?.userData?.outdoor) return /^(Терраса|Навес)/i.test(n);
  if (/Коридор|Корридор|Ванн|С\/у|Гардероб|Кладов|Топоч|Котель|Постир|Прачеч|Тамбур|Прихож|Хоз/i.test(n)) return false;
  return /^(Гостиная|Кухня|Кабинет|Спальня|Мастер-спальня|Зал|Детская)/i.test(n);
}

function nightShadowLampList() {
  const homes = [
    ...visibleRoomCeilingLamps().filter(isNightShadowHome),
    ...visibleOutdoorCeilingLamps().filter(isNightShadowHome),
  ];
  homes.sort((a, b) => lampRoomTitle(a).localeCompare(lampRoomTitle(b), "ru"));
  return homes;
}

function ensureNightShadowPool() {
  if (IS_LITE || nightShadowSpots.length) return nightShadowSpots;
  nightShadowRoot = new THREE.Group();
  nightShadowRoot.name = "night-shadow-spots";
  scene.add(nightShadowRoot);
  for (let i = 0; i < NIGHT_SHADOW_POOL; i++) {
    const spot = new THREE.SpotLight(0xfff1de, 0, 4, 0.98, 0.86, 1.05);
    spot.name = `night-shadow:${i}`;
    spot.castShadow = true;
    spot.shadow.mapSize.set(1024, 1024);
    spot.shadow.bias = -0.00025;
    spot.shadow.normalBias = 0.02;
    spot.shadow.radius = 2.1;
    spot.shadow.camera.near = 0.25;
    spot.shadow.camera.far = 5.5;
    spot.shadow.camera.layers.enable(3);
    spot.shadow.camera.updateProjectionMatrix();
    const target = new THREE.Object3D();
    nightShadowRoot.add(spot);
    nightShadowRoot.add(target);
    spot.target = target;
    nightShadowSpots.push(spot);
    parkWindowDaylightSpot(spot);
  }
  return nightShadowSpots;
}

function parkNightShadowSpots() {
  for (const spot of nightShadowSpots) parkWindowDaylightSpot(spot);
}

/** Комнатные потолочные — кандидаты night-shadow (не softExterior у фасада). */
function visibleRoomCeilingLamps() {
  return roomCeilingLights.filter((lamp) => {
    if (lamp.userData?.outdoor) return false;
    if (lamp.userData?.softExterior) return false;
    if (!lampBelongsToView(lamp)) return false;
    return lampGroupVisible(lamp);
  });
}

/** Уличные (терраса / навес / крыльцо) — тоже нужны shadow-споты (стол, машины). */
function visibleOutdoorCeilingLamps() {
  return roomCeilingLights.filter((lamp) => {
    if (!lamp.userData?.outdoor) return false;
    if (!lampBelongsToView(lamp)) return false;
    return lampGroupVisible(lamp);
  });
}

/**
 * Приоритет shadow-спота.
 * Улица: терраса/навес (столы, машины). Дом: зал/кухня/спальни — не только гостиная.
 */
function lampShadowPriority(lamp) {
  const n = String(lamp?.name || "");
  if (lamp?.userData?.outdoor) {
    if (/Терраса|Навес/i.test(n)) return 5;
    if (/Крыльцо/i.test(n)) return 3;
    return 2;
  }
  if (lamp?.userData?.brightNight) return 4;
  if (/Гостиная|Кухня|Зал/i.test(n)) return 4;
  if (/Спальня|Мастер|Кабинет/i.test(n)) return 3;
  if (/Коридор|Холл|Прихож|Тамбур/i.test(n)) return 2;
  return 1;
}

/** Жадный farthest-point: стабильные точки по дому, с уклоном к комнатам со столами. */
function pickSpreadCeilingLamps(lamps, count) {
  if (!lamps.length || count <= 0) return [];
  const pool = lamps.slice().sort((a, b) => a.uuid.localeCompare(b.uuid));
  let cx = 0;
  let cz = 0;
  for (const l of pool) {
    cx += l.position.x;
    cz += l.position.z;
  }
  cx /= pool.length;
  cz /= pool.length;
  // Seed: гостиная/кухня ближе к центру, иначе просто центр.
  let seed = pool[0];
  let seedScore = -Infinity;
  for (const l of pool) {
    const dx = l.position.x - cx;
    const dz = l.position.z - cz;
    const score = lampShadowPriority(l) * 1e6 - (dx * dx + dz * dz);
    if (score > seedScore) {
      seedScore = score;
      seed = l;
    }
  }
  const picked = [seed];
  while (picked.length < count && picked.length < pool.length) {
    let best = null;
    let bestScore = -1;
    for (const cand of pool) {
      if (picked.includes(cand)) continue;
      let minD = Infinity;
      for (const p of picked) {
        const dx = cand.position.x - p.position.x;
        const dz = cand.position.z - p.position.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < minD) minD = d2;
      }
      // +priority: чуть тянем shadow-споты к залам/кухням со столами.
      const score = Math.sqrt(minD) + lampShadowPriority(cand) * 2.5;
      if (score > bestScore) {
        bestScore = score;
        best = cand;
      }
    }
    if (!best) break;
    picked.push(best);
  }
  return picked;
}

/** Оконный спот всё ещё в проёме (не уехал на потолок). */
function daylightSpotStillAtWindow(spot) {
  if (!spot?.position) return true;
  // Окно у перемычки (~2.3–2.45); подвесы гостиной ~2.7; обычный потолок ~3.4.
  if (spot.position.y < 2.55) return true;
  const home = spot.userData?.windowHome;
  if (!home) return false;
  const dx = spot.position.x - home.x;
  const dy = spot.position.y - home.y;
  const dz = spot.position.z - home.z;
  return dx * dx + dy * dy + dz * dz < 0.5;
}

/** Убрать оконный Spot из проёма (не светит и не «пылит» у окна). */
function parkWindowDaylightSpot(c) {
  if (!c?.isSpotLight) return;
  c.userData.nightSrcUuid = "";
  c.userData._parkedNight = true;
  c.intensity = 0;
  c.visible = false;
  // distance=0 → Three.js полностью отсекает вклад спота.
  if (c.userData._dayDistance == null) c.userData._dayDistance = c.distance;
  c.distance = 0;
  c.position.set(0, -80, 0);
  if (c.target) {
    c.target.position.set(0, -81, 0);
    c.target.updateMatrixWorld();
  }
  // Слой 31 — никто не принимает (ни интерьер, ни фасад).
  c.layers.set(31);
}

/**
 * Ночь: погасить оконные Spot в проёмах.
 * keepShadowCasters — не трогать Spot с castShadow (их уводят на потолок для теней мебели).
 */
function killAllWindowDaylightSpots(keepShadowCasters = false) {
  const groups = typeof allTourDaylights !== "undefined" && allTourDaylights
    ? allTourDaylights
    : (_activeDaylightLit ? [_activeDaylightLit] : []);
  const killOne = (c) => {
    if (!c?.isSpotLight) return;
    if (keepShadowCasters && c.castShadow) return;
    parkWindowDaylightSpot(c);
  };
  for (const d of groups) {
    const root = d?.object;
    if (!root) continue;
    root.traverse((c) => killOne(c));
  }
  // Страховка: любой Spot с windowHome в сцене (вдруг не в группе).
  scene.traverse((c) => {
    if (c?.isSpotLight && c.userData?.windowHome) killOne(c);
  });
}

/** День: вернуть оконные Spot в проёмы после ночной парковки. */
function unparkWindowDaylightSpots() {
  const groups = typeof allTourDaylights !== "undefined" && allTourDaylights
    ? allTourDaylights
    : (_activeDaylightLit ? [_activeDaylightLit] : []);
  const unparkOne = (c) => {
    if (!c?.isSpotLight || !c.userData._parkedNight) return;
    const home = c.userData.windowHome;
    const h = _nightHijackHomes?.get(c.uuid);
    if (home) c.position.set(home.x, home.y, home.z);
    else if (h) c.position.set(h.px, h.py, h.pz);
    if (h) c.target.position.set(h.tx, h.ty, h.tz);
    else if (home) {
      // Цель по умолчанию — в комнату от окна (как при создании).
      c.target?.position?.set(home.x, 0.2, home.z);
    }
    c.target?.updateMatrixWorld?.();
    if (c.userData._dayDistance != null) c.distance = c.userData._dayDistance;
    c.userData._parkedNight = false;
    c.visible = true;
    const outdoor = !!c.userData?.outdoor || !!c.userData?.windowHome?.outdoor;
    setRoomLightLayer(c, !outdoor);
  };
  for (const d of groups) {
    const root = d?.object;
    if (!root) continue;
    root.traverse((c) => unparkOne(c));
  }
  scene.traverse((c) => {
    if (c?.isSpotLight && c.userData?.windowHome) unparkOne(c);
  });
}

function assignNightShadowSpots(force = false) {
  const spots = ensureNightShadowPool();
  if (!spots.length) return;
  const chosen = nightShadowLampList();
  const key = [
    spots.map((s) => s.uuid).join(","),
    chosen.map((l) => l.uuid).join("|"),
  ].join(";");
  if (!force && key && key === _nightShadowAssignedKey && _nightHijackActive) return;
  _nightShadowAssignedKey = key;

  for (const spot of spots) {
    spot.userData.nightSrcUuid = "";
    spot.intensity = 1e-4;
  }

  for (let i = 0; i < spots.length; i++) {
    const spot = spots[i];
    const src = chosen[i] || null;
    if (!src) {
      parkWindowDaylightSpot(spot);
      continue;
    }
    const isOutdoor = !!src.userData?.outdoor;
    spot.userData.nightSrcUuid = src.uuid;
    spot.userData._parkedNight = false;
    spot.userData._nightOutdoor = isOutdoor;
    spot.visible = true;
    // Та же точка, что у плафона — мягкая тень сверху (дом или навес).
    spot.position.copy(src.position);
    setRoomLightLayer(spot, !isOutdoor);
    const floorY = src.userData.floorY ?? (isOutdoor ? 0.065 : 0.57);
    const drop = Math.max(0.9, spot.position.y - floorY);
    // Без span конус 0.98 с penumbra 0.86 светит ярко только в круге ~0,4 м:
    // у стен мастер-спальни тень пропадает, в центре есть. Кроем дальний угол.
    const span = Math.max(1.8, src.userData.roomSpan || (isOutdoor ? 3.4 : 3.0));
    const umbra = Math.atan(span / drop);
    const penumbra = isOutdoor ? 0.35 : 0.18;
    const angle = Math.min(1.2, umbra / Math.max(0.55, 1 - penumbra) + 0.03);
    const reach = Math.hypot(span, drop) + 0.8;
    spot.target.position.set(src.position.x, floorY + 0.05, src.position.z);
    spot.target.updateMatrixWorld();
    spot.distance = reach;
    spot.angle = angle;
    spot.penumbra = penumbra;
    spot.decay = 1.02;
    if (spot.shadow) {
      spot.shadow.radius = isOutdoor ? 1.6 : 1.15;
      spot.shadow.normalBias = isOutdoor ? 0.02 : 0.008;
      if (spot.shadow.camera) {
        spot.shadow.camera.near = 0.12;
        spot.shadow.camera.far = reach;
        spot.shadow.camera.updateProjectionMatrix();
      }
    }
  }
  _nightHijackActive = true;
  if (renderer?.shadowMap) {
    if (tourActive) enqueueTourShadowRefresh();
    else enqueueInspectShadowRefresh();
  }
}

function syncInteriorNightShadow(lampK = _nightShadowLampK) {
  _nightShadowLampK = lampK;
  const nightOn = lampK > NIGHT_SET_K;
  const spots = nightShadowSpots;

  if (!nightOn) {
    _lightDumpSent = false;
    if (nightShadowSpots.some((s) => s.visible)) {
      parkNightShadowSpots();
      if (renderer?.shadowMap) {
        if (tourActive) enqueueTourShadowRefresh();
        else enqueueInspectShadowRefresh();
      }
    }
    _nightHijackActive = false;
    unparkWindowDaylightSpots();
    applyLiteDaylightCap();
    syncOutdoorGroundNight(false);
    for (const lamp of roomCeilingLights) {
      if (!lampBelongsToView(lamp)) {
        contributeRoomLamp(lamp, 0, true);
        continue;
      }
      const target = lamp.userData.targetIntensity ?? ceilingLampIntensity(lamp, lampK);
      lamp.distance = roomLampDistance(lamp);
      lamp.decay = lamp.userData?.outdoor ? 1.1 : ROOM_LIGHT_DECAY;
      if (lamp.isSpotLight) {
        const fy = lamp.userData?.floorY ?? 0.57;
        if (lamp.userData?.outdoor) {
          const toFloor = Math.max(1.5, lamp.position.y - fy);
          lamp.distance = Math.min(toFloor + 1.1, 7.2);
          lamp.angle = 1.05;
          lamp.penumbra = 0.95;
        } else if (lamp.userData?.softExterior) {
          lamp.angle = 0.72;
          lamp.penumbra = 0.82;
        } else {
          lamp.angle = ROOM_SPOT_ANGLE;
          lamp.penumbra = ROOM_SPOT_PENUMBRA;
        }
        if (!lamp.userData?.softExterior) {
          lamp.target.position.set(lamp.position.x, fy + 0.04, lamp.position.z);
          lamp.target.updateMatrixWorld();
        }
      }
      contributeRoomLamp(lamp, target, !lamp.userData?.outdoor);
      syncFixtureGlow(lamp);
    }
    applyLiteRoomSpotCap();
    syncWallInteriorGlow(0);
    if (renderer?.shadowMap && !tourActive) renderer.shadowMap.autoUpdate = false;
    return;
  }

  // Ночь: оконные Spot в парковку. Тени — отдельный пул на потолках выбранных комнат.
  killAllWindowDaylightSpots(false);
  if (!IS_LITE) assignNightShadowSpots(true);
  if (!_lightDumpSent) {
    _lightDumpSent = true;
    queueMicrotask(() => dumpLightsToServer(`night-sync:${viewVariant}`));
  }

  // Средняя по обычным комнатам (не alwaysCeiling — они ярче и задирают refI).
  let refI = 0;
  let n = 0;
  for (const lamp of roomCeilingLights) {
    if (!lampBelongsToView(lamp) || lamp.userData?.outdoor || lamp.userData?.alwaysCeiling) continue;
    const t = lamp.userData.targetIntensity ?? ceilingLampIntensity(lamp, lampK);
    if (t > 0.2) {
      refI += t;
      n += 1;
    }
  }
  refI = n ? refI / n : 4;

  sealExteriorFromRoomLights();
  syncOutdoorGroundNight(true);

  // Fill без castShadow «пробивает» стол/машину. Под shadow-спотом fill = 0
  // (и в доме, и на террасе/навесе). Плафон lit по targetIntensity.
  const shadowPaired = new Set();
  for (const spot of spots) {
    if (!spot.castShadow) continue;
    const srcUuid = spot.userData?.nightSrcUuid;
    if (!srcUuid) continue;
    shadowPaired.add(srcUuid);
    const src = roomCeilingLights.find((l) => l.uuid === srcUuid);
    const t = src
      ? (src.userData.targetIntensity ?? ceilingLampIntensity(src, lampK))
      : refI;
    const outdoorBoost = src?.userData?.outdoor ? NIGHT_OUTDOOR_BOOST : 1;
    spot.intensity = Math.min(
      src?.userData?.outdoor ? NIGHT_OUTDOOR_MAX : NIGHT_SPOT_MAX,
      Math.max(1.2, t * NIGHT_SPOT_K * outdoorBoost),
    );
    spot.visible = true;
    setRoomLightLayer(spot, !src?.userData?.outdoor);
  }

  for (const lamp of roomCeilingLights) {
    if (!lampBelongsToView(lamp)) {
      contributeRoomLamp(lamp, 0, true);
      continue;
    }
    lamp.distance = roomLampDistance(lamp);
    lamp.decay = lamp.userData?.outdoor
      ? 1.1
      : (lamp.userData?.brightNight ? 1.1 : ROOM_LIGHT_DECAY);
    if (lamp.isSpotLight) {
      if (lamp.userData?.outdoor) {
        lamp.angle = 1.05;
        lamp.penumbra = 0.95;
      } else if (lamp.userData?.softExterior) {
        lamp.angle = 0.72;
        lamp.penumbra = 0.82;
      } else {
        lamp.angle = ROOM_SPOT_ANGLE;
        lamp.penumbra = ROOM_SPOT_PENUMBRA;
      }
      const fy = lamp.userData?.floorY ?? 0.57;
      // softExterior: цель уже смещена внутрь при создании — не сбрасывать на вертикаль.
      if (!lamp.userData?.softExterior) {
        lamp.target.position.set(lamp.position.x, fy + 0.04, lamp.position.z);
        lamp.target.updateMatrixWorld();
      }
    }
    const t = lamp.userData.targetIntensity ?? ceilingLampIntensity(lamp, lampK);
    const interior = !lamp.userData?.outdoor;
    // Под shadow-спотом — лёгкий fill (не 0): тень есть, но не угольно-чёрная.
    if (shadowPaired.has(lamp.uuid)) {
      const soft = Math.min(
        lamp.userData?.outdoor ? NIGHT_OUTDOOR_MAX * 0.35 : NIGHT_POINT_MAX * 0.35,
        Math.max(1e-4, t * NIGHT_SHADOW_FILL_K),
      );
      contributeRoomLamp(lamp, soft, interior);
      syncFixtureGlow(lamp);
      continue;
    }
    if (lamp.userData?.outdoor) {
      // Улица без своей shadow-карты — слабее, чтобы не замыть соседний shadow-спот.
      const fy = lamp.userData?.floorY ?? 0.065;
      const toFloor = Math.max(1.5, (lamp.position?.y ?? 3) - fy);
      lamp.distance = Math.min(toFloor + 1.4, 5.6);
      if (lamp.isSpotLight) {
        lamp.angle = 1.1;
        lamp.penumbra = 0.95;
        lamp.target.position.set(lamp.position.x, fy + 0.02, lamp.position.z);
        lamp.target.updateMatrixWorld();
      }
      contributeRoomLamp(
        lamp,
        Math.min(NIGHT_OUTDOOR_MAX * 0.55, Math.max(1e-4, t * NIGHT_OUTDOOR_BOOST * 0.5)),
        false,
      );
      syncFixtureGlow(lamp);
      continue;
    }
    // alwaysCeiling / brightNight — своя яркость; остальные — мягкая заливка.
    let fill = (lamp.userData?.alwaysCeiling || lamp.userData?.brightNight)
      ? t * 0.65
      : (t > 0.2 ? refI * NIGHT_FILL_K : t);
    // У наружной стены — не разгонять fill до «оконного» блика на откосе.
    if (lamp.userData?.softExterior) fill *= 0.62;
    const cap = lamp.userData?.brightNight
      ? NIGHT_POINT_MAX * 1.15
      : (lamp.userData?.softExterior ? NIGHT_POINT_MAX * 0.45 : NIGHT_POINT_MAX);
    contributeRoomLamp(lamp, Math.min(cap, Math.max(1e-4, fill)), true);
    syncFixtureGlow(lamp);
  }
  applyLiteRoomSpotCap();
  syncWallInteriorGlow(lampK);

  if (renderer?.shadowMap) {
    // Никогда autoUpdate в туре: каждый кадр × (солнце + spot-тени) = фриз и «пропало солнце».
    // Карты ставит assignNightShadowSpots в очередь, не все сразу.
    renderer.shadowMap.autoUpdate = false;
  }
}

function variantIdForLightBucket(b) {
  // bucket часто = вложенная группа дома (buildVariantD: houseGroup ⊂ variant2Group),
  // а не корень варианта. Без обхода родителей id=null → лампы чужого плана
  // всегда visible и светят «из окон» соседнего варианта (Прихожая V2 у окна 3.1d).
  let cur = b;
  while (cur) {
    // Явная метка (A vs A2 в одном variant2Group).
    const hint = cur.userData?.variantIdHint;
    if (hint) return hint;
    if (cur === variantD2Group) return "vd1";
    if (cur === variantD3Group) return "vd3";
    if (cur === variantD4Group) return "vd4";
    if (cur === variantD6Group) return "vd6";
    if (cur === variant31Group) return "v31";
    if (cur === variant31aGroup) return "v31a";
    if (cur === variant31bGroup) return "v31b";
    if (cur === variant31cGroup) return "v31c";
    if (cur === variant31dGroup) return "v31d";
    if (cur === variantBGroup) return "vb";
    if (cur === variantCGroup) return "vc";
    if (cur === variant2Group) return "v2";
    if (cur === topochnayaGroup) return "topo3";
    cur = cur.parent;
  }
  // shared/northDrive и т.п. — без привязки (всегда в сцене).
  return null;
}

/** Reach ≈ до пола+хвост затухания. Фасад снаружи не светится — слой ROOM_LIT_LAYER. */
function roomLampDistance(lamp) {
  const floorY = lamp?.userData?.floorY ?? 0.57;
  const drop = Math.max(1.2, (lamp?.position?.y ?? 3.2) - floorY);
  if (lamp?.userData?.outdoor) {
    // Плафон на софите: конус должен дойти до настила, даже у конька крыльца.
    return Math.min(7.2, Math.max(4.0, drop + 0.9));
  }
  // Хвост за полом — плавное гашение дальше, без резкого обрыва.
  const need = drop + 1.35;
  return Math.min(6.4, Math.max(need, 3.6));
}

/** Видимый потолочный светильник. Не MeshBasic — иначе «висит в небе» поверх сцены. */
function addCeilingFixtureMesh(parent, e, y, n, outdoor = false) {
  const g = new THREE.Group();
  g.name = outdoor ? "ceiling-fixture-outdoor" : "ceiling-fixture";
  g.position.set(e, y, n);
  const R = outdoor ? 0.16 : 0.11;
  const canH = outdoor ? 0.05 : 0.034;
  const hous = new THREE.Mesh(
    new THREE.CylinderGeometry(R + 0.022, R + 0.035, canH, 20),
    new THREE.MeshLambertMaterial({ color: 0x2a2a28 }),
  );
  hous.position.y = canH * 0.4;
  hous.castShadow = false;
  hous.receiveShadow = false;
  const diff = new THREE.Mesh(
    new THREE.CylinderGeometry(R, R, 0.016, 20),
    new THREE.MeshStandardMaterial({
      color: 0xf2ebe0,
      emissive: new THREE.Color(0xffe6c4),
      emissiveIntensity: 0.55,
      roughness: 0.85,
      metalness: 0,
      depthTest: true,
      depthWrite: true,
    }),
  );
  diff.position.y = -0.012;
  diff.castShadow = false;
  diff.receiveShadow = false;
  diff.name = "ceiling-fixture-diffuser";
  g.add(hous, diff);
  g.userData.diffuser = diff;
  g.userData.outdoorFixture = !!outdoor;
  if (outdoor) {
    g.userData.exteriorNoRoomLit = true;
    g.traverse((o) => {
      if (o.isMesh) o.layers.set(0);
    });
  } else {
    // Только слой 1: с улицы не рисуем (камера всё равно enable(1), но стены/потолок режут depth).
    g.traverse((o) => {
      if (!o.isMesh) return;
      o.layers.set(ROOM_LIT_LAYER);
    });
  }
  parent.add(g);
  return g;
}

function syncFixtureGlow(lamp) {
  const fix = lamp?.userData?.fixture;
  if (!fix?.userData?.diffuser) return;
  const want = lamp.userData?.targetIntensity ?? lamp.intensity ?? 0;
  const lit = want > 0.2 || (lamp.intensity || 0) > 0.2 || !!lamp.userData?.alwaysCeiling;
  const diff = fix.userData.diffuser;
  if (diff.material?.emissiveIntensity != null) {
    diff.material.emissiveIntensity = lit
      ? (fix.userData.outdoorFixture ? 0.7 : 0.5)
      : 0.04;
  }
  if (diff.material?.color) {
    diff.material.color.setHex(lit ? 0xf2ebe0 : 0x3a3834);
  }
  // Корпус на месте и днём, и ночью, с любого ракурса. Гаснет только рассеиватель.
  // Снятая крыша: корпус не рисуем, Spot остаётся.
  const roofOn = !roofToggle || roofToggle.checked;
  fix.visible = roofOn;
}

function addOneRoomCeilingLamp(group, name, cx, cy, floorY, lightY, dist, intensity, alwaysCeiling = false, outdoor = false, softExterior = false, brightNight = false, roomSpan = 0) {
  // softExterior у вост. фасада: цель смещаем внутрь (−x), конус не моет откос окна.
  const aimCx = softExterior && !outdoor ? cx - 0.65 : cx;
  const [e, n] = planToWorld(cx, cy);
  const [ae, an] = planToWorld(aimCx, cy);
  // Дневные «служебные» комнаты — чуть ярче, иначе за окном их не видно.
  const dim = outdoor ? 0.95 : (alwaysCeiling ? Math.max(ROOM_LIGHT_DIM, 0.72) : ROOM_LIGHT_DIM);
  let baseI = intensity * dim * ROOM_LIGHT_INTEN_SCALE;
  // У наружных стен — слабее и короче, иначе откос окна «как оконный свет».
  if (softExterior && !outdoor) baseI *= 0.55;
  if (brightNight && !outdoor) baseI *= 1.35;
  const maxReach = outdoor ? 7.2 : (brightNight ? 6.4 : (softExterior ? 3.2 : ROOM_LIGHT_DIST));
  const reach = THREE.MathUtils.clamp(
    Number.isFinite(dist) ? dist : (outdoor ? 4.2 : ROOM_LIGHT_DIST),
    outdoor ? 3.6 : (softExterior ? 2.6 : 3.2),
    maxReach,
  );
  // Spot вниз. softExterior — чуть уже, цель внутрь от фасада.
  const angle = outdoor ? 1.05 : (softExterior ? 0.72 : ROOM_SPOT_ANGLE);
  const penumbra = outdoor ? 0.95 : (softExterior ? 0.82 : ROOM_SPOT_PENUMBRA);
  const lamp = new THREE.SpotLight(
    0xfff1de,
    1e-4,
    reach,
    angle,
    penumbra,
    outdoor ? 1.1 : (brightNight ? 1.1 : ROOM_LIGHT_DECAY),
  );
  lamp.position.set(e, lightY, n);
  lamp.castShadow = false;
  const aim = new THREE.Object3D();
  aim.position.set(ae, floorY + 0.04, an);
  group.add(aim);
  lamp.target = aim;
  setRoomLightLayer(lamp, !outdoor);
  lamp.userData.roomLight = true;
  lamp.userData.outdoor = !!outdoor;
  lamp.userData.softExterior = !!softExterior;
  lamp.userData.brightNight = !!brightNight;
  lamp.userData.baseIntensity = baseI;
  lamp.userData.intenScaled = true;
  lamp.userData.lightDistance = reach;
  lamp.userData.floorY = floorY;
  // Горизонталь от лампы до дальнего угла комнаты: ночной shadow-конус кроет весь пол.
  if (roomSpan > 0.4) lamp.userData.roomSpan = roomSpan;
  // Гардероб, кладовая и прочие комнаты без окна и входной двери: потолок и днём.
  lamp.userData.alwaysCeiling = !!alwaysCeiling;
  lamp.userData.variantId = group.userData.variantId;
  lamp.name = `room-light:${name || "room"}`;
  group.add(lamp);
  roomCeilingLights.push(lamp);
  // Плафон всегда; видимость внутри дома — syncFixtureGlow (с улицы скрыт).
  lamp.userData.fixture = addCeilingFixtureMesh(group, e, lightY, n, outdoor);
  if (!outdoor && lamp.userData.fixture) lamp.userData.fixture.visible = false;
}

function addRoomCeilingLights(rooms, opts = {}) {
  if (!rooms?.length || !bucket) return;
  const floorFallback = opts.floorY;
  const ceilFallback = opts.ceilY;
  const roomH = opts.roomH ?? 2.95;
  const group = new THREE.Group();
  group.name = "room-ceiling-lights";
  group.userData.variantId = variantIdForLightBucket(bucket);
  for (const room of rooms) {
    let name;
    let floorY;
    let lightY;
    if (Array.isArray(room)) {
      name = String(room[0] || "");
      if (ROOM_LIGHT_SKIP.test(name)) continue;
      const x0 = room[1];
      const y0 = room[2];
      const x1 = room[3];
      const y1 = room[4];
      floorY = room[5] ?? floorFallback ?? 0.5;
      lightY = ceilFallback != null
        ? ceilFallback - 0.12
        : floorY + Math.min(roomH, 3.05) - 0.08;
      const boxes = room[8] || [[x0, y0, x1, y1]];
      let placed = 0;
      for (const [a, b, c, d] of boxes) {
        const bx0 = Math.min(a, c);
        const by0 = Math.min(b, d);
        const bx1 = Math.max(a, c);
        const by1 = Math.max(b, d);
        const aa = (bx1 - bx0) * (by1 - by0);
        if (aa < 0.35) continue; // совсем крошки пропускаем
        const cx = (bx0 + bx1) / 2;
        const cy = (by0 + by1) / 2;
        let span = 0;
        for (const px of [bx0, bx1]) {
          for (const py of [by0, by1]) span = Math.max(span, Math.hypot(px - cx, py - cy));
        }
        addOneRoomCeilingLamp(group, name, cx, cy, floorY, lightY, ROOM_LIGHT_DIST, 14, false, false, false, false, span);
        placed += 1;
      }
      // если boxes пустые/крошечные — одна точка по габариту комнаты
      if (!placed) {
        const cx = room[6] ?? (x0 + x1) / 2;
        const cy = room[7] ?? (y0 + y1) / 2;
        addOneRoomCeilingLamp(group, name, cx, cy, floorY, lightY, 4.5, 14);
      }
    } else if (room && Number.isFinite(room.x) && Number.isFinite(room.y)) {
      name = String(room.name || "");
      const outdoor = !!room.outdoor;
      // Явные outdoor (парковка/навес) — не режем SKIP; авто-полюса двора по-прежнему skip.
      if (!outdoor && ROOM_LIGHT_SKIP.test(name)) continue;
      floorY = room.floorY ?? floorFallback ?? 0.57;
      lightY = room.lightY ?? (ceilFallback != null ? ceilFallback - 0.12 : floorY + roomH - 0.08);
      const dist = room.distance ?? (outdoor ? 4.0 : ROOM_LIGHT_DIST);
      addOneRoomCeilingLamp(
        group, name, room.x, room.y, floorY, lightY, dist,
        room.intensity ?? 14, room.alwaysCeiling, outdoor, !!room.softExterior, !!room.brightNight,
        Number.isFinite(room.span) ? room.span : 0,
      );
    }
  }
  // В roomLightsRoot, но visible только у активного варианта (см. syncRoomLightGroupsVisible).
  // Иначе все собранные дома × PointLight тоже упираются в MAX_VERTEX_UNIFORM_VECTORS.
  group.visible = false;
  group.userData.roomLightGroup = true;
  if (group.children.length) {
    roomLightsRoot.add(group);
    roomLightGroups.push(group);
  }
  _nightShadowAssignedKey = "";
}

function syncRoomLightGroupsVisible() {
  for (const g of roomLightGroups) {
    const id = g.userData.variantId;
    const on = id == null || id === "" || id === viewVariant;
    g.visible = on;
    // Чужие: visible=false + слой 31 — иначе даже 1e-4 попадает в NUM_SPOT_LIGHTS
    // при ошибке visible на группе (Android / слабый GL).
    if (!on) {
      for (const c of g.children) {
        if (c?.isLight) {
          c.intensity = 0;
          c.visible = false;
          c.layers.set(31);
        }
      }
    }
  }
}

/** Точка на потолке над камерой (следует в экскурсии). */
function placeTourFollowCeilingLight() {
  if (!tourHeadLight) return;
  tourHeadLight.position.set(
    camera.position.x,
    camera.position.y + TOUR_FOLLOW_CEIL_ABOVE_EYE,
    camera.position.z
  );
}

/**
 * Один набор оконных Spot visible (остальные hidden).
 * Нельзя держать все наборы visible: Spot+shadow × варианты →
 * VERTEX uniforms > MAX_VERTEX_UNIFORM_VECTORS(1024), дом/трава не рисуются.
 */
function armDaylightForVariant() {
  if (typeof allTourDaylights === "undefined" || !allTourDaylights) return;
  // A/A2 тоже: иначе внутри нет оконных Spot → нет теней мебели днём и ночью.
  const keep = viewVariant === "v2" || viewVariant === "d2"
    || viewVariant === "vd1" || viewVariant === "vd3" || viewVariant === "vd4" || viewVariant === "vd6"
    || viewVariant === "v31" || viewVariant === "v31a" || viewVariant === "v31b"
    || viewVariant === "v31c" || viewVariant === "v31d";
  const active = keep ? activeDaylight() : null;
  if (active === _activeDaylightLit) return;
  if (_nightHijackActive && _activeDaylightLit) {
    restoreDaylightSpotHomes(activeDaylightSpotLights());
  }
  _nightHijackHomes = null;
  if (_activeDaylightLit) {
    _activeDaylightLit.object.visible = false;
    _activeDaylightLit.dim();
  }
  if (active) {
    active.dim();
    active.object.visible = true;
  }
  _activeDaylightLit = active;
}

/** Днём alwaysCeiling слабо — иначе заливает солнечную тень в глухих комнатах. */
const ALWAYS_CEILING_DAY_K = 0.11;

/** Яркость потолочной точки: alwaysCeiling (санузел/гардероб/…) не гаснет днём. */
function ceilingLampIntensity(lamp, lampK) {
  let base = lamp.userData.baseIntensity || 4;
  // Подхватить старые лампы без candela-scale (иначе ночь «тёмная»).
  if (!lamp.userData.intenScaled && base < 40) {
    base *= ROOM_LIGHT_INTEN_SCALE;
    lamp.userData.baseIntensity = base;
    lamp.userData.intenScaled = true;
  }
  // Глухие комнаты: днём приглушить (floor), к ночи — до полной.
  // Комнаты с окном и улица: в шейдере только вместе с ночным набором.
  // Раньше яркость росла с el < 4°, а окна гасли лишь при lampK > 0.08 —
  // третий NUM_SPOT_LIGHTS, его prewarm не собирал.
  if (!lamp.userData.alwaysCeiling && !(lampK > NIGHT_SET_K)) return 0;
  const k = lamp.userData.alwaysCeiling
    ? Math.max(ALWAYS_CEILING_DAY_K, lampK)
    : lampK;
  return Math.max(1e-4, base * k);
}

/** День → свет из окон и входных дверей; комнаты без них — потолок всегда; вечер → потолок везде. */
function syncInteriorLights(force = false) {
  const el = typeof sunElevation === "number" ? sunElevation : 20;
  if (tourActive) placeTourFollowCeilingLight();
  const lampK = Math.max(0, Math.min(1, (4 - el) / 8));
  const nightOn = lampK > NIGHT_SET_K;
  // Ночь: оконные Spot гасим. Карты теней — пул night-shadow, не проёмы.
  if (nightOn) killAllWindowDaylightSpots(false);
  // Не гонять все лампы каждый кадр на закате — только при заметном сдвиге высоты.
  const nightSetFlip = Number.isFinite(_interiorLightEl)
    && nightOn !== (Math.max(0, Math.min(1, (4 - _interiorLightEl) / 8)) > NIGHT_SET_K);
  if (!force && !nightSetFlip && Number.isFinite(_interiorLightEl) && Math.abs(el - _interiorLightEl) < 0.4) {
    if (nightOn) syncInteriorNightShadow(lampK);
    return;
  }
  _interiorLightEl = el;

  // Потолочные с окном/входной дверью: гаснут выше ~4°, полная яркость к −4°.
  // Без них (гардероб, кладовая) — потолок и днём.
  syncRoomLightGroupsVisible();
  for (const lamp of roomCeilingLights) {
    if (!lampBelongsToView(lamp)) {
      contributeRoomLamp(lamp, 0, true);
      continue;
    }
    lamp.distance = roomLampDistance(lamp);
    lamp.userData.targetIntensity = ceilingLampIntensity(lamp, lampK);
    contributeRoomLamp(lamp, lamp.userData.targetIntensity, !lamp.userData?.outdoor);
  }
  if (_activeDaylightLit) {
    if (nightOn) {
      // Не давать setElevation зажечь окна ночью (shadow-споты оживит night-shadow).
      _activeDaylightLit.dim();
      killAllWindowDaylightSpots(false);
    } else {
      unparkWindowDaylightSpots();
      _activeDaylightLit.setElevation(el);
      applyLiteDaylightCap();
    }
  }
  syncInteriorNightShadow(lampK);
  applyLiteRoomSpotCap();

  if (tourHeadLight) {
    tourHeadLight.intensity = 1e-4;
  }
  tourLightingArmed = true;
}

/** Очередь смены освещения день↔ночь — по кадрам, с прогресс-баром (без длинного фриза). */
const interiorLightJobs = [];
/** Пока собираем второй набор шейдеров, кадр не рисуем — иначе вспыхнет чужое время суток. */
let _holdFrameRender = false;
let _bootPictureHeld = false;
/** Пользователь уже крутил вид, пока шла загрузка: финальный placeCamera его не сбрасывает. */
let _bootUserOrbited = false;
/** Пока прогрев дня/ночи держит другой набор ламп, живой кадр рисует это время. */
let _prewarmDisplayEl = null;
let _prewarmCompileEl = null;
let _prewarmTarget = null;
let _girlShadowAt = 0;
const _girlShadowPos = new THREE.Vector3();
let _girlShadowPosInit = false;
let _interiorLightBusy = false;
let _lastLampK = NaN;
let _pendingShadowOn = false; // unused: castShadow больше не гасим на ночь

function clearInteriorLightJobs() {
  interiorLightJobs.length = 0;
  _interiorLightBusy = false;
}

function pumpInteriorLightJobs(budgetMs = 4) {
  if (!interiorLightJobs.length) return;
  const t0 = performance.now();
  while (interiorLightJobs.length && performance.now() - t0 < budgetMs) {
    const job = interiorLightJobs.shift();
    try { job(); } catch (err) { console.warn("light job", err); }
  }
  if (!interiorLightJobs.length) _interiorLightBusy = false;
}

/**
 * Смена дня/ночи — только intensity, без прогресс-бара.
 * (В экскурсии ×60 режим часто пересекает порог — оверлей мелькал бы постоянно.)
 */
function scheduleInteriorLights(force = false) {
  const el = typeof sunElevation === "number" ? sunElevation : 20;
  if (tourActive) placeTourFollowCeilingLight();
  syncRoomLightGroupsVisible();
  const lampK = Math.max(0, Math.min(1, (4 - el) / 8));
  const smallStep = Number.isFinite(_interiorLightEl) && Math.abs(el - _interiorLightEl) < 0.4;
  const modeFlip = Number.isFinite(_lastLampK) && Math.abs(lampK - _lastLampK) >= 0.25;
  const nightOn = lampK > NIGHT_SET_K;
  const setFlip = Number.isFinite(_lastLampK) && nightOn !== (_lastLampK > NIGHT_SET_K);
  if (!force && smallStep && !modeFlip && !setFlip) return;

  // Одним вызовом, до кадра. Порции по 10 ламп меняли NUM_SPOT_LIGHTS
  // раньше, чем гасли окна: каждый такой кадр собирал новый шейдер,
  // и дом не рисовался, пока программа не была готова.
  clearInteriorLightJobs();
  syncInteriorLights(force || setFlip);
  _lastLampK = lampK;
}

/** Если лампы уже были без плафонов (старая сборка) — довесить меши. */
function ensureCeilingFixtures() {
  for (const lamp of roomCeilingLights) {
    if (lamp.userData.fixture || !lamp.parent) continue;
    const outdoor = !!lamp.userData.outdoor;
    const p = lamp.position;
    lamp.userData.fixture = addCeilingFixtureMesh(lamp.parent, p.x, p.y, p.z, outdoor);
    if (!outdoor) lamp.userData.fixture.visible = false;
  }
}

function syncRoomCeilingLights() {
  ensureCeilingFixtures();
  scheduleInteriorLights(true);
}

/**
 * День и ночь — разные NUM_SPOT_LIGHTS / NUM_SPOT_LIGHT_SHADOWS.
 * Ждём линковку. Кадр без shadowMap.needsUpdate: теневые карты не пекутся,
 * но драйвер добивает KHR_parallel_shader_compile. Обрыв через 2 с оставлял
 * программы неготовыми — дом пропадал, в консоли «линковка ещё идёт».
 */
async function compileHeldScene() {
  if (!renderer) return;
  if (typeof renderer.compileAsync !== "function") {
    try { renderer.compile(scene, camera); } catch (err) { console.warn("shader compile", err); }
    return;
  }
  let settled = false;
  const pending = renderer.compileAsync(scene, camera).then(
    () => { settled = true; },
    (err) => { settled = true; console.warn("shader compile", err); },
  );
  const t0 = performance.now();
  while (!settled && performance.now() - t0 < 8000) {
    await new Promise((r) => setTimeout(r, 50));
    if (settled) break;
    // Скрытый буфер добивает линковку. Живой кадр в это время рисует текущее время суток.
    try {
      if (!_prewarmTarget) _prewarmTarget = new THREE.WebGLRenderTarget(64, 64);
      const prevTarget = renderer.getRenderTarget();
      renderer.setRenderTarget(_prewarmTarget);
      renderer.render(scene, camera);
      renderer.setRenderTarget(prevTarget);
    } catch (err) {
      console.warn("prewarm render", err);
      break;
    }
  }
  if (settled) await pending;
}

function sceneProgramsPending() {
  if (!renderer?.properties || !scene) return 0;
  let pending = 0;
  scene.traverse((obj) => {
    if (!obj.isMesh || !obj.visible) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat) continue;
      const prog = renderer.properties.get(mat)?.currentProgram;
      if (prog && typeof prog.isReady === "function" && !prog.isReady()) pending += 1;
    }
  });
  return pending;
}

async function waitScenePrograms(ms = 5000) {
  const t0 = performance.now();
  while (performance.now() - t0 < ms) {
    if (!sceneProgramsPending()) return;
    await yieldFrames(1);
  }
}

function applyPrewarmLightSet(el) {
  sunElevation = el;
  syncInteriorLights(true);
}

/**
 * Купол — MeshBasicMaterial: свет ему не нужен, поэтому смена ламп сама
 * программу не переключает. compile() всё равно обходит скрытые меши и
 * ставит currentProgram на ночной NUM_SPOT_LIGHTS, пока тот ещё линкуется.
 * Живой кадр без повторной привязки пропускает купол — остаётся clear color.
 */
function rebindSkyDomePrograms() {
  if (!skyDomeRoot) return;
  skyDomeRoot.traverse((obj) => {
    const mat = obj.material;
    if (!mat) return;
    if (Array.isArray(mat)) {
      for (const item of mat) if (item) item.needsUpdate = true;
    } else {
      mat.needsUpdate = true;
    }
  });
}

function holdDisplayLightsForFrame() {
  if (_prewarmDisplayEl == null || _prewarmCompileEl == null) return false;
  applyPrewarmLightSet(_prewarmDisplayEl);
  rebindSkyDomePrograms();
  return true;
}

function restoreCompileLightsAfterFrame() {
  if (_prewarmCompileEl == null) return;
  applyPrewarmLightSet(_prewarmCompileEl);
}

async function prewarmDayNightShaders() {
  if (!renderer || typeof renderer.compile !== "function" || IS_LITE) return;
  _prewarmDisplayEl = typeof sunElevation === "number" ? sunElevation : 20;
  try {
    const steps = [
      { el: 50, msg: "Свет дня…", p: 0.9 },
      { el: -10, msg: "Свет ночи…", p: 0.94 },
    ];
    for (const step of steps) {
      if (sceneBusyEl && !sceneBusyEl.hidden) updateSceneBusy(step.msg, step.p);
      await yieldFrames(1);
      clearInteriorLightJobs();
      _prewarmCompileEl = step.el;
      applyPrewarmLightSet(step.el);
      await compileHeldScene();
    }
  } catch (err) {
    console.warn("day/night shader prewarm", err);
  } finally {
    _prewarmCompileEl = null;
    _prewarmDisplayEl = null;
    clearInteriorLightJobs();
    try { applySun(geo); } catch (err) { console.warn("day/night restore", err); }
    clearInteriorLightJobs();
    try { syncInteriorLights(true); } catch (err) { console.warn("day/night restore lights", err); }
    _holdFrameRender = false;
  }
}

function armTourLighting() {
  tourLightingArmed = true;
  ensureCeilingFixtures();
  for (const g of roomLightGroups) {
    if (g) g.visible = true;
  }
  scheduleInteriorLights(true);
}

/**
 * Точки потолочных ламп: ровно одна на помещение, в геометрическом центре пола.
 * walls/floors: [x0,y0,x1,y1] в метрах плана.
 */
function ceilingLightPolesFromWalls(walls, floors, opts = {}) {
  const cell = opts.cell ?? 0.06;
  const wallHalf = opts.wallHalf ?? 0.1;
  const minArea = opts.minArea ?? 1.0;
  if (!walls?.length || !floors?.length) return [];

  let xmin = Infinity;
  let ymin = Infinity;
  let xmax = -Infinity;
  let ymax = -Infinity;
  for (const f of floors) {
    xmin = Math.min(xmin, f[0], f[2]);
    ymin = Math.min(ymin, f[1], f[3]);
    xmax = Math.max(xmax, f[0], f[2]);
    ymax = Math.max(ymax, f[1], f[3]);
  }
  const pad = cell * 2;
  xmin -= pad; ymin -= pad; xmax += pad; ymax += pad;
  const W = Math.ceil((xmax - xmin) / cell) + 1;
  const H = Math.ceil((ymax - ymin) / cell) + 1;
  if (W * H > 400000) return []; // защита

  const grid = new Uint8Array(W * H); // 0 out, 1 floor, 2 wall
  const at = (i, j) => j * W + i;
  const toI = (x) => Math.floor((x - xmin) / cell);
  const toJ = (y) => Math.floor((y - ymin) / cell);
  const toX = (i) => xmin + (i + 0.5) * cell;
  const toY = (j) => ymin + (j + 0.5) * cell;

  const fillRect = (x0, y0, x1, y1, val) => {
    const i0 = Math.max(0, toI(Math.min(x0, x1)));
    const j0 = Math.max(0, toJ(Math.min(y0, y1)));
    const i1 = Math.min(W - 1, toI(Math.max(x0, x1)));
    const j1 = Math.min(H - 1, toJ(Math.max(y0, y1)));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) grid[at(i, j)] = val;
    }
  };
  for (const f of floors) fillRect(f[0], f[1], f[2], f[3], 1);
  for (const w of walls) {
    fillRect(w[0] - wallHalf, w[1] - wallHalf, w[2] + wallHalf, w[3] + wallHalf, 2);
  }
  // Межкомнатные двери — перегородки для света: иначе гардероб/кладовая
  // сливаются с соседней комнатой и daylit гасит потолок днём.
  for (const op of (opts.partitionOpenings || [])) {
    const x0 = Math.min(op[0], op[2]);
    const y0 = Math.min(op[1], op[3]);
    const x1 = Math.max(op[0], op[2]);
    const y1 = Math.max(op[1], op[3]);
    fillRect(x0 - wallHalf, y0 - wallHalf, x1 + wallHalf, y1 + wallHalf, 2);
  }

  // Chamfer distance to walls/outside
  const INF = 1e9;
  const dist = new Float32Array(W * H);
  for (let k = 0; k < dist.length; k++) dist[k] = grid[k] === 1 ? INF : 0;
  const upd = (i, j, v) => {
    if (i < 0 || j < 0 || i >= W || j >= H) return;
    const k = at(i, j);
    if (v < dist[k]) dist[k] = v;
  };
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const d0 = dist[at(i, j)];
      if (d0 >= INF) continue;
      upd(i + 1, j, d0 + 1);
      upd(i, j + 1, d0 + 1);
      upd(i + 1, j + 1, d0 + 1.414);
      upd(i - 1, j + 1, d0 + 1.414);
    }
  }
  for (let j = H - 1; j >= 0; j--) {
    for (let i = W - 1; i >= 0; i--) {
      const d0 = dist[at(i, j)];
      if (d0 >= INF) continue;
      upd(i - 1, j, d0 + 1);
      upd(i, j - 1, d0 + 1);
      upd(i - 1, j - 1, d0 + 1.414);
      upd(i + 1, j - 1, d0 + 1.414);
    }
  }

  const seen = new Uint8Array(W * H);
  const comps = [];
  const q = new Int32Array(W * H);
  for (let j0 = 0; j0 < H; j0++) {
    for (let i0 = 0; i0 < W; i0++) {
      const s = at(i0, j0);
      if (grid[s] !== 1 || seen[s]) continue;
      let qh = 0;
      let qt = 0;
      q[qt++] = i0;
      q[qt++] = j0;
      seen[s] = 1;
      const cells = [];
      while (qh < qt) {
        const i = q[qh++];
        const j = q[qh++];
        cells.push(i, j);
        const neigh = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (const [di, dj] of neigh) {
          const ni = i + di;
          const nj = j + dj;
          if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
          const nk = at(ni, nj);
          if (seen[nk] || grid[nk] !== 1) continue;
          seen[nk] = 1;
          q[qt++] = ni;
          q[qt++] = nj;
        }
      }
      comps.push(cells);
    }
  }

  const poleIn = (cells) => {
    let bestI = cells[0];
    let bestJ = cells[1];
    let bestD = -1;
    for (let t = 0; t < cells.length; t += 2) {
      const i = cells[t];
      const j = cells[t + 1];
      const d = dist[at(i, j)];
      if (d > bestD) {
        bestD = d;
        bestI = i;
        bestJ = j;
      }
    }
    return { x: toX(bestI), y: toY(bestJ), clear: bestD * cell };
  };

  const daylight = opts.daylight || [];
  // После partitionOpenings комната изолирована — достаточно короткого reach до окна/входа.
  const DAYLIT_REACH_M = 4.0;
  const makeMemberSet = (cells) => {
    const member = new Set();
    for (let t = 0; t < cells.length; t += 2) member.add(at(cells[t], cells[t + 1]));
    return member;
  };
  const daylightSources = (member) => {
    const src = [];
    const seen = new Set();
    if (!daylight.length) return src;
    for (const op of daylight) {
      const x0 = Math.min(op[0], op[2]);
      const y0 = Math.min(op[1], op[3]);
      const x1 = Math.max(op[0], op[2]);
      const y1 = Math.max(op[1], op[3]);
      const vertical = (x1 - x0) < (y1 - y0);
      const along = [0.35, 0.65];
      // Внутрь комнаты с проёма (0.25…0.7 м) — иначе проба падает в стену у окна.
      const insets = [0.25, 0.4, 0.55, 0.7];
      for (const t of along) {
        const px = x0 + (x1 - x0) * t;
        const py = y0 + (y1 - y0) * t;
        const probes = [];
        for (const d of insets) {
          if (vertical) {
            probes.push([x0 - d, py], [x1 + d, py]);
          } else {
            probes.push([px, y0 - d], [px, y1 + d]);
          }
        }
        for (const [x, y] of probes) {
          const i = toI(x);
          const j = toJ(y);
          if (i < 0 || j < 0 || i >= W || j >= H) continue;
          const k = at(i, j);
          if (!member.has(k) || seen.has(k)) continue;
          seen.add(k);
          src.push([i, j]);
        }
      }
    }
    return src;
  };
  const daylightDist = (member) => {
    const src = daylightSources(member);
    if (!src.length) return null;
    const dist = new Int32Array(W * H);
    dist.fill(-1);
    const q = new Int32Array(W * H * 2);
    let qh = 0;
    let qt = 0;
    for (const [i, j] of src) {
      const k = at(i, j);
      dist[k] = 0;
      q[qt++] = i;
      q[qt++] = j;
    }
    while (qh < qt) {
      const i = q[qh++];
      const j = q[qh++];
      const base = dist[at(i, j)];
      const neigh = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (const [di, dj] of neigh) {
        const ni = i + di;
        const nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const nk = at(ni, nj);
        if (dist[nk] >= 0 || !member.has(nk)) continue;
        dist[nk] = base + 1;
        q[qt++] = ni;
        q[qt++] = nj;
      }
    }
    return dist;
  };
  const poleDaylit = (pole, dist) => {
    if (!daylight.length) return true;
    if (!dist) return false;
    const i = toI(pole.x);
    const j = toJ(pole.y);
    if (i < 0 || j < 0 || i >= W || j >= H) return false;
    const hops = dist[at(i, j)];
    if (hops < 0) return false;
    if (hops * cell <= DAYLIT_REACH_M) return true;
    return false;
  };

  /** Середина габарита комнаты, привязка к полу; если у стены — max-clearance. */
  const poleStrictMid = (cells) => {
    let minx = Infinity;
    let miny = Infinity;
    let maxx = -Infinity;
    let maxy = -Infinity;
    for (let t = 0; t < cells.length; t += 2) {
      const x = toX(cells[t]);
      const y = toY(cells[t + 1]);
      if (x < minx) minx = x;
      if (y < miny) miny = y;
      if (x > maxx) maxx = x;
      if (y > maxy) maxy = y;
    }
    const cx = (minx + maxx) * 0.5;
    const cy = (miny + maxy) * 0.5;
    let bestI = cells[0];
    let bestJ = cells[1];
    let bestD = Infinity;
    for (let t = 0; t < cells.length; t += 2) {
      const i = cells[t];
      const j = cells[t + 1];
      const dx = toX(i) - cx;
      const dy = toY(j) - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD) {
        bestD = d2;
        bestI = i;
        bestJ = j;
      }
    }
    const clear = dist[at(bestI, bestJ)] * cell;
    // Центр габарита попал в нишу/к стене (коридор-карман) — взять «середину» по отступу.
    if (clear < 0.4) return poleIn(cells);
    return { x: toX(bestI), y: toY(bestJ), clear };
  };

  const poles = [];
  const minCells = Math.max(4, Math.floor(minArea / (cell * cell)));
  for (const cells of comps) {
    const nCells = cells.length / 2;
    if (nCells < minCells) continue;
    const area = nCells * cell * cell;
    const member = makeMemberSet(cells);
    const litDist = daylightDist(member);
    // Строго одна лампа на помещение — середина комнаты (не сетка по м²).
    const seed = poleStrictMid(cells);
    seed.daylit = poleDaylit(seed, litDist);
    seed.area = area;
    poles.push(seed);
  }

  return poles;
}

/** Потолочные лампы: ровно одна в середине каждого помещения. */
function addCeilingLightsFromWalls(walls, floors, opts = {}) {
  const poles = ceilingLightPolesFromWalls(walls, floors, opts);
  // Днём потолок: явный список (гардеробы/кладовая) или малые без окна.
  // Помещения с окном (постирочная, с/у) — только оконный Spot.
  const ALWAYS_CEIL_MAX_AREA = opts.alwaysCeilingMaxArea ?? 11;
  const forced = opts.alwaysCeilingRooms || [];
  const inForced = (x, y) => forced.some((r) => {
    const b = r.box || r;
    const x0 = Math.min(b[0], b[2]);
    const y0 = Math.min(b[1], b[3]);
    const x1 = Math.max(b[0], b[2]);
    const y1 = Math.max(b[1], b[3]);
    return x >= x0 && x <= x1 && y >= y0 && y <= y1;
  });
  const lights = [];
  for (let i = 0; i < poles.length; i++) {
    const p = poles[i];
    if (forced.length && inForced(p.x, p.y)) continue; // заменит явная лампа в центре
    const always = forced.length
      ? false
      : (p.daylit === false && (p.area ?? 99) <= ALWAYS_CEIL_MAX_AREA);
    lights.push({
      name: `room-${i + 1}`,
      x: p.x,
      y: p.y,
      // Короткий reach — иначе фасад/терраса. Покрытие = несколько полюсов выше.
      distance: ROOM_LIGHT_DIST,
      intensity: opts.intensity ?? 11,
      alwaysCeiling: always,
    });
  }
  // Центр потолка = max отступ от стен внутри box (не среднее по полу —
  // среднее уезжает к дверным проёмам, как в кладовой).
  const forcedCenter = (box) => {
    const x0 = Math.min(box[0], box[2]);
    const y0 = Math.min(box[1], box[3]);
    const x1 = Math.max(box[0], box[2]);
    const y1 = Math.max(box[1], box[3]);
    const cell = 0.06;
    const wallHalf = 0.11;
    const wallRects = walls.map((w) => ([
      Math.min(w[0], w[2]) - wallHalf,
      Math.min(w[1], w[3]) - wallHalf,
      Math.max(w[0], w[2]) + wallHalf,
      Math.max(w[1], w[3]) + wallHalf,
    ]));
    const midX = (x0 + x1) / 2;
    const midY = (y0 + y1) / 2;
    const midBlocked = wallRects.some(([wx0, wy0, wx1, wy1]) => (
      midX >= wx0 && midX <= wx1 && midY >= wy0 && midY <= wy1
    ));
    // Прямоугольная комната: геометрический центр габарита = центр потолка.
    if (!midBlocked) {
      return { x: midX, y: midY, x0, y0, x1, y1, clear: Math.min(midX - x0, x1 - midX, midY - y0, y1 - midY) };
    }
    let bestX = midX;
    let bestY = midY;
    let bestD = -1;
    for (let y = y0 + cell * 0.5; y <= y1; y += cell) {
      for (let x = x0 + cell * 0.5; x <= x1; x += cell) {
        let clear = Math.min(x - x0, x1 - x, y - y0, y1 - y);
        let insideWall = false;
        for (const [wx0, wy0, wx1, wy1] of wallRects) {
          if (x >= wx0 && x <= wx1 && y >= wy0 && y <= wy1) {
            insideWall = true;
            break;
          }
          const dx = x < wx0 ? wx0 - x : x > wx1 ? x - wx1 : 0;
          const dy = y < wy0 ? wy0 - y : y > wy1 ? y - wy1 : 0;
          const dWall = (dx > 0 && dy > 0) ? Math.hypot(dx, dy) : (dx || dy);
          if (dWall < clear) clear = dWall;
        }
        if (insideWall) continue;
        if (clear > bestD) {
          bestD = clear;
          bestX = x;
          bestY = y;
        }
      }
    }
    return { x: bestX, y: bestY, x0, y0, x1, y1, clear: bestD };
  };
  for (const r of forced) {
    const c = forcedCenter(r.box || r);
    lights.push({
      name: r.name || "always-ceil",
      x: c.x,
      y: c.y,
      distance: ROOM_LIGHT_DIST,
      intensity: (opts.intensity ?? 11) * 1.15,
      alwaysCeiling: true,
    });
  }
  addRoomCeilingLights(lights, opts);
  return lights;
}

/** Сетка слабых точек по прямоугольникам пола (если нет списка комнат). */
function addCeilingLightsOnFloorRects(rects, opts = {}) {
  const spacing = opts.spacing ?? 3.4;
  const lights = [];
  for (const box of rects || []) {
    const x0 = Math.min(box[0], box[2]);
    const y0 = Math.min(box[1], box[3]);
    const x1 = Math.max(box[0], box[2]);
    const y1 = Math.max(box[1], box[3]);
    const w = x1 - x0;
    const d = y1 - y0;
    if (w < 1.2 || d < 1.2) continue;
    const nx = Math.max(1, Math.round(w / spacing));
    const ny = Math.max(1, Math.round(d / spacing));
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        lights.push({
          name: `zone-${lights.length + 1}`,
          x: x0 + (i + 0.5) * w / nx,
          y: y0 + (j + 0.5) * d / ny,
          distance: ROOM_LIGHT_DIST,
          intensity: opts.intensity ?? 24,
        });
      }
    }
  }
  addRoomCeilingLights(lights, opts);
}

function addGroundLabel(text, east, north, y) {
  const face = '"DejaVu Sans", "Liberation Sans", sans-serif';
  const fontPx = 200;
  const probe = document.createElement("canvas").getContext("2d");
  probe.font = `700 ${fontPx}px ${face}`;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(probe.measureText(text).width) + 48;
  canvas.height = Math.ceil(fontPx * 1.35);
  const g = canvas.getContext("2d");
  g.clearRect(0, 0, canvas.width, canvas.height);
  g.font = `700 ${fontPx}px ${face}`;
  g.fillStyle = "#2c2824";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, canvas.width / 2, canvas.height / 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 1;
  const labelH = 0.42;
  const labelW = labelH * (canvas.width / canvas.height);
  const label = new THREE.Mesh(
    new THREE.PlaneGeometry(labelW, labelH),
    new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      alphaTest: 0.4,
      toneMapped: false,
      depthWrite: false,
    })
  );
  const [e, n] = planToWorld(east, north);
  label.position.set(e, y, n);
  const basis = new THREE.Matrix4().makeBasis(
    planDeltaToWorld(1, 0).negate(),
    planDeltaToWorld(0, 1).negate(),
    new THREE.Vector3(0, 1, 0)
  );
  label.quaternion.setFromRotationMatrix(basis);
  label.castShadow = false;
  label.receiveShadow = false;
  label.material.depthTest = true;
  label.renderOrder = 2;
  bucket.add(label);
  return label;
}

function addSiteDim(x0, y0, x1, y1, text, side = 1, gap = 0.55, shift = 0) {
  const yLine = 0.28;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const px = nx * side;
  const py = ny * side;
  const ox = nx * shift;
  const oy = ny * shift;
  const ax = x0 + ox;
  const ay = y0 + oy;
  const bx = x1 + ox;
  const by = y1 + oy;
  const world = (x, y) => {
    const [e, n] = planToWorld(x, y);
    return [e, yLine, n];
  };
  const stroke = (sx, sy, tx, ty) => {
    const mesh = addBeam(world(sx, sy), world(tx, ty), 0.045, 0x3a342e, false);
    if (!mesh) return;
    mesh.material.depthTest = true;
    mesh.renderOrder = 2;
  };
  if (shift) {
    stroke(x0, y0, ax, ay);
    stroke(x1, y1, bx, by);
  }
  stroke(ax, ay, bx, by);
  const tick = 0.38;
  stroke(ax - px * tick, ay - py * tick, ax + px * tick, ay + py * tick);
  stroke(bx - px * tick, by - py * tick, bx + px * tick, by + py * tick);
  addGroundLabel(text, (ax + bx) / 2 + px * gap, (ay + by) / 2 + py * gap, 0.4);
}

function addGarage(spec = {}) {
  if (typeof spec === "number") spec = { gy0: spec };
  const gateW = 5.98;
  const gateTailLen = 2.4;
  const gateX0 = -18 + 0.08 + 0.5 + gateTailLen + gateW;
  const gateX1 = gateX0 + gateW;
  const t = 0.18;
  const gy1 = spec.northFace ?? 15.914;
  const sized = spec.clearW && spec.shopClear && spec.garageClear;
  let gx0 = gateX0;
  let gx1 = gateX1;
  let gy0 = spec.gy0 ?? 8.7;
  let shopY0;
  let shopY1;
  let doorShift = 0;
  if (sized) {
    const ext = spec.clearW + 2 * t;
    const centered0 = (gateX0 + gateX1) / 2 - ext / 2;
    if (spec.eastFace != null) {
      gx1 = spec.eastFace;
      gx0 = gx1 - ext;
    } else {
      gx0 = centered0;
      gx1 = centered0 + ext;
    }
    doorShift = gx0 - centered0;
    shopY1 = gy1 - t - spec.garageClear;
    shopY0 = shopY1 - 0.12;
    gy0 = shopY0 - t - spec.shopClear;
  } else {
    shopY0 = gy0 + 1.94;
    shopY1 = gy0 + 2.06;
  }
  const blindColor = sized ? 0xb4b4ae : 0xd4cfc4;
  if (sized) {
    addSlab([[gx0 - 1, gy0 - 1], [gx1 + 1, gy0 - 1], [gx1 + 1, gy0], [gx0 - 1, gy0]], 0.07, 0.025, blindColor, false);
    addSlab([[gx0 - 1, gy1], [gx1 + 1, gy1], [gx1 + 1, gy1 + 1], [gx0 - 1, gy1 + 1]], 0.07, 0.025, blindColor, false);
    addSlab([[gx0 - 1, gy0], [gx0, gy0], [gx0, gy1], [gx0 - 1, gy1]], 0.07, 0.025, blindColor, false);
    addSlab([[gx1, gy0], [gx1 + 1, gy0], [gx1 + 1, gy1], [gx1, gy1]], 0.07, 0.025, blindColor, false);
  } else {
    addSlab([[gx0 - 1, gy0 - 1], [gx1, gy0 - 1], [gx1, gy0], [gx0 - 1, gy0]], 0.07, 0.025, blindColor, false);
    addSlab([[gx0 - 1, gy0], [gx0, gy0], [gx0, gy1], [gx0 - 1, gy1]], 0.07, 0.025, blindColor, false);
  }
  const gTop = 2.55;
  sectionHeight = PLINTH + gTop;
  const doorH = 2.15;
  const d1a = gateX0 + 0.51 + doorShift;
  const d1b = d1a + 2.4;
  const d2a = d1b + 0.16;
  const d2b = d2a + 2.4;
  // Три маленьких окна как в доме (0,60 × 0,70 м, подоконник 1,50 м): равные промежутки от краёв и между собой.
  {
    const wallTopZ = PLINTH + gTop;
    const winW = 0.6;
    const winSill = 0.065 + 1.5;
    const winHead = 0.065 + 2.2;
    const gap = (gx1 - gx0 - 3 * winW) / 4;
    const southWall = (x0, x1, z0, z1) => withFinish("wall", () => planBox(
      [[x0, gy0], [x1, gy0], [x1, gy0 + t], [x0, gy0 + t]], z0, z1, 0xf4f0e8
    ));
    let x = gx0;
    for (let i = 0; i < 3; i++) {
      const a = gx0 + gap + i * (winW + gap);
      const b = a + winW;
      if (a > x + 0.02) southWall(x, a, 0, wallTopZ);
      southWall(a, b, 0, winSill);
      if (wallTopZ > winHead + 0.02) southWall(a, b, winHead, wallTopZ);
      addOpeningFrame(a, b, gy0, gy0 + t, winSill, winHead, true);
      const glass = planBox(
        [[a, gy0 + t / 2 - 0.01], [b, gy0 + t / 2 - 0.01], [b, gy0 + t / 2 + 0.01], [a, gy0 + t / 2 + 0.01]],
        winSill, winHead, 0xb7d4e4, false
      );
      glass.material.transparent = true;
      glass.material.opacity = 0.28;
      glass.material.depthWrite = false;
      glass.castShadow = false;
      x = b;
    }
    if (gx1 > x + 0.02) southWall(x, gx1, 0, wallTopZ);
  }
  withFinish("wall", () => {
  planBox([[gx0, gy0], [gx0 + t, gy0], [gx0 + t, gy1], [gx0, gy1]], 0, PLINTH + gTop, 0xf4f0e8);
  const sideDoor0 = gy0 + t + 0.45;
  const sideDoor1 = sideDoor0 + 0.9;
  planBox([[gx1 - t, gy0], [gx1, gy0], [gx1, sideDoor0], [gx1 - t, sideDoor0]], 0, PLINTH + gTop, 0xf4f0e8);
  planBox([[gx1 - t, sideDoor1], [gx1, sideDoor1], [gx1, gy1], [gx1 - t, gy1]], 0, PLINTH + gTop, 0xf4f0e8);
  planBox([[gx1 - t, sideDoor0], [gx1, sideDoor0], [gx1, sideDoor1], [gx1 - t, sideDoor1]], PLINTH + doorH, PLINTH + gTop, 0xf4f0e8);
  addOpeningFrame(gx1 - t, gx1, sideDoor0, sideDoor1, 0, PLINTH + doorH, false);
  planBox([[gx0, gy1 - t], [d1a, gy1 - t], [d1a, gy1], [gx0, gy1]], 0, PLINTH + gTop, 0xf4f0e8);
  planBox([[d1b, gy1 - t], [d2a, gy1 - t], [d2a, gy1], [d1b, gy1]], 0, PLINTH + gTop, 0xf4f0e8);
  planBox([[d2b, gy1 - t], [gx1, gy1 - t], [gx1, gy1], [d2b, gy1]], 0, PLINTH + gTop, 0xf4f0e8);
  planBox([[gx0, gy1 - t], [gx1, gy1 - t], [gx1, gy1], [gx0, gy1]], PLINTH + doorH, PLINTH + gTop, 0xf4f0e8);
  addOpeningFrame(d1a, d1b, gy1 - t, gy1, 0, PLINTH + doorH, false);
  addOpeningFrame(d2a, d2b, gy1 - t, gy1, 0, PLINTH + doorH, false);
  });
  planBox([[gx0 + t, gy0 + t], [gx1 - t, gy0 + t], [gx1 - t, gy1], [gx0 + t, gy1]], 0.03, 0.065, 0xe6d3b0, false);
  const shopDoorW = 0.9;
  const shopDoor0 = gx0 + t + 0.45;
  const shopDoor1 = shopDoor0 + shopDoorW;
  planBox([[gx0 + t, shopY0], [shopDoor0, shopY0], [shopDoor0, shopY1], [gx0 + t, shopY1]], 0.065, PLINTH + gTop, 0xefe6d4);
  planBox([[shopDoor1, shopY0], [gx1 - t, shopY0], [gx1 - t, shopY1], [shopDoor1, shopY1]], 0.065, PLINTH + gTop, 0xefe6d4);
  planBox([[shopDoor0, shopY0], [shopDoor1, shopY0], [shopDoor1, shopY1], [shopDoor0, shopY1]], PLINTH + doorH, PLINTH + gTop, 0xefe6d4);
  addOpeningFrame(shopDoor0, shopDoor1, shopY0, shopY1, 0.065, PLINTH + doorH, false);
  // Двускатная крыша: конёк вдоль гаража, скаты на восток и запад, фронтон над воротами.
  {
    const ov = 0.22;
    const eW = gx0 - ov;
    const eE = gx1 + ov;
    const nS = gy0 - ov;
    const nN = gy1 + ov;
    const eR = (gx0 + gx1) / 2;
    const eave = PLINTH + gTop;
    const rise = Math.tan(22 * Math.PI / 180) * (eR - eW);
    const ridge = eave + rise;
    const dz = 0.1;
    const V = (e, n, z) => {
      const [x, zz] = planToWorld(e, n);
      return [x, z, zz];
    };
    const WSo = V(eW, nS, eave);
    const WNo = V(eW, nN, eave);
    const ESo = V(eE, nS, eave);
    const ENo = V(eE, nN, eave);
    const RSo = V(eR, nS, ridge);
    const RNo = V(eR, nN, ridge);
    const WSi = V(eW, nS, eave - dz);
    const WNi = V(eW, nN, eave - dz);
    const ESi = V(eE, nS, eave - dz);
    const ENi = V(eE, nN, eave - dz);
    const RSi = V(eR, nS, ridge - dz);
    const RNi = V(eR, nN, ridge - dz);
    const tris = [];
    const quad = (a, b, c, d) => {
      tris.push([a, b, c], [a, c, d]);
    };
    quad(WSo, WNo, RNo, RSo);
    quad(ESo, RSo, RNo, ENo);
    quad(WSi, RSi, RNi, WNi);
    quad(ESi, ENi, RNi, RSi);
    quad(WSo, WSi, WNi, WNo);
    quad(ESo, ENo, ENi, ESi);
    quad(WSo, RSo, RSi, WSi);
    quad(ESo, ESi, RSi, RSo);
    quad(WNo, WNi, RNi, RNo);
    quad(ENo, RNo, RNi, ENi);
    quad(RSo, RNo, RNi, RSi);
    withFinish("roof", () => asRoof(addMesh(geometryFromTriangles(tris, true), 0x6e675e)));
    const gable = (n) => {
      const a = V(gx0, n, eave);
      const b = V(gx1, n, eave);
      const c = V(eR, n, ridge - dz - 0.02);
      return [[a, b, c], [a, c, b]];
    };
    withFinish("wall", () => addMesh(geometryFromTriangles([...gable(gy0 + 0.02), ...gable(gy1 - 0.02)]), 0xf4f0e8));
  }
  const gutterC = 0x2a2826;
  const pipe = 0.07;
  const eaveZ = PLINTH + gTop;
  const gutterBox = (x0, y0, x1, y1, z0, z1) => withFinish("gutter", () => asRoof(planBox(
    [[Math.min(x0, x1), Math.min(y0, y1)], [Math.max(x0, x1), Math.min(y0, y1)],
      [Math.max(x0, x1), Math.max(y0, y1)], [Math.min(x0, x1), Math.max(y0, y1)]],
    z0, z1, gutterC
  )));
  gutterBox(gx0 - 0.32, gy0 - 0.18, gx0 - 0.22, gy1 + 0.18, eaveZ - 0.16, eaveZ - 0.04);
  gutterBox(gx1 + 0.22, gy0 - 0.18, gx1 + 0.32, gy1 + 0.18, eaveZ - 0.16, eaveZ - 0.04);
  const planWorld = (x, y, z) => {
    const [e, n] = planToWorld(x, y);
    return [e, z, n];
  };
  const garageSpout = (gx, gy, wx, wy) => {
    const zTop = eaveZ - 0.14;
    const zBend = eaveZ - 0.26;
    const zWallBot = 0.14;
    const beam = (xa, ya, za, xb, yb, zb) => withFinish("gutter", () => asRoof(addBeam(
      planWorld(xa, ya, za), planWorld(xb, yb, zb), pipe, gutterC
    )));
    beam(gx, gy, zBend, gx, gy, zTop);
    beam(gx, gy, zBend, wx, wy, zBend);
    beam(wx, wy, zWallBot, wx, wy, zBend);
    const ox = gx - wx;
    const oy = gy - wy;
    const len = Math.hypot(ox, oy) || 1;
    const kick = 0.18;
    const kx = wx + (ox / len) * kick;
    const ky = wy + (oy / len) * kick;
    beam(wx, wy, zWallBot, kx, ky, 0.04);
    beam(kx, ky, -0.02, kx, ky, 0.1);
  };
  const xW = gx0 - 0.27;
  const xE = gx1 + 0.27;
  const yS = gy0 - 0.18 + pipe / 2;
  const yN = gy1 + 0.18 - pipe / 2;
  garageSpout(xW, yS, gx0 - 0.05, gy0 - 0.05);
  garageSpout(xW, yN, gx0 - 0.05, gy1 + 0.05);
  garageSpout(xE, yS, gx1 + 0.05, gy0 - 0.05);
  garageSpout(xE, yN, gx1 + 0.05, gy1 + 0.05);
  const eaveG = PLINTH + gTop;
  const midX = (gx0 + gx1) / 2;
  const ridgeG = eaveG + Math.tan(22 * Math.PI / 180) * (midX - (gx0 - 0.22));
  const gableG = { u0: gx0, u1: gx1, peakU: midX, peakZ: ridgeG - 0.1, eave: eaveG, over: 0, drop: 0.1 };
  const winW = 0.6;
  const winSill = 0.065 + 1.5;
  const winHead = 0.065 + 2.2;
  const gap = (gx1 - gx0 - 3 * winW) / 4;
  const southWins = [];
  for (let i = 0; i < 3; i++) {
    const a = gx0 + gap + i * (winW + gap);
    southWins.push({ u0: a, u1: a + winW, z0: winSill, z1: winHead, kind: "win" });
  }
  const gateHead = PLINTH + doorH;
  const sideA = gy0 + t + 0.45;
  const sideB = sideA + 0.9;
  mountAnyOverlays(
    bucket,
    (x, y, z) => {
      const [e, n] = planToWorld(x, y);
      return [e, z, n];
    },
    (x0, y0, x1, y1, z0, z1, color) => planBox(
      [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], z0, z1, color
    ),
    (api) => [
      wallFace(api, { name: "gS", along: "x", outer: gy0, sign: -1, span0: gx0, span1: gx1, eave: eaveG, openings: southWins, gable: gableG }),
      wallFace(api, { name: "gN", along: "x", outer: gy1, sign: 1, span0: gx0, span1: gx1, eave: eaveG, gable: gableG, openings: [
        { u0: d1a, u1: d1b, z0: 0, z1: gateHead, kind: "door" },
        { u0: d2a, u1: d2b, z0: 0, z1: gateHead, kind: "door" },
      ] }),
      wallFace(api, { name: "gW", along: "y", outer: gx0, sign: -1, span0: gy0, span1: gy1, eave: eaveG, openings: [] }),
      wallFace(api, { name: "gE", along: "y", outer: gx1, sign: 1, span0: gy0, span1: gy1, eave: eaveG, openings: [
        { u0: sideA, u1: sideB, z0: 0, z1: gateHead, kind: "door" },
      ] }),
    ]
  );
  const shopFloor = 0.065;
  addFloorNotes([
    ["Хозблок", gx0 + t, gy0 + t, gx1 - t, shopY0, shopFloor],
    ["Гараж", gx0 + t, shopY1, gx1 - t, gy1 - t, shopFloor],
  ]);
  sectionHeight = null;
  return { gx0, gx1, gy0, gy1 };
}

function addSite() {
  const plot = [
    [-18.0, 22.877],
    [32.835, 22.877],
    [39.044, -10.647],
    [-12.963, -4.345],
  ];
  const fenceY = 22.877;
  const roadNear = fenceY + 13;
  const roadFar = roadNear + 5;
  // Проём 5,98 м, консоль 2,4 м. Полный откат на запад должен помещаться
  // до углового столба с запасом 0,5 м.
  const gateW = 5.98;
  const gateTailLen = 2.4;
  const gateX0 = -18 + 0.08 + 0.5 + gateTailLen + gateW;
  const gateX1 = gateX0 + gateW;
  const kalX0 = gateX1 + 0.45;
  const kalX1 = kalX0 + 1.5;
  const fenceH = 1.5;
  const fenceT = 0.06;

  bucket = sharedGroup;
  // Вне забора — far-ground с градиентом; дороги тянем до края купола.
  {
    const nearEnds = planSegmentToDomeEnds([-10, roadNear], [10, roadNear]).sort((a, b) => a[0] - b[0]);
    const farEnds = planSegmentToDomeEnds([-10, roadFar], [10, roadFar]).sort((a, b) => a[0] - b[0]);
    addSlab(
      [farEnds[0], farEnds[1], nearEnds[1], nearEnds[0]],
      0.0, 0.02, 0xe3e3e0, false
    );
    // Западная дорога в 5 м от границы — вдоль полосы до купола на оба конца.
    const westInner = planSegmentToDomeEnds([-25.49, roadNear], [-17.88, -5.255])
      .sort((a, b) => b[1] - a[1]);
    const westOuter = planSegmentToDomeEnds([-30.575, roadNear], [-22.796, -6.164])
      .sort((a, b) => b[1] - a[1]);
    addSlab(
      [westInner[0], westInner[1], westOuter[1], westOuter[0]],
      0.0, 0.02, 0xe3e3e0, false
    );
  }
  const plotGrass = addSlab(plot, 0.0, 0.02, PLOT_GRASS, false);
  if (plotGrass) {
    plotGrass.name = "plot-grass";
    plotGrass.userData.finish = "plot-grass";
  }
  // Подъезд с севера к воротам вариантов A–В. У Д2 въезд только с запада.
  bucket = northDriveGroup;
  // Чуть заезжаем на полотно дороги (+0.4), иначе стык с травой выглядит обрывом.
  addSlab(
    [[gateX0 - 1, fenceY - 0.25], [kalX1 + 1, fenceY - 0.25], [kalX1 + 1, roadNear + 0.4], [gateX0 - 1, roadNear + 0.4]],
    0.03, 0.035, 0xe6d3b0, false
  );
  bucket = northGroup;

  // Напротив ворот и на 1,5 м глубже прежнего места: перед воротами гаража
  // остаётся около 7 м, туда встаёт машина. Скважина на 6 м южнее южной стены.
  const gx0 = gateX0;
  const gx1 = gateX1;
  const gy0 = 8.7;
  const gy1 = 15.914;
  const wellE = -6;
  const wellN = gy0 - 6;
  const court = [
    [gx1, gy0 - 1],
    [-1, gy0 - 1],
    [-1, gy1],
    [4.843, gy1],
    [4.843, 17.414],
    [4.844, 18.877],
    [8.618, 18.877],
    [9.618, 18.877],
    [9.618, 15.588],
    [13.71, 15.588],
    [13.71, fenceY],
    [gx0 - 1, fenceY],
    [gx0 - 1, gy1],
    [gx1, gy1],
  ];
  const path = [
    [13.71, 0.45],
    [24.6, 0.45],
    [24.6, 2.45],
    [20.155, 2.45],
    [20.155, 3.45],
    [18.155, 3.45],
    [18.155, 2.45],
    [13.71, 2.45],
  ];
  addSlab(court, 0.03, 0.035, 0xe6d3b0, false);
  addSlab(path, 0.03, 0.035, 0xe6d3b0, false);
  addSlab(
    [[gateX0, fenceY - 0.25], [kalX1, fenceY - 0.25], [kalX1, roadNear + 0.4], [gateX0, roadNear + 0.4]],
    0.03, 0.035, 0xe6d3b0, false
  );
  // Площадка у люка скважины и дорожка 1 м до отмостки гаража.
  addSlab([
    [wellE - 1, wellN - 1], [wellE + 1, wellN - 1], [wellE + 1, wellN + 1],
    [wellE + 0.5, wellN + 1], [wellE + 0.5, gy0 - 1], [wellE - 0.5, gy0 - 1],
    [wellE - 0.5, wellN + 1], [wellE - 1, wellN + 1],
  ], 0.03, 0.035, 0xe6d3b0, false);
  // Мощение вокруг крышек септика. Прохода в заборе нет.
  addSlab([
    [27.24, 17.68], [31.24, 17.68], [31.24, 20.88], [27.24, 20.88],
  ], 0.03, 0.035, 0xe6d3b0, false);
  const blind = 0xd4cfc4;
  addSlab([
    [13.71, -1], [13.71, 15.588], [9.618, 15.588], [9.618, 19.877],
    [3.843, 19.878], [3.842, 18.415], [-1, 18.414], [-1, -1],
  ], 0.07, 0.025, blind, false);
  addSlab([[23.6, -0.55], [31.1, -0.55], [31.1, 5.35], [23.6, 5.35]], 0.07, 0.025, blind, false);

  addGarage();

  const t = 0.18;
  const bx0 = 24.6;
  const bx1 = 30.1;
  const by0 = 0.45;
  const by1 = 4.35;
  const bTop = 2.45;
  const bDoor0 = 0.9;
  const bDoor1 = 2.1;
  const bDoorHead = 2.05;
  const bWall = 0xf4efe8;
  const dressWin0 = 25.55;
  const dressWin1 = 26.65;
  const dressSill = 0.85;
  const dressHead = 1.8;
  const steamWin0 = 2.05;
  const steamWin1 = 2.65;
  const steamSill = 1.3;
  const steamHead = 1.8;
  const partX0 = 27.54;
  const partX1 = 27.66;
  const partDoor0 = 2.02;
  const partDoor1 = 2.77;
  const partDoorHead = 2.0;
  const partY0 = by0 + t;
  const partY1 = by1 - t;
  planBox([[bx0 - 0.08, by0 - 0.08], [bx1 + 0.08, by0 - 0.08], [bx1 + 0.08, by1 + 0.08], [bx0 - 0.08, by1 + 0.08]], 0, PLINTH, plinthColor);
  planBox([[bx0, by0], [dressWin0, by0], [dressWin0, by0 + t], [bx0, by0 + t]], PLINTH, PLINTH + bTop, bWall);
  planBox([[dressWin1, by0], [bx1, by0], [bx1, by0 + t], [dressWin1, by0 + t]], PLINTH, PLINTH + bTop, bWall);
  planBox([[dressWin0, by0], [dressWin1, by0], [dressWin1, by0 + t], [dressWin0, by0 + t]], PLINTH, PLINTH + dressSill, bWall);
  planBox([[dressWin0, by0], [dressWin1, by0], [dressWin1, by0 + t], [dressWin0, by0 + t]], PLINTH + dressHead, PLINTH + bTop, bWall);
  planBox([[bx1 - t, by0], [bx1, by0], [bx1, steamWin0], [bx1 - t, steamWin0]], PLINTH, PLINTH + bTop, bWall);
  planBox([[bx1 - t, steamWin1], [bx1, steamWin1], [bx1, by1], [bx1 - t, by1]], PLINTH, PLINTH + bTop, bWall);
  planBox([[bx1 - t, steamWin0], [bx1, steamWin0], [bx1, steamWin1], [bx1 - t, steamWin1]], PLINTH, PLINTH + steamSill, bWall);
  planBox([[bx1 - t, steamWin0], [bx1, steamWin0], [bx1, steamWin1], [bx1 - t, steamWin1]], PLINTH + steamHead, PLINTH + bTop, bWall);
  planBox([[bx0, by1 - t], [bx1, by1 - t], [bx1, by1], [bx0, by1]], PLINTH, PLINTH + bTop, bWall);
  planBox([[bx0, by0], [bx0 + t, by0], [bx0 + t, bDoor0], [bx0, bDoor0]], PLINTH, PLINTH + bTop, bWall);
  planBox([[bx0, bDoor1], [bx0 + t, bDoor1], [bx0 + t, by1], [bx0, by1]], PLINTH, PLINTH + bTop, bWall);
  planBox([[bx0, bDoor0], [bx0 + t, bDoor0], [bx0 + t, bDoor1], [bx0, bDoor1]], PLINTH + bDoorHead, PLINTH + bTop, bWall);
  planBox([[partX0, partY0], [partX1, partY0], [partX1, partDoor0], [partX0, partDoor0]], PLINTH, PLINTH + bTop, 0xd7c4a8);
  planBox([[partX0, partDoor1], [partX1, partDoor1], [partX1, partY1], [partX0, partY1]], PLINTH, PLINTH + bTop, 0xd7c4a8);
  planBox([[partX0, partDoor0], [partX1, partDoor0], [partX1, partDoor1], [partX0, partDoor1]], PLINTH + partDoorHead, PLINTH + bTop, 0xd7c4a8);
  addOpeningFrame(bx0, bx0 + t, bDoor0, bDoor1, PLINTH, PLINTH + bDoorHead, false);
  addOpeningFrame(dressWin0, dressWin1, by0, by0 + t, PLINTH + dressSill, PLINTH + dressHead, true);
  addOpeningFrame(bx1 - t, bx1, steamWin0, steamWin1, PLINTH + steamSill, PLINTH + steamHead, true);
  // Двускатная крыша: длинная сторона бани восток–запад, конёк по ней, скаты на север и юг.
  {
    const ov = 0.22;
    const eW = bx0 - ov;
    const eE = bx1 + ov;
    const nS = by0 - ov;
    const nN = by1 + ov;
    const nR = (by0 + by1) / 2;
    const eave = PLINTH + bTop;
    const rise = Math.tan(22 * Math.PI / 180) * (nR - nS);
    const ridge = eave + rise;
    const dz = 0.1;
    const V = (e, n, z) => {
      const [x, zz] = planToWorld(e, n);
      return [x, z, zz];
    };
    const SWo = V(eW, nS, eave);
    const SEo = V(eE, nS, eave);
    const NWo = V(eW, nN, eave);
    const NEo = V(eE, nN, eave);
    const RWo = V(eW, nR, ridge);
    const REo = V(eE, nR, ridge);
    const SWi = V(eW, nS, eave - dz);
    const SEi = V(eE, nS, eave - dz);
    const NWi = V(eW, nN, eave - dz);
    const NEi = V(eE, nN, eave - dz);
    const RWi = V(eW, nR, ridge - dz);
    const REi = V(eE, nR, ridge - dz);
    const tris = [];
    const quad = (a, b, c, d) => {
      tris.push([a, b, c], [a, c, d]);
    };
    quad(SWo, SEo, REo, RWo);
    quad(NWo, RWo, REo, NEo);
    quad(SWi, RWi, REi, SEi);
    quad(NWi, NEi, REi, RWi);
    quad(SWo, SWi, SEi, SEo);
    quad(NWo, NEo, NEi, NWi);
    quad(SWo, RWo, RWi, SWi);
    quad(NWo, NWi, RWi, RWo);
    quad(SEo, SEi, REi, REo);
    quad(NEo, REo, REi, NEi);
    quad(RWo, REo, REi, RWi);
    asRoof(addMesh(geometryFromTriangles(tris), 0x5c4033));
    const gable = (e) => {
      const a = V(e, by0, eave);
      const b = V(e, by1, eave);
      const c = V(e, nR, ridge - dz - 0.02);
      return [[a, b, c], [a, c, b]];
    };
    addMesh(geometryFromTriangles([...gable(bx0 + 0.02), ...gable(bx1 - 0.02)]), bWall);
    const steamE = (partX1 + bx1) / 2;
    const [px, pz] = planToWorld(steamE, nR);
    const pipeH = 0.9;
    const pipeY = ridge + 0.22;
    const pipe = new THREE.Mesh(
      new THREE.CylinderGeometry(0.1, 0.11, pipeH, 16),
      new THREE.MeshLambertMaterial({ color: 0x3c3530 })
    );
    pipe.position.set(px, pipeY, pz);
    pipe.castShadow = true;
    pipe.receiveShadow = true;
    pipe.userData.roof = true;
    bucket.add(pipe);
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.14, 0.05, 16),
      new THREE.MeshLambertMaterial({ color: 0x2a2622 })
    );
    cap.position.set(px, pipeY + pipeH / 2 + 0.01, pz);
    cap.castShadow = true;
    cap.userData.roof = true;
    bucket.add(cap);
  }

  // Мангальная зона 5×3 м, повёрнута на 90° против часовой:
  // длинная сторона на север, мангал на северном крае, дорожка с юга.
  const q0 = 17.655;
  const q1 = 20.655;
  const r0 = 3.45;
  const r1 = 8.45;
  addSlab([[q0, r0], [q1, r0], [q1, r1], [q0, r1]], 0.03, 0.035, 0xe6d3b0, false);
  const kkEave = 2.35;
  const kkPost = 0.1;
  const kkInset = 0.14;
  const postAt = (px, py) => planBox([
    [px - kkPost, py - kkPost], [px + kkPost, py - kkPost],
    [px + kkPost, py + kkPost], [px - kkPost, py + kkPost],
  ], 0, kkEave, 0x6a727a);
  const nMid = (r0 + r1) / 2;
  postAt(q0 + kkInset, r0 + kkInset);
  postAt(q1 - kkInset, r0 + kkInset);
  postAt(q1 - kkInset, r1 - kkInset);
  postAt(q0 + kkInset, r1 - kkInset);
  postAt(q0 + kkInset, nMid);
  postAt(q1 - kkInset, nMid);
  const kkOv = 0.18;
  const eR = (q0 + q1) / 2;
  const kkRise = Math.tan(22 * Math.PI / 180) * (1.5 + kkOv);
  const kkRidge = kkEave + kkRise;
  const beam = (e0, n0, e1, n1, z) => {
    const t = 0.035;
    const eLo = Math.min(e0, e1) - (e0 === e1 ? t : 0);
    const eHi = Math.max(e0, e1) + (e0 === e1 ? t : 0);
    const nLo = Math.min(n0, n1) - (n0 === n1 ? t : 0);
    const nHi = Math.max(n0, n1) + (n0 === n1 ? t : 0);
    return asRoof(planBox(
      [[eLo, nLo], [eHi, nLo], [eHi, nHi], [eLo, nHi]],
      z - t, z + t, 0x6a727a
    ));
  };
  beam(q0, r0, q1, r0, kkEave - 0.04);
  beam(q0, r1, q1, r1, kkEave - 0.04);
  beam(q0, r0, q0, r1, kkEave - 0.04);
  beam(q1, r0, q1, r1, kkEave - 0.04);
  beam(eR, r0, eR, r1, kkRidge - 0.05);
  const gN1 = r1 - 0.4;
  const gN0 = gN1 - 0.45;
  const gE0 = eR - 1.25;
  const gE1 = eR + 1.25;
  const bowl0 = 0.72;
  const bowl1 = 0.9;
  const legAt = (px, py) => planBox([
    [px - 0.04, py - 0.04], [px + 0.04, py - 0.04],
    [px + 0.04, py + 0.04], [px - 0.04, py + 0.04],
  ], 0.065, bowl0, 0x3c3530);
  legAt(gE0, gN1);
  legAt(gE1, gN1);
  legAt(gE1, gN0);
  legAt(gE0, gN0);
  planBox([[gE0, gN0], [gE1, gN0], [gE1, gN1], [gE0, gN1]], bowl0, bowl1, 0x2c2824);
  planBox([
    [gE0 + 0.06, gN0 + 0.06], [gE1 - 0.06, gN0 + 0.06],
    [gE1 - 0.06, gN1 - 0.06], [gE0 + 0.06, gN1 - 0.06],
  ], bowl1 - 0.015, bowl1 + 0.01, 0x6a727a);
  const shelfN1 = gN1 - 0.06;
  const shelfN0 = shelfN1 - 0.30;
  const shelfE0 = gE0 + 0.15;
  const shelfE1 = gE1 - 0.15;
  planBox([
    [shelfE0, shelfN0], [shelfE1, shelfN0], [shelfE1, shelfN1], [shelfE0, shelfN1],
  ], 0.28, 0.33, 0x5c4033);
  const woodLog = (e, n0, n1, r, y, color) => {
    const [x0, z0] = planToWorld(e, n0);
    const [x1, z1] = planToWorld(e, n1);
    const a = new THREE.Vector3(x0, y, z0);
    const b = new THREE.Vector3(x1, y, z1);
    const dir = new THREE.Vector3().subVectors(b, a);
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(r, r, dir.length(), 8),
      new THREE.MeshLambertMaterial({ color })
    );
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    bucket.add(mesh);
  };
  const tones = [0xf0d7b4, 0xe4c9a0, 0xd7b48a, 0xf6e2c4, 0xc9a36a];
  const shelfTop = 0.33;
  let tone = 0;
  const lay = (de, dn, len, r, y) => {
    const n = shelfN1 - 0.01 + dn;
    woodLog(shelfE0 + de, n, n - len, r, y, tones[tone % tones.length]);
    tone += 1;
    return { de, r, y };
  };
  const onShelf = (de, dn, len, r) => lay(de, dn, len, r, shelfTop + r - 0.004);
  // Центр полена в ложбине между двумя нижними, чтобы оно на них лежало.
  const inGroove = (a, b, dn, len, r) => {
    const de = (a.de + b.de) / 2;
    const lift = (s) => {
      const dh = de - s.de;
      const reach = s.r + r;
      return s.y + Math.sqrt(Math.max(0, reach * reach - dh * dh));
    };
    return lay(de, dn, len, r, Math.max(lift(a), lift(b)) - 0.004);
  };
  const base0 = onShelf(0.08, 0.00, 0.26, 0.055);
  const base1 = onShelf(0.19, 0.012, 0.23, 0.050);
  const base2 = onShelf(0.30, -0.008, 0.27, 0.052);
  const base3 = onShelf(0.41, 0.015, 0.22, 0.046);
  const base4 = onShelf(0.52, 0.00, 0.24, 0.048);
  onShelf(0.92, 0.02, 0.20, 0.044);
  onShelf(1.28, -0.01, 0.25, 0.050);
  onShelf(1.66, 0.012, 0.18, 0.042);
  onShelf(2.04, 0.00, 0.22, 0.046);
  const mid0 = inGroove(base0, base1, 0.008, 0.20, 0.048);
  const mid1 = inGroove(base1, base2, -0.01, 0.22, 0.050);
  const mid2 = inGroove(base2, base3, 0.012, 0.18, 0.044);
  const mid3 = inGroove(base3, base4, 0.00, 0.20, 0.046);
  inGroove(mid0, mid1, 0.006, 0.16, 0.042);
  inGroove(mid1, mid2, -0.006, 0.17, 0.046);
  inGroove(mid2, mid3, 0.004, 0.15, 0.040);
  const kV = (e, n, z) => {
    const [x, zz] = planToWorld(e, n);
    return [x, z, zz];
  };
  const wS = kV(q0 - kkOv, r0 - kkOv, kkEave);
  const wN = kV(q0 - kkOv, r1 + kkOv, kkEave);
  const eS = kV(q1 + kkOv, r0 - kkOv, kkEave);
  const eN = kV(q1 + kkOv, r1 + kkOv, kkEave);
  const rS = kV(eR, r0 - kkOv, kkRidge);
  const rN = kV(eR, r1 + kkOv, kkRidge);
  asRoof(addMesh(geometryFromTriangles([
    [wS, wN, rN], [wS, rN, rS],
    [eS, rS, rN], [eS, rN, eN],
  ]), 0x5c4033));

  sectionHeight = fenceH;
  addWallRun(plot[0], [gateX0, fenceY], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun([gateX1, fenceY], [kalX0, fenceY], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun([kalX1, fenceY], plot[1], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun(plot[1], plot[2], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun(plot[2], plot[3], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun(plot[3], plot[0], fenceT, 0, fenceH, 0x7d6a52);

  // Откат на запад, прочь от калитки. Калитка сразу за восточным столбом.
  const gateY = fenceY - 0.35;
  const gateTail = gateX0 - gateTailLen;
  addWallRun([gateTail, gateY], [gateX1, gateY], 0.04, 0.08, 1.46, 0x4e463c);
  addWallRun([gateTail, gateY], [gateX1, gateY], 0.015, 0.02, 0.07, 0x2c2824);
  planBox(
    [[gateX0 - 0.5, fenceY - 0.7], [gateX0 - 0.12, fenceY - 0.7], [gateX0 - 0.12, fenceY - 0.28], [gateX0 - 0.5, fenceY - 0.28]],
    0, 0.38, 0x2a2622
  );
  addWallRun([kalX0 + 0.08, fenceY], [kalX1 - 0.08, fenceY], 0.03, 0.02, 1.48, 0xa68455);

  for (const [px, py] of [
    [gateX0, fenceY], [gateX1, fenceY], [kalX0, fenceY], [kalX1, fenceY],
    plot[0], plot[1], plot[2], plot[3],
  ]) {
    planBox(
      [[px - 0.08, py - 0.08], [px + 0.08, py - 0.08], [px + 0.08, py + 0.08], [px - 0.08, py + 0.08]],
      0, 1.68, 0x4a4036
    );
  }
  sectionHeight = null;

  addSlab([[28.139, 18.478], [30.34, 18.478], [30.34, 19.877], [28.139, 19.877]], 0.07, 0.05, 0xefe6d4, false);
  for (const [sx, sy] of [[28.653, 19.178], [29.823, 19.178]]) {
    const [e, n] = planToWorld(sx, sy);
    const neck = new THREE.Mesh(
      new THREE.CylinderGeometry(0.34, 0.36, 0.42, 20),
      new THREE.MeshLambertMaterial({ color: 0xd9cfc0 })
    );
    neck.position.set(e, 0.28, n);
    neck.castShadow = true;
    neck.receiveShadow = true;
    bucket.add(neck);
    const lid = new THREE.Mesh(
      new THREE.CylinderGeometry(0.4, 0.4, 0.06, 20),
      new THREE.MeshLambertMaterial({ color: 0x6b4f2a })
    );
    lid.position.set(e, 0.5, n);
    lid.castShadow = true;
    bucket.add(lid);
  }
  {
    const [e, n] = planToWorld(wellE, wellN);
    const curb = new THREE.Mesh(
      new THREE.CylinderGeometry(0.52, 0.56, 0.18, 24),
      new THREE.MeshLambertMaterial({ color: 0xd6ebf7 })
    );
    curb.position.set(e, 0.12, n);
    curb.castShadow = true;
    curb.receiveShadow = true;
    bucket.add(curb);
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.32, 0.06, 20),
      new THREE.MeshLambertMaterial({ color: 0x1a6fbf })
    );
    cap.position.set(e, 0.22, n);
    cap.castShadow = true;
    bucket.add(cap);
  }

  // Coolray задом в западные ворота гаража, носом на дорогу.
  // Mazda перед гаражом, внутри участка, в полуметре к востоку от Кулрея.
  const d1a = gx0 + 0.51;
  const d1b = d1a + 2.4;
  const coolLen = 4.33;
  const inside = 1.3;
  addParkedModel({
    url: "./models/geely-coolray.glb",
    length: coolLen,
    heading: "north",
    centerE: (d1a + d1b) / 2,
    centerN: gy1 - inside + coolLen / 2,
  });
  const mazdaLen = 4.55;
  const mazdaHalfW = 1.037;
  const coolHalfW = 1.019;
  const mazdaNorth = fenceY - 0.35 - 0.6;
  const mazdaSouth = gy1 + 0.8;
  addParkedModel({
    url: "./models/mazda-cx5.glb",
    length: mazdaLen,
    heading: "north",
    centerE: (d1a + d1b) / 2 + coolHalfW + 0.5 + mazdaHalfW,
    centerN: (mazdaNorth + mazdaSouth) / 2,
  });

  const [cx, cz] = planToWorld(-22, 31);
  const origin = new THREE.Vector3(cx, 1.6, cz);
  const southDir = cadastralNorth.clone().negate();
  const westDir = cadastralEast.clone().negate();
  const rose = new THREE.Group();
  const arm = (dir, len, color) => {
    rose.add(new THREE.ArrowHelper(dir, origin, len, color, len * 0.22, len * 0.1));
  };
  arm(cadastralNorth, 7, 0x16320f);
  arm(cadastralEast, 4.5, 0x6a727a);
  arm(southDir, 4.5, 0x6a727a);
  arm(westDir, 4.5, 0x6a727a);
  const disc = new THREE.Mesh(
    new THREE.CircleGeometry(0.55, 24),
    new THREE.MeshLambertMaterial({ color: 0xf4efe8 })
  );
  disc.rotation.x = -Math.PI / 2;
  disc.position.set(cx, 1.45, cz);
  rose.add(disc);
  const mark = (text, dir, len) => {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = text === "С" ? "#16320f" : "#3a4148";
    ctx.font = "bold 84px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 64, 68);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: new THREE.CanvasTexture(canvas),
      depthTest: true,
      depthWrite: false,
      alphaTest: 0.4,
    }));
    sprite.position.copy(origin).addScaledVector(dir, len + 1.3);
    sprite.position.y = 2.4;
    sprite.scale.set(2.4, 2.4, 1);
    rose.add(sprite);
  };
  mark("С", cadastralNorth, 7);
  mark("В", cadastralEast, 4.5);
  mark("Ю", southDir, 4.5);
  mark("З", westDir, 4.5);
  sharedGroup.add(rose);
}

const WEST_U = [0.181945681134421, -0.9833085828551136];
const WEST_IN = [0.9833085828551136, 0.181945681134421];

function ai(along, inset) {
  return [
    -18 + along * WEST_U[0] + inset * WEST_IN[0],
    22.877 + along * WEST_U[1] + inset * WEST_IN[1],
  ];
}

// Дом повёрнут параллельно северному забору: локальный +X смотрит на юг, вход — на запад.
const WEST_OX = 13.52913028853758;
const WEST_OY = 16.58501426667908;
function westPlan(lx, ly) {
  return [WEST_OX - ly, WEST_OY - lx];
}

function westHouseMatrix() {
  const samples = [[0, 0], [12.71, 0], [0, 17.41]];
  const src = samples.map(([x, y]) => {
    const [e, n] = planToWorld(x, y);
    return new THREE.Vector3(e, 0, n);
  });
  const dst = samples.map(([x, y]) => {
    const [px, py] = westPlan(x, y);
    const [e, n] = planToWorld(px, py);
    return new THREE.Vector3(e, 0, n);
  });
  // Вверх остаётся вверх. Отражение в плане снимает зеркало северной модели.
  const basis = (o, a, b) => {
    const x = a.clone().sub(o);
    x.y = 0;
    x.normalize();
    const zRaw = b.clone().sub(o);
    zRaw.y = 0;
    const y = new THREE.Vector3(0, 1, 0);
    const z = new THREE.Vector3().crossVectors(x, y);
    if (z.dot(zRaw) < 0) z.negate();
    z.normalize();
    return new THREE.Matrix4().makeBasis(x, y, z);
  };
  const R = basis(dst[0], dst[1], dst[2]).multiply(basis(src[0], src[1], src[2]).invert());
  const t = dst[0].clone().sub(src[0].clone().applyMatrix4(R));
  R.setPosition(t);
  return R;
}

function addSlabHole(outer, holePts, y0, height, color) {
  const shape = shapeFromPlan(outer);
  const hole = shapeFromPlan(holePts);
  const pts = hole.getPoints();
  pts.reverse();
  const path = new THREE.Path();
  pts.forEach((p, i) => (i === 0 ? path.moveTo(p.x, p.y) : path.lineTo(p.x, p.y)));
  shape.holes.push(path);
  const geom = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
  geom.rotateX(-Math.PI / 2);
  geom.translate(0, y0, 0);
  return addMesh(geom, color, false);
}

const gltfLoader = new GLTFLoader();
gltfLoader.setMeshoptDecoder(MeshoptDecoder);
try {
  if (typeof MeshoptDecoder.useWorkers === "function") {
    MeshoptDecoder.useWorkers(Math.min(2, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)));
  }
} catch {
  /* ignore */
}
const ktx2Loader = new KTX2Loader()
  .setTranscoderPath("./vendor/basis/")
  .detectSupport(renderer);
gltfLoader.setKTX2Loader(ktx2Loader);

spaceTurtleApi = mountSpaceTurtle({
  scene,
  loader: gltfLoader,
  url: "./models/sea-turtle-hawksbill.glb?v=1",
  diskPoint: () => groundBottom.position,
  diskRadius: () => Math.max(20, skyDomeRadius * 0.998),
  iceMap: iceDiskTex,
  renderer,
});
// Черепаха сразу после первого кадра дома (не idle 4с и не при провале).
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    spaceTurtleApi?.ensureLoaded?.().catch?.(() => {});
  });
});

// Модель из glb: длина вдоль Z, вверх Y. Нос на запад или на север, длина заводская.
// Верх плитки 0.065. Колёса — по вершинам шины (AABB колеса Mazda ниже протектора).
const PAVER_TOP = 0.065;

function addParkedModel({ url, length, centerE, centerN, heading = "west", planYawDeg = null, groundY = null }) {
  // groundY — верх покрытия; иначе PAVER_TOP. Шина садится на этот уровень.
  const top = groundY != null ? groundY : PAVER_TOP;
  const ground = top;
  const parent = bucket;
  const holder = new THREE.Group();
  // planYawDeg — курс носа в плане: 0° = +X (восток), 90° = +Y (север).
  const forward = planYawDeg != null
    ? planDeltaToWorld(Math.cos(planYawDeg * Math.PI / 180), Math.sin(planYawDeg * Math.PI / 180))
    : heading === "north"
      ? new THREE.Vector3(Math.sin(AZ_Y), 0, Math.cos(AZ_Y))
      : heading === "east"
        ? new THREE.Vector3(-Math.sin(AZ_X), 0, -Math.cos(AZ_X))
        : new THREE.Vector3(Math.sin(AZ_X), 0, Math.cos(AZ_X));
  const up = new THREE.Vector3(0, 1, 0);
  const side = new THREE.Vector3().crossVectors(forward, up).normalize();
  holder.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(forward, up, side));
  const [wx, wz] = planToWorld(centerE, centerN);
  holder.position.set(wx, 0, wz);
  parent.add(holder);
  // Машины стартуют сразу после постановки пустого держателя, вместе с домом.
  const startCarLoad = () => {
    gltfLoader.load(url, (gltf) => {
      const model = gltf.scene;
      model.rotation.y = Math.PI / 2;
      const fit = new THREE.Group();
      fit.add(model);
      fit.updateMatrixWorld(true);
      const size = new THREE.Box3().setFromObject(fit).getSize(new THREE.Vector3());
      fit.scale.setScalar(length / size.x);
      fit.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(fit);
      const center = box.getCenter(new THREE.Vector3());
      const tire = carTireMinY(fit);
      const foot = Number.isFinite(tire) ? tire : box.min.y;
      fit.position.set(-center.x, ground - foot, -center.z);
      prepareCarModel(model, url);
      // Уличный Spot (слой 2) + тени ночью: иначе машина не принимает свет навеса.
      holder.userData.outdoorLit = true;
      fit.traverse((o) => {
        if (!o.isMesh) return;
        o.userData.outdoorLit = true;
        o.layers.enable(0);
        o.layers.enable(OUTDOOR_LIT_LAYER);
        o.castShadow = true;
        o.receiveShadow = true;
      });
      holder.add(fit);
      holder.userData.carFoot = carFootprint(holder);
      if (holder.userData.carFoot) {
        measureFootPoly(holder.userData.carFoot);
        holder.userData.carFoot.kind = "car";
        registerCarFoot(holder);
        // сменить вариант — сбросить кэш walk для затронутых id
        walkCacheByVariant.clear();
      }
      if (tourActive) enqueueTourShadowRefresh();
      else enqueueInspectShadowRefresh();
    });
  };
  startCarLoad();
  holder.userData.canopy = true;
}

function carFootprint(holder) {
  holder.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(holder.matrixWorld).invert();
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const m = new THREE.Matrix4();
  holder.traverse((obj) => {
    if (!obj.isMesh || !obj.visible || !obj.geometry || !obj.geometry.attributes.position) return;
    const pos = obj.geometry.attributes.position;
    m.multiplyMatrices(inv, obj.matrixWorld);
    const step = Math.max(1, Math.floor(pos.count / 500));
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m);
      box.expandByPoint(v);
    }
  });
  if (box.isEmpty()) return null;
  return [
    [box.min.x, box.min.z],
    [box.max.x, box.min.z],
    [box.max.x, box.max.z],
    [box.min.x, box.max.z],
  ].map(([x, z]) => {
    v.set(x, 0, z).applyMatrix4(holder.matrixWorld);
    return [v.x, v.z];
  });
}

function addWestVariant() {
  bucket = westGroup;
  const houseWest = houseRig.clone();
  houseWest.matrixAutoUpdate = false;
  houseWest.matrix.copy(westHouseMatrix());
  houseWest.matrixWorldNeedsUpdate = true;
  westGroup.add(houseWest);

  const houseHole = [
    [0, 0], [12.71, 0], [12.71, 14.59], [8.62, 14.59],
    [8.62, 18.88], [4.84, 18.88], [4.84, 17.41], [0, 17.41],
  ].map(([x, y]) => westPlan(x, y));
  const blind = [
    [14.529, 17.585], [14.529, 2.875], [-2.061, 2.875], [-2.061, 6.965],
    [-6.351, 6.965], [-6.351, 12.745], [-4.881, 12.745], [-4.881, 17.585],
  ];
  addSlabHole(blind, houseHole, 0.06, 0.02, 0xd4cfc4);

  // Баня восточнее дома. С севера на юг: предбанник, пар, хозблок.
  // Дорожка с середины правого края террасы прямо на восток, к двери предбанника.
  const bE0 = WEST_OX + 14;
  const bE1 = bE0 + 4;
  const doorC = WEST_OY - 10.905;
  const bN1 = doorC + 1.5;
  const bN0 = bN1 - 8;
  const predS = bN1 - 3;
  const parS = predS - 2.5;
  addSlabHole(
    [[bE0 - 1, bN0 - 1], [bE1 + 1, bN0 - 1], [bE1 + 1, bN1 + 1], [bE0 - 1, bN1 + 1]],
    [[bE0, bN0], [bE1, bN0], [bE1, bN1], [bE0, bN1]],
    0.06, 0.02, 0xd4cfc4
  );

  const fenceNorth = (north) => {
    const t = (north + 4.345) / (22.877 + 4.345);
    return [-12.963 + t * (-18 + 12.963), north];
  };
  const wallN = westPlan(0, 17.41);
  const wallS = westPlan(4.84, 17.41);
  const gateN = fenceNorth(wallN[1]);
  const gateS = fenceNorth(wallS[1]);
  const fenceAlong = 27.683 / 27.222;
  const kalN = fenceNorth(wallS[1] - 0.9 / fenceAlong);
  const kalS = fenceNorth(wallS[1] - (0.9 + 1.05) / fenceAlong);
  const courtS = fenceNorth(westPlan(12.71, 14.59)[1]);
  addSlab([
    [gateN[0] - 5 * WEST_IN[0], gateN[1] - 5 * WEST_IN[1]],
    [kalS[0] - 5 * WEST_IN[0], kalS[1] - 5 * WEST_IN[1]],
    kalS, gateN,
  ], 0.03, 0.035, 0xe6d3b0, false);
  addSlab([
    gateN, courtS,
    westPlan(12.71, 14.59), westPlan(8.62, 14.59), westPlan(8.62, 18.88),
    westPlan(4.84, 18.88), westPlan(4.84, 17.41), westPlan(0, 17.41),
  ], 0.03, 0.035, 0xe6d3b0, false);
  addSlab([
    [WEST_OX, doorC - 1], [WEST_OX, doorC + 1],
    [bE0, doorC + 1], [bE0, doorC - 1],
  ], 0.03, 0.035, 0xe6d3b0, false);
  const wellE = 3.85;
  const wellN = westPlan(12.71, 0)[1] - 6;
  addSlab([[wellE - 0.5, wellN + 5], [wellE + 0.5, wellN + 5], [wellE + 0.5, wellN + 1], [wellE - 0.5, wellN + 1]], 0.03, 0.035, 0xe6d3b0, false);
  addSlab([[wellE - 1, wellN - 1], [wellE + 1, wellN - 1], [wellE + 1, wellN + 1], [wellE - 1, wellN + 1]], 0.03, 0.035, 0xe6d3b0, false);
  addSlab([[27.24, 17.68], [31.24, 17.68], [31.24, 20.88], [27.24, 20.88]], 0.03, 0.035, 0xe6d3b0, false);

  const t = 0.18;
  const top = PLINTH + 2.45;
  const doorHead = PLINTH + 2.05;
  const wall = 0xf4efe8;
  const part = 0xd7c4a8;
  const box = (e0, e1, n0, n1, z0, z1, color) => {
    planBox([[e0, n0], [e1, n0], [e1, n1], [e0, n1]], z0, z1, color);
  };
  box(bE0 - 0.08, bE1 + 0.08, bN0 - 0.08, bN1 + 0.08, 0, PLINTH, plinthColor);
  const predA = doorC - 0.45;
  const predB = doorC + 0.45;
  const hozC = (bN0 + parS) / 2;
  const hozA = hozC - 0.45;
  const hozB = hozC + 0.45;
  const westIn = bE0 + t;
  box(bE0, westIn, bN0 + t, hozA, PLINTH, top, wall);
  box(bE0, westIn, hozB, predA, PLINTH, top, wall);
  box(bE0, westIn, predB, bN1 - t, PLINTH, top, wall);
  box(bE0, westIn, predA, predB, doorHead, top, wall);
  box(bE0, westIn, hozA, hozB, doorHead, top, wall);
  const east = bE1 - t;
  const predWa = doorC - 0.6;
  const predWb = doorC + 0.6;
  const parC = (parS + predS) / 2;
  const parWa = parC - 0.8;
  const parWb = parC + 0.8;
  box(east, bE1, predWb, bN1 - t, PLINTH, top, wall);
  box(east, bE1, parWb, predWa, PLINTH, top, wall);
  box(east, bE1, bN0 + t, parWa, PLINTH, top, wall);
  box(east, bE1, predWa, predWb, PLINTH, PLINTH + 0.9, wall);
  box(east, bE1, predWa, predWb, PLINTH + 1.85, top, wall);
  box(east, bE1, parWa, parWb, PLINTH, PLINTH + 1.25, wall);
  box(east, bE1, parWa, parWb, PLINTH + 1.85, top, wall);
  box(bE0, bE1, bN1 - t, bN1, PLINTH, top, wall);
  box(bE0, bE1, bN0, bN0 + t, PLINTH, top, wall);
  const innerE = bE1 - t;
  const gap0 = westIn + 0.09;
  const gap1 = gap0 + 0.8;
  box(westIn, gap0, predS - 0.06, predS + 0.06, PLINTH, top, part);
  box(gap1, innerE, predS - 0.06, predS + 0.06, PLINTH, top, part);
  box(gap0, gap1, predS - 0.06, predS + 0.06, PLINTH + 2.0, top, part);
  box(westIn, innerE, parS - 0.06, parS + 0.06, PLINTH, top, part);
  const frame = (e0, e1, n0, n1, z0, z1, withSill) => {
    const fw = 0.07;
    const alongN = n1 - n0 >= e1 - e0;
    if (alongN) {
      box(e0, e1, n0, n0 + fw, z0, z1, FRAME);
      box(e0, e1, n1 - fw, n1, z0, z1, FRAME);
      box(e0, e1, n0, n1, z1 - fw, z1, FRAME);
      if (withSill) box(e0, e1, n0, n1, z0, z0 + fw, FRAME);
    } else {
      box(e0, e0 + fw, n0, n1, z0, z1, FRAME);
      box(e1 - fw, e1, n0, n1, z0, z1, FRAME);
      box(e0, e1, n0, n1, z1 - fw, z1, FRAME);
      if (withSill) box(e0, e1, n0, n1, z0, z0 + fw, FRAME);
    }
  };
  frame(bE0, westIn, predA, predB, PLINTH, doorHead, false);
  frame(bE0, westIn, hozA, hozB, PLINTH, doorHead, false);
  frame(gap0, gap1, predS - 0.06, predS + 0.06, PLINTH, PLINTH + 2.0, false);
  frame(east, bE1, predWa, predWb, PLINTH + 0.9, PLINTH + 1.85, true);
  frame(east, bE1, parWa, parWb, PLINTH + 1.25, PLINTH + 1.85, true);
  // Двускатная крыша: конёк вдоль бани, скаты на восток и запад. Труба из парной.
  {
    const ov = 0.22;
    const eW = bE0 - ov;
    const eE = bE1 + ov;
    const nS = bN0 - ov;
    const nN = bN1 + ov;
    const eR = (bE0 + bE1) / 2;
    const eave = top;
    const rise = Math.tan(22 * Math.PI / 180) * (eR - eW);
    const ridge = eave + rise;
    const dz = 0.1;
    const V = (e, n, z) => {
      const [x, zz] = planToWorld(e, n);
      return [x, z, zz];
    };
    const WSo = V(eW, nS, eave);
    const WNo = V(eW, nN, eave);
    const ESo = V(eE, nS, eave);
    const ENo = V(eE, nN, eave);
    const RSo = V(eR, nS, ridge);
    const RNo = V(eR, nN, ridge);
    const WSi = V(eW, nS, eave - dz);
    const WNi = V(eW, nN, eave - dz);
    const ESi = V(eE, nS, eave - dz);
    const ENi = V(eE, nN, eave - dz);
    const RSi = V(eR, nS, ridge - dz);
    const RNi = V(eR, nN, ridge - dz);
    const tris = [];
    const quad = (a, b, c, d) => {
      tris.push([a, b, c], [a, c, d]);
    };
    quad(WSo, WNo, RNo, RSo);
    quad(ESo, RSo, RNo, ENo);
    quad(WSi, RSi, RNi, WNi);
    quad(ESi, ENi, RNi, RSi);
    quad(WSo, WSi, WNi, WNo);
    quad(ESo, ENo, ENi, ESi);
    quad(WSo, RSo, RSi, WSi);
    quad(ESo, ESi, RSi, RSo);
    quad(WNo, WNi, RNi, RNo);
    quad(ENo, RNo, RNi, ENi);
    quad(RSo, RNo, RNi, RSi);
    asRoof(addMesh(geometryFromTriangles(tris), 0x5c4033));
    const gable = (n) => {
      const a = V(bE0, n, eave);
      const b = V(bE1, n, eave);
      const c = V(eR, n, ridge - dz - 0.02);
      return [[a, b, c], [a, c, b]];
    };
    addMesh(geometryFromTriangles([...gable(bN0 + 0.02), ...gable(bN1 - 0.02)]), wall);
    const parMid = (parS + predS) / 2;
    const [px, pz] = planToWorld(eR, parMid);
    const pipeH = 0.9;
    const pipeY = ridge + 0.22;
    const pipe = new THREE.Mesh(
      new THREE.CylinderGeometry(0.1, 0.11, pipeH, 16),
      new THREE.MeshLambertMaterial({ color: 0x3c3530 })
    );
    pipe.position.set(px, pipeY, pz);
    pipe.castShadow = true;
    pipe.receiveShadow = true;
    pipe.userData.roof = true;
    bucket.add(pipe);
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.14, 0.05, 16),
      new THREE.MeshLambertMaterial({ color: 0x2a2622 })
    );
    cap.position.set(px, pipeY + pipeH / 2 + 0.01, pz);
    cap.castShadow = true;
    cap.userData.roof = true;
    bucket.add(cap);
  }

  // Навес на две машины, в метре от стены, расширен на север — влево от въезда.
  // Конёк поперёк стены: скаты на север и юг, снег не идёт на дом.
  const nS = wallN[1] - 3.8;
  const nN = nS + 6.5;
  const eNear = wallN[0] - 1;
  const eFar = eNear - 6;
  const paveN = nN + 1;
  const fenceLo = fenceNorth(wallN[1]);
  const fenceHi = fenceNorth(paveN);
  addSlab([
    fenceLo,
    fenceHi,
    [wallN[0], paveN],
    [wallN[0], wallN[1]],
  ], 0.03, 0.035, 0xe6d3b0, false);
  const ov = 0.4;
  const eave = 2.5;
  const nR = (nS + nN) / 2;
  const nSouth = nS - ov;
  const nNorth = nN + ov;
  const eW = eFar - ov;
  const eE = eNear + ov;
  const rise = Math.tan(22 * Math.PI / 180) * (nR - nSouth);
  const ridge = eave + rise;
  const dz = 0.08;
  const steel = 0x6a727a;
  const post = 0.12;
  const eMid = (eFar + eNear) / 2;
  withCanopy(() => {
  for (const [pe, pn] of [[eFar, nS], [eFar, nN], [eNear, nS], [eNear, nN], [eMid, nS], [eMid, nN]]) {
    planBox(
      [[pe - post / 2, pn - post / 2], [pe + post / 2, pn - post / 2], [pe + post / 2, pn + post / 2], [pe - post / 2, pn + post / 2]],
      0, eave, steel
    );
  }
  const tube = 0.07;
  const steelTube = (e0, n0, z0, e1, n1, z1) => {
    const [x0, zz0] = planToWorld(e0, n0);
    const [x1, zz1] = planToWorld(e1, n1);
    const a = new THREE.Vector3(x0, z0, zz0);
    const b = new THREE.Vector3(x1, z1, zz1);
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    if (len < 1e-4) return;
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(tube, tube, len),
      new THREE.MeshLambertMaterial({ color: steel })
    );
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.normalize());
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    bucket.add(mesh);
    return mesh;
  };
  const under = 0.05;
  asRoof(steelTube(eFar, nS, eave - tube, eNear, nS, eave - tube));
  asRoof(steelTube(eFar, nN, eave - tube, eNear, nN, eave - tube));
  asRoof(steelTube(eFar, nR, ridge - under, eNear, nR, ridge - under));
  const V = (e, n, z) => {
    const [x, zz] = planToWorld(e, n);
    return [x, z, zz];
  };
  const SWo = V(eW, nSouth, eave);
  const SEo = V(eE, nSouth, eave);
  const NWo = V(eW, nNorth, eave);
  const NEo = V(eE, nNorth, eave);
  const RWo = V(eW, nR, ridge);
  const REo = V(eE, nR, ridge);
  const SWi = V(eW, nSouth, eave - dz);
  const SEi = V(eE, nSouth, eave - dz);
  const NWi = V(eW, nNorth, eave - dz);
  const NEi = V(eE, nNorth, eave - dz);
  const RWi = V(eW, nR, ridge - dz);
  const REi = V(eE, nR, ridge - dz);
  const tris = [];
  const quad = (a, b, c, d) => {
    tris.push([a, b, c], [a, c, d]);
  };
  quad(SWo, SEo, REo, RWo);
  quad(NWo, RWo, REo, NEo);
  quad(SWi, RWi, REi, SEi);
  quad(NWi, NEi, REi, RWi);
  quad(SWo, SWi, SEi, SEo);
  quad(NWo, NEo, NEi, NWi);
  quad(SWo, RWo, RWi, SWi);
  quad(NWo, NWi, RWi, RWo);
  quad(SEo, SEi, REi, REo);
  quad(NEo, REo, REi, NEi);
  quad(RWo, REo, REi, RWi);
  asRoof(addMesh(geometryFromTriangles(tris), 0x3a4148));
  const gable = (e) => {
    const a = V(e, nS, eave);
    const b = V(e, nN, eave);
    const c = V(e, nR, ridge - dz - 0.02);
    return [[a, b, c], [a, c, b]];
  };
  asRoof(addMesh(geometryFromTriangles([...gable(eFar + 0.02), ...gable(eNear - 0.02)]), 0xf4efe8));
  const carE = (eNear + eFar) / 2;
  const stall = (nN - nS) / 2;
  addParkedModel({
    url: "./models/geely-coolray.glb",
    length: 4.33,
    centerE: carE,
    centerN: nS + stall / 2,
  });
  addParkedModel({
    url: "./models/mazda-cx5.glb",
    length: 4.55,
    centerE: carE,
    centerN: nN - stall / 2,
  });
  });

  // Мангальная зона 5×3 м, длинная сторона параллельна южному забору,
  // южный край в 1,5 м от него. Мангал 2,5 м на западном крае.
  const terrE = WEST_OX - 1.745;
  const terrN = WEST_OY - 12.71;
  const fenceD = [-12.963, -4.345];
  const fenceC = [39.044, -10.647];
  const fdx = fenceC[0] - fenceD[0];
  const fdy = fenceC[1] - fenceD[1];
  const flen = Math.hypot(fdx, fdy);
  const along = [fdx / flen, fdy / flen];
  const inward = [-fdy / flen, fdx / flen];
  const shift = (p, dir, s) => [p[0] + dir[0] * s, p[1] + dir[1] * s];
  const fenceE = terrE - 4.5 * inward[0];
  const fenceN = fenceD[1] + ((fenceE - fenceD[0]) / fdx) * fdy;
  const southMid = shift([fenceE, fenceN], inward, 1.5);
  const kkSW = shift(southMid, along, -2.5);
  const kkSE = shift(southMid, along, 2.5);
  const kkNW = shift(kkSW, inward, 3);
  const kkNE = shift(kkSE, inward, 3);
  const edgeAtE = (a, b, e) => {
    const t = (e - a[0]) / (b[0] - a[0]);
    return [e, a[1] + t * (b[1] - a[1])];
  };
  const pathL = edgeAtE(kkNW, kkNE, terrE - 0.5);
  const pathR = edgeAtE(kkNW, kkNE, terrE + 0.5);
  addSlab([
    pathL, pathR, [terrE + 0.5, terrN], [terrE - 0.5, terrN],
  ], 0.03, 0.035, 0xe6d3b0, false);
  addSlab([kkSW, kkSE, kkNE, kkNW], 0.03, 0.035, 0xe6d3b0, false);
  const kkEave = 2.35;
  const kkPost = 0.1;
  const kkInset = 0.14;
  const postAt = (p) => planBox([
    shift(shift(p, along, -kkPost), inward, -kkPost),
    shift(shift(p, along, kkPost), inward, -kkPost),
    shift(shift(p, along, kkPost), inward, kkPost),
    shift(shift(p, along, -kkPost), inward, kkPost),
  ], 0, kkEave, 0x6a727a);
  postAt(shift(shift(kkSW, along, kkInset), inward, kkInset));
  postAt(shift(shift(kkSE, along, -kkInset), inward, kkInset));
  postAt(shift(shift(kkNW, along, kkInset), inward, -kkInset));
  postAt(shift(shift(kkNE, along, -kkInset), inward, -kkInset));
  postAt(shift(southMid, inward, kkInset));
  postAt(shift(shift(southMid, inward, 3), inward, -kkInset));
  const kkOv = 0.18;
  const kkRise = Math.tan(22 * Math.PI / 180) * (1.5 + kkOv);
  const kkRidge = kkEave + kkRise;
  const kkWest = [(kkSW[0] + kkNW[0]) / 2, (kkSW[1] + kkNW[1]) / 2];
  const kkEast = [(kkSE[0] + kkNE[0]) / 2, (kkSE[1] + kkNE[1]) / 2];
  asRoof(steelTube(kkSW[0], kkSW[1], kkEave - 0.04, kkSE[0], kkSE[1], kkEave - 0.04));
  asRoof(steelTube(kkNW[0], kkNW[1], kkEave - 0.04, kkNE[0], kkNE[1], kkEave - 0.04));
  asRoof(steelTube(kkSW[0], kkSW[1], kkEave - 0.04, kkNW[0], kkNW[1], kkEave - 0.04));
  asRoof(steelTube(kkSE[0], kkSE[1], kkEave - 0.04, kkNE[0], kkNE[1], kkEave - 0.04));
  asRoof(steelTube(kkWest[0], kkWest[1], kkRidge - 0.05, kkEast[0], kkEast[1], kkRidge - 0.05));
  const grill0 = shift(shift(kkWest, along, 0.4), inward, -1.25);
  const grill1 = shift(shift(kkWest, along, 0.4), inward, 1.25);
  const grill2 = shift(grill1, along, 0.45);
  const grill3 = shift(grill0, along, 0.45);
  const bowl0 = 0.72;
  const bowl1 = 0.9;
  const legAt = (p) => planBox([
    shift(shift(p, along, -0.04), inward, -0.04),
    shift(shift(p, along, 0.04), inward, -0.04),
    shift(shift(p, along, 0.04), inward, 0.04),
    shift(shift(p, along, -0.04), inward, 0.04),
  ], 0.065, bowl0, 0x3c3530);
  legAt(grill0);
  legAt(grill1);
  legAt(grill2);
  legAt(grill3);
  planBox([grill0, grill1, grill2, grill3], bowl0, bowl1, 0x2c2824);
  planBox([
    shift(shift(grill0, inward, 0.06), along, 0.06),
    shift(shift(grill1, inward, -0.06), along, 0.06),
    shift(shift(grill2, inward, -0.06), along, -0.06),
    shift(shift(grill3, inward, 0.06), along, -0.06),
  ], bowl1 - 0.015, bowl1 + 0.01, 0x6a727a);
  const shelf0 = shift(shift(grill0, inward, 0.15), along, 0.06);
  const shelf1 = shift(shift(grill1, inward, -0.15), along, 0.06);
  const shelf2 = shift(shelf1, along, 0.30);
  const shelf3 = shift(shelf0, along, 0.30);
  planBox([shelf0, shelf1, shelf2, shelf3], 0.28, 0.33, 0x5c4033);
  const woodLog = (p0, p1, r, y, color) => {
    const [x0, zz0] = planToWorld(p0[0], p0[1]);
    const [x1, zz1] = planToWorld(p1[0], p1[1]);
    const a = new THREE.Vector3(x0, y, zz0);
    const b = new THREE.Vector3(x1, y, zz1);
    const dir = new THREE.Vector3().subVectors(b, a);
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(r, r, dir.length(), 8),
      new THREE.MeshLambertMaterial({ color })
    );
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    bucket.add(mesh);
  };
  const tones = [0x6b4428, 0x8a5a32, 0x5a3820, 0x7a5230];
  for (let i = 0; i < 7; i++) {
    const p = shift(shelf0, inward, 0.12 + i * 0.30);
    woodLog(p, shift(p, along, 0.28), 0.05, 0.38, tones[i % tones.length]);
  }
  for (let i = 0; i < 6; i++) {
    const p = shift(shift(shelf0, inward, 0.27 + i * 0.30), along, 0.02);
    woodLog(p, shift(p, along, 0.26), 0.045, 0.47, tones[(i + 2) % tones.length]);
  }
  const kV = (p, z) => {
    const [x, zz] = planToWorld(p[0], p[1]);
    return [x, z, zz];
  };
  const sW = shift(shift(kkSW, along, -kkOv), inward, -kkOv);
  const sE = shift(shift(kkSE, along, kkOv), inward, -kkOv);
  const nW = shift(shift(kkNW, along, -kkOv), inward, kkOv);
  const nE = shift(shift(kkNE, along, kkOv), inward, kkOv);
  const rW = shift(kkWest, along, -kkOv);
  const rE = shift(kkEast, along, kkOv);
  const kSWo = kV(sW, kkEave);
  const kSEo = kV(sE, kkEave);
  const kNWo = kV(nW, kkEave);
  const kNEo = kV(nE, kkEave);
  const kRWo = kV(rW, kkRidge);
  const kREo = kV(rE, kkRidge);
  asRoof(addMesh(geometryFromTriangles([
    [kSWo, kSEo, kREo], [kSWo, kREo, kRWo],
    [kNWo, kRWo, kREo], [kNWo, kREo, kNEo],
  ]), 0x5c4033));

  const plot = [[-18, 22.877], [32.835, 22.877], [39.044, -10.647], [-12.963, -4.345]];
  const fenceH = 1.5;
  const fenceT = 0.06;
  const g0 = gateN;
  const g1 = gateS;
  const leaf0 = [gateN[0] + 0.22 * WEST_IN[0], gateN[1] + 0.22 * WEST_IN[1]];
  const leaf1 = [gateS[0] + 0.22 * WEST_IN[0], gateS[1] + 0.22 * WEST_IN[1]];
  sectionHeight = fenceH;
  addWallRun(plot[0], plot[1], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun(plot[1], plot[2], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun(plot[2], plot[3], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun(plot[3], kalS, fenceT, 0, fenceH, 0x7d6a52);
  addWallRun(kalN, g1, fenceT, 0, fenceH, 0x7d6a52);
  addWallRun(g0, plot[0], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun(leaf0, leaf1, 0.04, 0.08, 1.46, 0x4e463c);
  addWallRun(leaf0, leaf1, 0.015, 0.02, 0.07, 0x2c2824);
  addWallRun(
    [kalN[0] + 0.06 * WEST_IN[0], kalN[1] + 0.06 * WEST_IN[1]],
    [kalS[0] + 0.06 * WEST_IN[0], kalS[1] + 0.06 * WEST_IN[1]],
    0.025, 0.02, 1.48, 0xa68455
  );
  planBox([
    [gateN[0] + 0.15, gateN[1] + 0.35],
    [gateN[0] + 0.55, gateN[1] + 0.35],
    [gateN[0] + 0.55, gateN[1] + 0.75],
    [gateN[0] + 0.15, gateN[1] + 0.75],
  ], 0, 0.38, 0x2a2622);
  for (const p of [plot[0], plot[1], plot[2], plot[3], g0, g1, kalN, kalS]) {
    planBox(
      [[p[0] - 0.08, p[1] - 0.08], [p[0] + 0.08, p[1] - 0.08], [p[0] + 0.08, p[1] + 0.08], [p[0] - 0.08, p[1] + 0.08]],
      0, 1.68, 0x4a4036
    );
  }
  sectionHeight = null;

  addSlab([[28.139, 18.478], [30.34, 18.478], [30.34, 19.877], [28.139, 19.877]], 0.07, 0.05, 0xefe6d4, false);
  for (const [sx, sy] of [[28.653, 19.178], [29.823, 19.178]]) {
    const [e, n] = planToWorld(sx, sy);
    const neck = new THREE.Mesh(
      new THREE.CylinderGeometry(0.34, 0.36, 0.42, 20),
      new THREE.MeshLambertMaterial({ color: 0xd9cfc0 })
    );
    neck.position.set(e, 0.28, n);
    neck.castShadow = true;
    neck.receiveShadow = true;
    bucket.add(neck);
    const lid = new THREE.Mesh(
      new THREE.CylinderGeometry(0.4, 0.4, 0.06, 20),
      new THREE.MeshLambertMaterial({ color: 0x6b4f2a })
    );
    lid.position.set(e, 0.5, n);
    lid.castShadow = true;
    bucket.add(lid);
  }
  {
    const [wx, wy] = [wellE, wellN];
    const [e, n] = planToWorld(wx, wy);
    const curb = new THREE.Mesh(
      new THREE.CylinderGeometry(0.52, 0.56, 0.18, 24),
      new THREE.MeshLambertMaterial({ color: 0xd6ebf7 })
    );
    curb.position.set(e, 0.12, n);
    curb.castShadow = true;
    curb.receiveShadow = true;
    bucket.add(curb);
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.32, 0.06, 20),
      new THREE.MeshLambertMaterial({ color: 0x1a6fbf })
    );
    cap.position.set(e, 0.22, n);
    cap.castShadow = true;
    bucket.add(cap);
  }
}

// Полукруглый парник из поликарбоната, 2 м в высоту, вдоль северного забора у септика.
function addGreenhouse() {
  const savedBucket = bucket;
  bucket = greenhouseGroup;
  const fenceY = 22.877;
  const radius = 2;
  const length = 6;
  const e1 = 27.24 - 0.55;
  const e0 = e1 - length;
  const nNorth = fenceY - 1.1;
  const nSouth = nNorth - radius * 2;
  const nC = (nSouth + nNorth) / 2;
  const foundH = 0.2;
  planBox(
    [[e0 - 0.1, nSouth - 0.1], [e1 + 0.1, nSouth - 0.1], [e1 + 0.1, nNorth + 0.1], [e0 - 0.1, nNorth + 0.1]],
    0, foundH, 0xc5c0b6, false
  );
  const V = (e, n, z) => {
    const [x, zz] = planToWorld(e, n);
    return [x, z, zz];
  };
  const segs = 18;
  const arch = (e, r) => {
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const a = (Math.PI * i) / segs;
      pts.push(V(e, nC - r * Math.cos(a), foundH + r * Math.sin(a)));
    }
    return pts;
  };
  const skinTris = [];
  const west = arch(e0, radius);
  const east = arch(e1, radius);
  for (let i = 0; i < segs; i++) {
    skinTris.push([west[i], east[i], east[i + 1]], [west[i], east[i + 1], west[i + 1]]);
  }
  const cap = (pts) => {
    const base = V(pts === west ? e0 : e1, nC, foundH);
    for (let i = 0; i < segs; i++) skinTris.push([base, pts[i], pts[i + 1]], [base, pts[i + 1], pts[i]]);
  };
  cap(west);
  cap(east);
  const skin = addMesh(geometryFromTriangles(skinTris), 0xd7eee8);
  skin.material.transparent = true;
  skin.material.opacity = 0.42;
  skin.material.depthWrite = false;
  const ribTris = [];
  const rib = (e) => {
    const inner = arch(e, radius);
    const outer = arch(e, radius + 0.035);
    for (let i = 0; i < segs; i++) {
      ribTris.push([inner[i], outer[i], outer[i + 1]], [inner[i], outer[i + 1], inner[i + 1]]);
    }
  };
  for (let e = e0; e <= e1 + 0.01; e += 1) rib(Math.min(e, e1));
  addMesh(geometryFromTriangles(ribTris), 0xb7bcc4);
  const doorN0 = nC - 0.45;
  const doorN1 = nC + 0.45;
  const doorTop = foundH + 1.7;
  planBox([[e0 - 0.04, doorN0 - 0.04], [e0 + 0.02, doorN0 - 0.04], [e0 + 0.02, doorN0], [e0 - 0.04, doorN0]], foundH, doorTop, 0xb7bcc4);
  planBox([[e0 - 0.04, doorN1], [e0 + 0.02, doorN1], [e0 + 0.02, doorN1 + 0.04], [e0 - 0.04, doorN1 + 0.04]], foundH, doorTop, 0xb7bcc4);
  planBox([[e0 - 0.04, doorN0], [e0 + 0.02, doorN0], [e0 + 0.02, doorN1], [e0 - 0.04, doorN1]], doorTop, doorTop + 0.05, 0xb7bcc4);
  bucket = savedBucket;
}

addSite();
bucket = sharedGroup;
addGreenhouse();
sharedGroup.add(greenhouseGroup);
greenhouseGroup.visible = false;

// Вариант А: дом. u — от оси А на восток к оси Г на запад, v — от оси 6 (юг) к оси 1 (север).
const V2_XE = 20.16;
const V2_YS = 2.66;
// Северный край крыши крыльца (свес и лобовая доска) — не ближе 4 м к забору.
const V2_HOUSE_SHIFT = (V2_YS + 16.22 + 0.3 + 0.12) - (22.877 - 4);
let v2Ys = V2_YS;
const V2_PLINTH = 0.3;
const V2_BRICK = 0xc4a484;
const V2_PART = 0xd9d3c8;
const V2_ROOF = 0x3a332c;

function v2p(u, v) {
  return [V2_XE - u, v2Ys + v];
}

function v2box(u0, v0, u1, v1, z0, z1, color) {
  return planBox([v2p(u0, v0), v2p(u1, v0), v2p(u1, v1), v2p(u0, v1)], z0 + V2_PLINTH, z1 + V2_PLINTH, color);
}

function mountFacadeOverlays(house) {
  let dest = v2House;
  const prevBucket = bucket;
  const prevFinish = finishRole;
  const at = (u, v, z) => {
    const [e, n] = planToWorld(V2_XE - u, v2Ys + v);
    return [e, z + V2_PLINTH, n];
  };
  const api = {
    begin(group) {
      dest = group;
    },
    rect(u0, v0, u1, v1, z0, z1, color) {
      bucket = dest;
      finishRole = null;
      const mesh = v2box(u0, v0, u1, v1, z0, z1, color);
      stampOverlay(mesh);
    },
    beam(u0, v0, z0, u1, v1, z1, size, color) {
      bucket = dest;
      finishRole = null;
      const mesh = addBeam(at(u0, v0, z0), at(u1, v1, z1), size, color, true);
      stampOverlay(mesh);
    },
    tri(u0, v0, z0, u1, v1, z1, u2, v2, z2, color) {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.Float32BufferAttribute([
        ...at(u0, v0, z0), ...at(u1, v1, z1), ...at(u2, v2, z2),
      ], 3));
      geom.setIndex([0, 1, 2]);
      geom.computeVertexNormals();
      bucket = dest;
      finishRole = null;
      const mesh = addMesh(geom, color, true);
      stampOverlay(mesh);
    },
    tris(list, color) {
      if (!list?.length) return;
      const pos = [];
      const idx = [];
      for (const t of list) {
        const i = pos.length / 3;
        pos.push(...at(t[0], t[1], t[2]), ...at(t[3], t[4], t[5]), ...at(t[6], t[7], t[8]));
        idx.push(i, i + 1, i + 2);
      }
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geom.setIndex(idx);
      geom.computeVertexNormals();
      bucket = dest;
      finishRole = null;
      stampOverlay(addMesh(geom, color, true));
    },
  };
  try {
    // z локальный от пола над цоколем — панели с 0, иначе щель над цоколем.
    v2House.add(buildFacadeOverlays(api, { ...house, plinthZ: 0 }));
  } finally {
    bucket = prevBucket;
    finishRole = prevFinish;
  }
}

function mountAnyOverlays(parent, at, rect, make) {
  let dest = parent;
  const prevBucket = bucket;
  const prevFinish = finishRole;
  const api = {
    begin(group) {
      dest = group;
    },
    rect(x0, y0, x1, y1, z0, z1, color) {
      bucket = dest;
      finishRole = null;
      const mesh = rect(x0, y0, x1, y1, z0, z1, color);
      stampOverlay(mesh);
    },
    beam(x0, y0, z0, x1, y1, z1, size, color) {
      bucket = dest;
      finishRole = null;
      const mesh = addBeam(at(x0, y0, z0), at(x1, y1, z1), size, color, true);
      stampOverlay(mesh);
    },
    tri(x0, y0, z0, x1, y1, z1, x2, y2, z2, color) {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.Float32BufferAttribute([
        ...at(x0, y0, z0), ...at(x1, y1, z1), ...at(x2, y2, z2),
      ], 3));
      geom.setIndex([0, 1, 2]);
      geom.computeVertexNormals();
      bucket = dest;
      finishRole = null;
      const mesh = addMesh(geom, color, true);
      stampOverlay(mesh);
    },
    tris(list, color) {
      if (!list?.length) return;
      const pos = [];
      const idx = [];
      for (const t of list) {
        const i = pos.length / 3;
        pos.push(...at(t[0], t[1], t[2]), ...at(t[3], t[4], t[5]), ...at(t[6], t[7], t[8]));
        idx.push(i, i + 1, i + 2);
      }
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geom.setIndex(idx);
      geom.computeVertexNormals();
      bucket = dest;
      finishRole = null;
      stampOverlay(addMesh(geom, color, true));
    },
  };
  try {
    parent.add(paintFacadeFaces(api, make(api)));
  } finally {
    bucket = prevBucket;
    finishRole = prevFinish;
  }
}

function v2wallBox(u0, v0, u1, v1, z0, z1, color) {
  if (color === V2_PART) return v2box(u0, v0, u1, v1, z0, z1, color);
  return withFinish("wall", () => v2box(u0, v0, u1, v1, z0, z1, color));
}

function v2wallU(u, v0, v1, thick, holes, zTop, color) {
  const a = u - thick / 2;
  const b = u + thick / 2;
  const list = holes.slice().sort((p, q) => p.v0 - q.v0);
  let v = v0;
  for (const h of list) {
    if (h.v0 > v + 0.02) v2wallBox(a, v, b, h.v0, -0.05, zTop, color);
    if (h.z0 > 0.02) v2wallBox(a, h.v0, b, h.v1, -0.05, h.z0, color);
    if (zTop > h.z1 + 0.02) v2wallBox(a, h.v0, b, h.v1, h.z1, zTop, color);
    if (!h.open) {
      if (h.slide) v2slideX(u, h.v0, h.v1, h.z0, h.z1);
      else v2winX(u, h.v0, h.v1, h.z0, h.z1);
    }
    v = Math.max(v, h.v1);
  }
  if (v1 > v + 0.02) v2wallBox(a, v, b, v1, -0.05, zTop, color);
}

function v2wallV(v, u0, u1, thick, holes, zTop, color, lower) {
  const a = v - thick / 2;
  const b = v + thick / 2;
  const list = holes.slice().sort((p, q) => p.u0 - q.u0);
  const span = (ua, ub, z0, z1) => {
    if (ub <= ua + 0.001 || z1 <= z0 + 0.001) return;
    if (!lower) {
      v2wallBox(ua, a, ub, b, z0, z1, color);
      return;
    }
    const zCut = Number.isFinite(lower.zTop) ? Math.min(z1, Math.max(z0, lower.zTop)) : z1;
    if (zCut > z0 + 0.001) v2wallBox(ua, a, ub, b, z0, zCut, lower.color);
    if (z1 > zCut + 0.001) v2wallBox(ua, a, ub, b, zCut, z1, color);
  };
  let u = u0;
  for (const h of list) {
    span(u, h.u0, -0.05, zTop);
    span(h.u0, h.u1, -0.05, h.z0);
    span(h.u0, h.u1, h.z1, zTop);
    if (!h.open) {
      if (h.slide) v2slideY(v, h.u0, h.u1, h.z0, h.z1);
      else if (h.leaf) v2doorY(v, h.u0, h.u1, h.z0, h.z1, h.leaf);
      else v2winY(v, h.u0, h.u1, h.z0, h.z1, h.noSill ? false : undefined);
    }
    u = Math.max(u, h.u1);
  }
  span(u, u1, -0.05, zTop);
}

function v2slideX(u, v0, v1, z0, z1) {
  const lo = Math.min(v0, v1);
  const hi = Math.max(v0, v1);
  const panel = (hi - lo) * 0.62;
  const jamb = 0.04;
  finishRole = "door";
  v2box(u - 0.1, lo, u + 0.1, lo + jamb, z0, z1, FRAME);
  v2box(u - 0.1, hi - jamb, u + 0.1, hi, z0, z1, FRAME);
  v2box(u - 0.1, lo, u + 0.1, hi, z1 - jamb, z1, FRAME);
  v2box(u - 0.025, hi - panel, u + 0.025, hi - 0.02, z0 + 0.02, z1 - jamb, 0xe8d4b8);
  finishRole = null;
}

function v2slideY(v, u0, u1, z0, z1) {
  const lo = Math.min(u0, u1);
  const hi = Math.max(u0, u1);
  const panel = (hi - lo) * 0.62;
  const jamb = 0.04;
  finishRole = "door";
  v2box(lo, v - 0.1, lo + jamb, v + 0.1, z0, z1, FRAME);
  v2box(hi - jamb, v - 0.1, hi, v + 0.1, z0, z1, FRAME);
  v2box(lo, v - 0.1, hi, v + 0.1, z1 - jamb, z1, FRAME);
  v2box(hi - panel, v - 0.025, hi - 0.02, v + 0.025, z0 + 0.02, z1 - jamb, 0xe8d4b8);
  finishRole = null;
}

function v2winX(u, v0, v1, z0, z1) {
  const x = V2_XE - u;
  const y0 = v2Ys + Math.min(v0, v1);
  const y1 = v2Ys + Math.max(v0, v1);
  addOpeningFrame(x - 0.1, x + 0.1, y0, y1, z0 + V2_PLINTH, z1 + V2_PLINTH, z0 > 0.2);
  const glass = v2box(u - 0.02, v0, u + 0.02, v1, z0, z1, 0xb7d4e4);
  glass.material.transparent = true;
  glass.material.opacity = 0.28;
  glass.material.depthWrite = false;
  glass.castShadow = false;
}

function v2doorY(v, u0, u1, z0, z1, leaf) {
  const jamb = 0.08;
  const half = 0.19;
  const proud = 0.025;
  const outward = leaf === "glass" ? -1 : 1;
  finishRole = "door";
  v2box(u0, v - half, u0 + jamb, v + half, z0, z1, FRAME);
  v2box(u1 - jamb, v - half, u1, v + half, z0, z1, FRAME);
  v2box(u0, v - half, u1, v + half, z1 - jamb, z1, FRAME);
  const face = v + outward * half;
  const vLo = Math.min(face, face + outward * proud);
  const vHi = Math.max(face, face + outward * proud);
  v2box(u0, vLo, u0 + jamb, vHi, z0, z1, FRAME);
  v2box(u1 - jamb, vLo, u1, vHi, z0, z1, FRAME);
  v2box(u0, vLo, u1, vHi, z1 - jamb, z1, FRAME);
  finishRole = null;
  // Полотно прячется вместе с крышей: остаётся коробка и проём, как у внутренних дверей.
  const leafMesh = leaf === "glass"
    ? v2box(u0 + jamb, v - 0.12, u1 - jamb, v + 0.12, z0 + 0.05, z1 - jamb, 0xd7ebf3)
    : v2box(u0 + jamb, v - half + 0.02, u1 - jamb, v + half - 0.01, z0 + 0.02, z1 - jamb, 0xe8d4b8);
  leafMesh.userData.roof = true;
  if (leaf === "glass") {
    leafMesh.material.transparent = true;
    leafMesh.material.opacity = 0.55;
    leafMesh.material.depthWrite = false;
    leafMesh.castShadow = false;
  }
}

function v2winY(v, u0, u1, z0, z1, withSill = z0 > 0.2) {
  const y = v2Ys + v;
  const x0 = V2_XE - Math.max(u0, u1);
  const x1 = V2_XE - Math.min(u0, u1);
  addOpeningFrame(x0, x1, y - 0.1, y + 0.1, z0 + V2_PLINTH, z1 + V2_PLINTH, withSill);
  const glass = v2box(u0, v - 0.02, u1, v + 0.02, z0, z1, 0xb7d4e4);
  glass.material.transparent = true;
  glass.material.opacity = 0.28;
  glass.material.depthWrite = false;
  glass.castShadow = false;
}

let v2RoofBag = null;

function v2roofBegin() {
  v2RoofBag = [];
}

function v2roofFlush() {
  const bag = v2RoofBag;
  v2RoofBag = null;
  if (!bag || !bag.length) return null;
  return withFinish("roof", () => asRoof(addMesh(geometryFromTriangles(bag, true), V2_ROOF)));
}

function v2roof(tris) {
  const lift = ([u, v, z]) => {
    const [e, n] = planToWorld(V2_XE - u, v2Ys + v);
    return [e, z + V2_PLINTH, n];
  };
  const out = tris.map(([a, b, c]) => {
    const A = lift(a);
    const B = lift(b);
    const C = lift(c);
    const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const ac = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    const ny = ab[2] * ac[0] - ab[0] * ac[2];
    return ny > 0 ? [A, C, B] : [A, B, C];
  });
  if (v2RoofBag) {
    for (const t of out) v2RoofBag.push(t);
    return null;
  }
  return withFinish("roof", () => asRoof(addMesh(geometryFromTriangles(out, true), V2_ROOF)));
}

function v2solid(tris, color) {
  const lift = ([u, v, z]) => {
    const [e, n] = planToWorld(V2_XE - u, v2Ys + v);
    return [e, z + V2_PLINTH, n];
  };
  const out = tris.map(([a, b, c]) => {
    const A = lift(a);
    const B = lift(b);
    const C = lift(c);
    const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const ac = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    const ny = ab[2] * ac[0] - ab[0] * ac[2];
    return ny > 0 ? [A, C, B] : [A, B, C];
  });
  const mesh = addMesh(geometryFromTriangles(out), color);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function v2glass(tris) {
  const mesh = v2solid(tris, 0xb7d4e4);
  mesh.material.transparent = true;
  mesh.material.opacity = 0.42;
  mesh.material.depthWrite = false;
  mesh.castShadow = false;
  return mesh;
}

function v2shell(tris, drop) {
  const shell = [];
  for (const [a, b, c] of tris) {
    const ad = [a[0], a[1], a[2] - drop];
    const bd = [b[0], b[1], b[2] - drop];
    const cd = [c[0], c[1], c[2] - drop];
    shell.push([a, b, c], [ad, cd, bd]);
    const edges = [[a, b, bd, ad], [b, c, cd, bd], [c, a, ad, cd]];
    for (const [p, q, r, s] of edges) shell.push([p, q, r], [p, r, s]);
  }
  v2roof(shell);
}


function addBath() {
  // D7227: газобетон, штукатурка, цоколь, вальма из металлочерепицы, конёк 5,19 м.
  // Вход на запад. Водосточный жёлоб и трубы добавлены по периметру карниза.
  const uE = -14.70;
  const uW = -7.70;
  const vS = -9.74;
  const vN = -1.74;
  const t = 0.38;
  const plaster = 0xe4e0da;
  const stone = 0x6a6f68;
  const wood = 0xa56a3a;
  const roofC = V2_ROOF;
  const frameC = 0x2a2a2a;
  const gutterC = 0x3c4046;
  const plinth = 0.45;
  const wallTop = 3.05;
  sectionHeight = wallTop;
  const winHead = 2.90;
  const frontSill = 0.55;
  const sideSill = 1.72;
  const ridge = 5.19;
  const ov = 0.80;
  const box = (ua, va, ub, vb, za, zb, color, cast = true) => {
    let role = null;
    if (color === plaster || (color === wood && zb < wallTop - 0.02)) role = "wall";
    else if (color === frameC) role = "frame";
    else if (color === stone) {
      const full = Math.abs((ub - ua) - (uW - uE)) < 0.05 && Math.abs((vb - va) - (vN - vS)) < 0.05;
      role = full ? "plinth" : "base";
    } else if (color === wood) role = "roof";
    const draw = () => planBox([v2p(ua, va), v2p(ub, va), v2p(ub, vb), v2p(ua, vb)], za, zb, color, cast);
    return role ? withFinish(role, draw) : draw();
  };
  const glass = (ua, va, ub, vb, za, zb) => {
    const m = box(ua, va, ub, vb, za, zb, 0x9bb4c0, false);
    m.material.transparent = true;
    m.material.opacity = 0.34;
    m.material.depthWrite = false;
    m.castShadow = false;
    return m;
  };
  const uvW = (u, v, z) => {
    const [e, n] = planToWorld(V2_XE - u, v2Ys + v);
    return [e, z, n];
  };
  const surf = (tris, color) => {
    const lift = ([u, v, z]) => uvW(u, v, z);
    const out = tris.map(([a, b, c]) => {
      const A = lift(a);
      const B = lift(b);
      const C = lift(c);
      const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
      const ac = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
      const ny = ab[2] * ac[0] - ab[0] * ac[2];
      return ny > 0 ? [A, C, B] : [A, B, C];
    });
    return withFinish("roof", () => asRoof(addMesh(geometryFromTriangles(out, true), color)));
  };

  addSlabHole(
    [v2p(uE - 1, vS - 1), v2p(uW + 1, vS - 1), v2p(uW + 1, vN + 1), v2p(uE - 1, vN + 1)],
    [v2p(uE, vS), v2p(uW, vS), v2p(uW, vN), v2p(uE, vN)],
    0.02, 0.035, 0xd4cfc4
  );
  box(uE, vS, uW, vN, 0.02, plinth, stone);
  // 2 м от стены, 3 м вдоль. Южный край вровень с южной стеной, три ступени по 30 см.
  const tread = 0.3;
  const porchOut = 2;
  const porchAlong = 3;
  const stepTop = plinth;
  const rise = (stepTop - 0.02) / 3;
  for (let i = 0; i < 3; i++) {
    const shrink = i * tread;
    const z0 = 0.02 + i * rise;
    const z1 = i === 2 ? stepTop : z0 + rise;
    box(
      uW, vS + shrink, uW + porchOut - shrink, vS + porchAlong - shrink,
      z0, z1, stone
    );
  }
  box(uE + t, vS + t, uW - t, vN - t, plinth, plinth + 0.04, 0xf3f0ea, false);

  const westU0 = uW - t;
  const door0 = vS + 0.61;
  const door1 = vS + 1.53;
  const g0 = vS + 2.59;
  const g1 = vS + 4.40;
  const h0 = vS + 5.09;
  const h1 = vS + 6.87;
  for (const [a, b] of [[vS, door0], [door1, g0], [g1, h0], [h1, vN]]) {
    box(westU0, a, uW, b, plinth, winHead, plaster);
  }
  box(westU0, g0, uW, g1, plinth, frontSill, plaster);
  box(westU0, h0, uW, h1, plinth, frontSill, plaster);
  box(westU0, vS, uW, vN, winHead, wallTop, plaster);
  const bathDoorHead = 2.50;
  box(westU0, door0, uW, door1, bathDoorHead, winHead, wood);
  for (const [a, b] of [[g0, g1], [h0, h1]]) {
    const mid = (a + b) / 2;
    glass(uW - 0.05, a + 0.04, uW + 0.02, mid - 0.03, frontSill, winHead);
    glass(uW - 0.05, mid + 0.03, uW + 0.02, b - 0.04, frontSill, winHead);
    box(uW - 0.02, mid - 0.03, uW + 0.025, mid + 0.03, frontSill, winHead, frameC);
    box(uW - 0.02, a, uW + 0.025, a + 0.05, frontSill, winHead, frameC);
    box(uW - 0.02, b - 0.05, uW + 0.025, b, frontSill, winHead, frameC);
    box(uW - 0.02, a, uW + 0.025, b, frontSill, frontSill + 0.05, frameC);
    box(uW - 0.02, a, uW + 0.025, b, winHead - 0.05, winHead, frameC);
  }

  const sideGlass = (u0, v0, u1, v1) => {
    glass(u0, v0, u1, v1, sideSill, winHead);
    box(u0, v0, u1, v1, sideSill, sideSill + 0.05, frameC);
    box(u0, v0, u1, v1, winHead - 0.05, winHead, frameC);
    const alongU = Math.abs(u1 - u0) >= Math.abs(v1 - v0);
    if (alongU) {
      box(u0, v0, u0 + 0.05, v1, sideSill, winHead, frameC);
      box(u1 - 0.05, v0, u1, v1, sideSill, winHead, frameC);
    } else {
      box(u0, v0, u1, v0 + 0.05, sideSill, winHead, frameC);
      box(u0, v1 - 0.05, u1, v1, sideSill, winHead, frameC);
    }
  };
  const sideW = 0.87;
  const saunaUc = uE + (t + 3.44) / 2;
  const saunaVc = vS + (t + 2.87) / 2;
  const westUc = uE + (3.56 + (uW - t - uE)) / 2;
  const eWins = [[saunaVc - sideW / 2, saunaVc + sideW / 2], [vS + 5.06, vS + 5.95]];
  let ev = vS;
  for (const [a, b] of eWins) {
    box(uE, ev, uE + t, a, plinth, wallTop, plaster);
    box(uE, a, uE + t, b, plinth, sideSill, wood);
    box(uE, a, uE + t, b, winHead, wallTop, plaster);
    sideGlass(uE - 0.02, a, uE + 0.04, b);
    ev = b;
  }
  box(uE, ev, uE + t, vN, plinth, wallTop, plaster);
  const sWins = [[saunaUc - sideW / 2, saunaUc + sideW / 2], [westUc - sideW / 2, westUc + sideW / 2]];
  let su = uE;
  for (const [a, b] of sWins) {
    box(su, vS, a, vS + t, plinth, wallTop, plaster);
    box(a, vS, b, vS + t, plinth, sideSill, wood);
    box(a, vS, b, vS + t, winHead, wallTop, plaster);
    sideGlass(a, vS - 0.02, b, vS + 0.04);
    su = b;
  }
  box(su, vS, uW, vS + t, plinth, wallTop, plaster);
  const suHalf = 0.395;
  const nWins = [[saunaUc - suHalf, saunaUc + suHalf], [westUc - sideW / 2, westUc + sideW / 2]];
  let nu = uE;
  for (const [a, b] of nWins) {
    box(nu, vN - t, a, vN, plinth, wallTop, plaster);
    box(a, vN - t, b, vN, plinth, sideSill, wood);
    box(a, vN - t, b, vN, winHead, wallTop, plaster);
    glass(a, vN - 0.05, b, vN + 0.02, sideSill, winHead);
    box(a, vN - 0.02, b, vN + 0.03, sideSill, sideSill + 0.05, frameC);
    box(a, vN - 0.02, b, vN + 0.03, winHead - 0.05, winHead, frameC);
    box(a, vN - 0.02, a + 0.05, vN + 0.03, sideSill, winHead, frameC);
    box(b - 0.05, vN - 0.02, b, vN + 0.03, sideSill, winHead, frameC);
    nu = b;
  }
  box(nu, vN - t, uW, vN, plinth, wallTop, plaster);

  const part = 0xe7e2da;
  const head = 2.55;
  const piers = (u0, u1, v0, v1, segments, alongU) => {
    let cursor = alongU ? u0 : v0;
    const limit = alongU ? u1 : v1;
    for (const [a, b] of segments) {
      if (a > cursor + 0.02) {
        if (alongU) box(cursor, v0, a, v1, plinth + 0.04, head, part);
        else box(u0, cursor, u1, a, plinth + 0.04, head, part);
      }
      cursor = Math.max(cursor, b);
    }
    if (limit > cursor + 0.02) {
      if (alongU) box(cursor, v0, limit, v1, plinth + 0.04, head, part);
      else box(u0, cursor, u1, limit, plinth + 0.04, head, part);
    }
  };
  piers(uE + 3.44, uE + 3.56, vS + 0.38, vS + 7.62, [[vS + 5.34, vS + 6.14]], false);
  piers(uE + 0.38, uE + 3.44, vS + 2.87, vS + 2.99, [[uE + 1.78, uE + 2.57]], true);
  piers(uE + 0.38, uE + 3.44, vS + 6.49, vS + 6.61, [[uE + 2.57, uE + 3.26]], true);
  piers(uE + 3.56, uE + 6.62, vS + 1.90, vS + 2.02, [[uE + 3.66, uE + 4.57]], true);

  const frameV = (u, v0, v1, z0, z1, half) => {
    addOpeningFrame(V2_XE - u - half, V2_XE - u + half, V2_YS + v0, V2_YS + v1, z0, z1, false);
  };
  const frameU = (v, u0, u1, z0, z1, half) => {
    addOpeningFrame(V2_XE - u1, V2_XE - u0, V2_YS + v - half, V2_YS + v + half, z0, z1, false);
  };
  frameV(uW - t / 2, door0, door1, plinth, bathDoorHead, t / 2);
  frameU(vS + 1.96, uE + 3.66, uE + 4.57, plinth, head, 0.06);
  frameV(uE + 3.50, vS + 5.34, vS + 6.14, plinth, head, 0.06);
  frameU(vS + 2.93, uE + 1.78, uE + 2.57, plinth, head, 0.06);
  frameU(vS + 6.55, uE + 2.57, uE + 3.26, plinth, head, 0.06);
  addFloorNotes([
    ["Сауна", uE + t, vS + t, uE + 3.44, vS + 2.87, plinth + 0.05],
    ["Помывочная", uE + t, vS + 2.99, uE + 3.44, vS + 6.49, plinth + 0.05],
    ["С/у", uE + t, vS + 6.61, uE + 3.44, vN - t, plinth + 0.05],
    ["Тамбур", uE + 3.56, vS + t, uW - t, vS + 1.90, plinth + 0.05],
    ["Комната отдыха", uE + 3.56, vS + 2.02, uW - t, vN - t, plinth + 0.05],
  ].map(([name, ua, va, ub, vb, floorY]) => [name, V2_XE - ub, V2_YS + va, V2_XE - ua, V2_YS + vb, floorY]));


  const u0 = uE - ov;
  const u1 = uW + ov;
  const v0 = vS - ov;
  const v1 = vN + ov;
  const zE = wallTop;
  // План длиннее с севера на юг, поэтому конёк идёт вдоль v.
  // Отступ конька равен половине короткой стороны — один уклон на всех четырёх скатах.
  const uR = (u0 + u1) / 2;
  const run = (u1 - u0) / 2;
  const vRS = v0 + run;
  const vRN = v1 - run;
  const se = [u0, v0, zE];
  const sw = [u1, v0, zE];
  const ne = [u0, v1, zE];
  const nw = [u1, v1, zE];
  const rs = [uR, vRS, ridge];
  const rn = [uR, vRN, ridge];
  // Печь в сауне у стены с тамбуром, у северного края — ближе к двери в сауну.
  const stoveU1 = uE + 3.44 - 0.02;
  const stoveU0 = stoveU1 - 0.46;
  const stoveV1 = vS + 2.87 - 0.08;
  const stoveV0 = stoveV1 - 0.50;
  const cu = (stoveU0 + stoveU1) / 2;
  const cv = (stoveV0 + stoveV1) / 2;
  const flue = 0.16;
  surf([
    [ne, nw, rn],
    [se, ne, rn], [se, rn, rs],
    [sw, rs, rn], [sw, rn, nw],
  ], roofC);
  const southZ = (v) => zE + (ridge - zE) * ((v - v0) / (vRS - v0));
  const uOn = (ua, va, ub, vb, v) => ua + (ub - ua) * ((v - va) / (vb - va));
  const edgeL = (v) => uOn(se[0], se[1], rs[0], rs[1], v);
  const edgeR = (v) => uOn(sw[0], sw[1], rs[0], rs[1], v);
  const roofPt = (u, v) => [u, v, southZ(v)];
  const southBand = (vA, a0, a1, vB, b0, b1) => [
    [roofPt(a0, vA), roofPt(a1, vA), roofPt(b1, vB)],
    [roofPt(a0, vA), roofPt(b1, vB), roofPt(b0, vB)],
  ];
  const hv0 = cv - flue;
  const hv1 = cv + flue;
  const hu0 = cu - flue;
  const hu1 = cu + flue;
  surf([
    ...southBand(v0, se[0], sw[0], hv0, edgeL(hv0), edgeR(hv0)),
    ...southBand(hv0, edgeL(hv0), hu0, hv1, edgeL(hv1), hu0),
    ...southBand(hv0, hu1, edgeR(hv0), hv1, hu1, edgeR(hv1)),
    [roofPt(edgeL(hv1), hv1), roofPt(edgeR(hv1), hv1), roofPt(rs[0], rs[1])],
  ], roofC);
  const fascia = 0.18;
  const band = 0.10;
  asRoof(box(u0 + band, v0, u1 - band, v0 + band, zE - fascia, zE, wood));
  asRoof(box(u0 + band, v1 - band, u1 - band, v1, zE - fascia, zE, wood));
  asRoof(box(u0, v0 + band, u0 + band, v1 - band, zE - fascia, zE, wood));
  asRoof(box(u1 - band, v0 + band, u1, v1 - band, zE - fascia, zE, wood));
  asRoof(box(uE, v0, u1, vS, zE - fascia, zE - fascia + 0.04, wood));
  asRoof(box(uE, vN, u1, v1, zE - fascia, zE - fascia + 0.04, wood));
  asRoof(box(u0, vS, uE, vN, zE - fascia, zE - fascia + 0.04, wood));
  asRoof(box(uW, vS, u1, vN, zE - fascia, zE - fascia + 0.04, wood));

  const gz = zE - fascia - 0.04;
  const gutterSize = 0.16;
  const pipe = 0.10;
  const gOut = gutterSize / 2;
  const gutter = (a, b, c, d) => withFinish("gutter", () => asRoof(addBeam(uvW(a, b, gz), uvW(c, d, gz), gutterSize, gutterC)));
  gutter(u0 - gOut, v0 - gOut, u1 + gOut, v0 - gOut);
  gutter(u0 - gOut, v1 + gOut, u1 + gOut, v1 + gOut);
  gutter(u0 - gOut, v0 - gOut, u0 - gOut, v1 + gOut);
  gutter(u1 + gOut, v0 - gOut, u1 + gOut, v1 + gOut);
  const wallGap = pipe / 2 + 0.03;
  const spout = (gu, gv, wu, wv) => {
    const zTop = gz;
    const zBend = gz - 0.18;
    const zWall = 0.12;
    const beam = (ua, va, za, ub, vb, zb) => withFinish("gutter", () => asRoof(addBeam(
      uvW(ua, va, za), uvW(ub, vb, zb), pipe, gutterC
    )));
    beam(gu, gv, zBend, gu, gv, zTop);
    beam(gu, gv, zBend, wu, wv, zBend);
    beam(wu, wv, zWall, wu, wv, zBend);
    const ox = gu - wu;
    const oy = gv - wv;
    const len = Math.hypot(ox, oy) || 1;
    const kick = 0.22;
    const ku = wu + (ox / len) * kick;
    const kv = wv + (oy / len) * kick;
    beam(wu, wv, zWall, ku, kv, 0.02);
    beam(ku, kv, -0.1, ku, kv, 0.08);
  };
  spout(u0 - gOut, v0 - gOut, uE - wallGap, vS - wallGap);
  spout(u1 + gOut, v0 - gOut, uW + wallGap, vS - wallGap);
  spout(u0 - gOut, v1 + gOut, uE - wallGap, vN + wallGap);
  spout(u1 + gOut, v1 + gOut, uW + wallGap, vN + wallGap);

  box(stoveU0, stoveV0, stoveU1, stoveV1, plinth, plinth + 0.72, 0x2c2c2c);
  box(stoveU0 + 0.05, stoveV0 + 0.05, stoveU1 - 0.04, stoveV1 - 0.05, plinth + 0.72, plinth + 0.9, 0x6e675e);
  box(cu - flue, cv - flue, cu + flue, cv + flue, plinth + 0.9, 6.35, 0xd8d8d8);
  const cap = 0.05;
  box(cu - flue - cap, cv - flue - cap, cu + flue + cap, cv + flue + cap, 6.35, 6.5, 0xcfcfcf);

  const win = (u0, u1, z0, z1, kind = "win") => ({ u0, u1, z0, z1, kind });
  mountAnyOverlays(
    bucket,
    (u, v, z) => {
      const [e, n] = planToWorld(V2_XE - u, v2Ys + v);
      return [e, z, n];
    },
    (u0, v0, u1, v1, z0, z1, color) => planBox(
      [v2p(u0, v0), v2p(u1, v0), v2p(u1, v1), v2p(u0, v1)], z0, z1, color
    ),
    (api) => [
      wallFace(api, {
        name: "bS", along: "x", outer: vS, sign: -1, span0: uE, span1: uW, eave: wallTop,
        openings: sWins.map(([a, b]) => win(a, b, sideSill, winHead)),
      }),
      wallFace(api, {
        name: "bN", along: "x", outer: vN, sign: 1, span0: uE, span1: uW, eave: wallTop,
        openings: nWins.map(([a, b]) => win(a, b, sideSill, winHead)),
      }),
      wallFace(api, {
        name: "bE", along: "y", outer: uE, sign: -1, span0: vS, span1: vN, eave: wallTop,
        openings: eWins.map(([a, b]) => win(a, b, sideSill, winHead)),
      }),
      wallFace(api, {
        name: "bW", along: "y", outer: uW, sign: 1, span0: vS, span1: vN, eave: wallTop,
        openings: [
          win(door0, door1, plinth, bathDoorHead, "door"),
          win(g0, g1, frontSill, winHead),
          win(h0, h1, frontSill, winHead),
        ],
      }),
    ]
  );
  sectionHeight = null;
}

function addVariant2() {
  bucket = variant2Group;
  const garageBox = addGarage({
    clearW: 6,
    shopClear: 2,
    garageClear: 6,
    eastFace: V2_XE - 18.22 - 6,
    northFace: 22.877 - 7,
  });
  const plot = [
    [-18.0, 22.877],
    [32.835, 22.877],
    [39.044, -10.647],
    [-12.963, -4.345],
  ];
  const fenceY = 22.877;
  const gateW = 5.98;
  const gateTailLen = 2.4;
  const gateX0 = -18 + 0.08 + 0.5 + gateTailLen + gateW;
  const gateX1 = gateX0 + gateW;
  const kalX0 = gateX1 + 0.45;
  const kalX1 = kalX0 + 1.5;
  const fenceH = 1.5;
  const fenceT = 0.06;
  sectionHeight = fenceH;
  addWallRun(plot[0], [gateX0, fenceY], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun([gateX1, fenceY], [kalX0, fenceY], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun([kalX1, fenceY], plot[1], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun(plot[1], plot[2], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun(plot[2], plot[3], fenceT, 0, fenceH, 0x7d6a52);
  addWallRun(plot[3], plot[0], fenceT, 0, fenceH, 0x7d6a52);
  const gateY = fenceY - 0.35;
  const gateTail = gateX0 - gateTailLen;
  addWallRun([gateTail, gateY], [gateX1, gateY], 0.04, 0.08, 1.46, 0x4e463c);
  addWallRun([gateTail, gateY], [gateX1, gateY], 0.015, 0.02, 0.07, 0x2c2824);
  planBox(
    [[gateX0 - 0.5, fenceY - 0.7], [gateX0 - 0.12, fenceY - 0.7], [gateX0 - 0.12, fenceY - 0.28], [gateX0 - 0.5, fenceY - 0.28]],
    0, 0.38, 0x2a2622
  );
  addWallRun([kalX0 + 0.08, fenceY], [kalX1 - 0.08, fenceY], 0.03, 0.02, 1.48, 0xa68455);
  for (const [px, py] of [
    [gateX0, fenceY], [gateX1, fenceY], [kalX0, fenceY], [kalX1, fenceY],
    plot[0], plot[1], plot[2], plot[3],
  ]) {
    planBox(
      [[px - 0.08, py - 0.08], [px + 0.08, py - 0.08], [px + 0.08, py + 0.08], [px - 0.08, py + 0.08]],
      0, 1.68, 0x4a4036
    );
  }
  sectionHeight = null;
  const gy1 = garageBox.gy1;
  const gateMid = (gateX0 + gateX1) / 2;
  const d1a = gateX0 + 0.51 + (garageBox.gx0 - (gateMid - 3.18));
  const d1b = d1a + 2.4;
  const coolLen = 4.33;
  addParkedModel({
    url: "./models/geely-coolray.glb",
    length: coolLen,
    heading: "north",
    centerE: (d1a + d1b) / 2,
    centerN: gy1 - 1.3 + coolLen / 2,
  });
  const mazdaLen = 4.55;
  addParkedModel({
    url: "./models/mazda-cx5.glb",
    length: mazdaLen,
    heading: "north",
    centerE: (d1a + d1b) / 2 + 1.019 + 0.5 + 1.037,
    centerN: ((fenceY - 0.35 - 0.6) + (gy1 + 0.8)) / 2 - 0.5,
  });

  // Септик сдвинут так, чтобы центр восточного люка был в 4 м от восточного забора.
  const septicShift = [-0.3586313514065793, -0.06642232612109211];
  const septicPt = (x, y) => [x + septicShift[0], y + septicShift[1]];
  addSlab([
    septicPt(27.24, 17.68), septicPt(31.24, 17.68), septicPt(31.24, 20.88), septicPt(27.24, 20.88),
  ], 0.03, 0.035, 0xe6d3b0, false);
  addSlab([
    septicPt(28.139, 18.478), septicPt(30.34, 18.478), septicPt(30.34, 19.877), septicPt(28.139, 19.877),
  ], 0.07, 0.05, 0xefe6d4, false);
  for (const [sx, sy] of [septicPt(28.653, 19.178), septicPt(29.823, 19.178)]) {
    const [e, n] = planToWorld(sx, sy);
    const neck = new THREE.Mesh(
      new THREE.CylinderGeometry(0.34, 0.36, 0.42, 20),
      new THREE.MeshLambertMaterial({ color: 0xd9cfc0 })
    );
    neck.position.set(e, 0.28, n);
    neck.castShadow = true;
    neck.receiveShadow = true;
    bucket.add(neck);
    const lid = new THREE.Mesh(
      new THREE.CylinderGeometry(0.4, 0.4, 0.06, 20),
      new THREE.MeshLambertMaterial({ color: 0x6b4f2a })
    );
    lid.position.set(e, 0.5, n);
    lid.castShadow = true;
    bucket.add(lid);
  }
  // Скважина в северо-западном углу у гаража: дальше 20 м от септика и не под откатом ворот.
  const wellE = -15.8;
  const wellN = fenceY - 3;
  // Газон 1,5 м вдоль забора. Заезд и отмостка скважины в эту полосу не входят.
  const grass = 1.5;
  const driveWest = gateX0 - 1;
  const driveEast = kalX1 + 1;
  const pathW = 1;
  const pathNorth = wellN + pathW / 2;
  const pathSouth = wellN - pathW / 2;
  const pad0 = wellE - 1;
  const pad1 = wellE + 1;
  const padSouth = wellN - 1;
  const padNorth = wellN + 1;
  addSlab([
    [driveWest, pathNorth],
    [pad1, pathNorth],
    [pad1, pathSouth],
    [driveWest, pathSouth],
  ], 0.03, 0.035, 0xe6d3b0, false);
  addSlab([
    [pad0, padSouth], [pad1, padSouth], [pad1, padNorth], [pad0, padNorth],
  ], 0.03, 0.035, 0xe6d3b0, false);
  {
    const [e, n] = planToWorld(wellE, wellN);
    const curb = new THREE.Mesh(
      new THREE.CylinderGeometry(0.52, 0.56, 0.18, 24),
      new THREE.MeshLambertMaterial({ color: 0xd6ebf7 })
    );
    curb.position.set(e, 0.12, n);
    curb.castShadow = true;
    curb.receiveShadow = true;
    bucket.add(curb);
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.32, 0.06, 20),
      new THREE.MeshLambertMaterial({ color: 0x1a6fbf })
    );
    cap.position.set(e, 0.22, n);
    cap.castShadow = true;
    bucket.add(cap);
  }

  // Туи на газоне 1,5 м вдоль северного забора: перед домом и у скважины, шаг 1–2 м.
  {
    const rowY = fenceY - 0.78;
    const addThuja = (x, y, height, radius, kind) => {
      height *= 1.6;
      radius *= 1.12;
      const [e, n] = planToWorld(x, y);
      const trunkH = 0.1;
      const trunk = new THREE.Mesh(
        new THREE.CylinderGeometry(0.04, 0.06, trunkH, 6),
        new THREE.MeshLambertMaterial({ color: 0x6a4a32 })
      );
      trunk.position.set(e, trunkH / 2, n);
      trunk.castShadow = true;
      bucket.add(trunk);
      const fullness = kind === 1 ? 1.18 : kind === 2 ? 0.78 : 1;
      const R = radius * fullness;
      const peak = kind === 1 ? 0.2 : kind === 2 ? 0.34 : 0.26;
      const pts = [];
      const steps = 16;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const rad = t <= peak
          ? R * (0.32 + 0.68 * Math.sin((t / peak) * Math.PI / 2))
          : R * Math.sqrt(Math.max(0, 1 - ((t - peak) / (1 - peak)) ** 2));
        pts.push(new THREE.Vector2(Math.max(rad, 0.004), t * height));
      }
      const mesh = new THREE.Mesh(
        new THREE.LatheGeometry(pts, 12),
        new THREE.MeshLambertMaterial({ color: [0x2f6a38, 0x3c7a44, 0x275c32][kind] })
      );
      mesh.position.set(e, trunkH, n);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      bucket.add(mesh);
    };
    const front = [
      [1.05, 1.7, 0.32, 0], [2.5, 2.15, 0.38, 1], [4.2, 1.55, 0.28, 2], [5.4, 1.95, 0.34, 0],
      [7.0, 2.35, 0.4, 1], [8.3, 1.65, 0.3, 2], [10.1, 2.05, 0.36, 0], [11.4, 1.8, 0.33, 1],
      [13.1, 2.25, 0.39, 2], [14.6, 1.6, 0.29, 0], [15.8, 2.0, 0.35, 1], [17.5, 1.75, 0.31, 2],
      [19.0, 2.2, 0.37, 0], [20.2, 1.5, 0.27, 1],
    ];
    for (const [x, height, radius, kind] of front) addThuja(x, rowY, height, radius, kind);
    // За линией отката ворот, на газоне западнее плитки заезда.
    const behindGate = [
      [-12.55, 22.0, 1.55, 0.28, 2],
      [-13.95, 22.0, 1.9, 0.34, 1],
    ];
    for (const [x, y, height, radius, kind] of behindGate) addThuja(x, y, height, radius, kind);
    // Ряд параллельно дорожке, в метре южнее неё и в метре от площадки скважины.
    const behindWell = [
      [-13.8, 18.38, 2.1, 0.36, 0],
      [-12.25, 18.38, 1.85, 0.33, 1],
      [-10.7, 18.38, 2.2, 0.37, 2],
    ];
    for (const [x, y, height, radius, kind] of behindWell) addThuja(x, y, height, radius, kind);
    // Пара у северного забора за септиком.
    const bySeptic = [
      [27.6, 22.05, 1.7, 0.3, 2],
      [29.9, 22.05, 2.05, 0.35, 0],
    ];
    for (const [x, y, height, radius, kind] of bySeptic) addThuja(x, y, height, radius, kind);
    // За баней, посередине между стеной и забором. Высокая в углу, две ниже вдоль заборов.
    const behindBath = [
      [36.51, -8.3, 3.4, 0.42, 1],
      [36.554, -6.5, 2.05, 0.28, 0],
      [34.74, -8.597, 1.2, 0.2, 2],
    ];
    for (const [x, y, height, radius, kind] of behindBath) addThuja(x, y, height, radius, kind);
  }

  function buildVariantD(trap) {
  const houseGroup = new THREE.Group();
  // A (v2) и A2 (d2) — два оверлея в одном variant2Group; иначе оба получают id=v2.
  houseGroup.userData.variantIdHint = trap ? "d2" : "v2";
  variant2Group.add(houseGroup);
  bucket = houseGroup;
  const overlayHost = v2House;
  v2House = houseGroup;
  if (trap) v2HouseD2 = houseGroup;
  v2Ys = V2_YS - V2_HOUSE_SHIFT;

  const ext = 0.38;
  const partTop = 3.5;
  sectionHeight = partTop;
  const eave = 3.94;
  const doorHead = 2.15;
  const ySill = 0.8;
  const yHead = doorHead;
  const pSill = 0.28;
  const pHead = doorHead;
  const door = (u0, u1, leaf) => ({ u0, u1, z0: 0, z1: doorHead, leaf });
  const doorV = (v0, v1) => ({ v0, v1, z0: 0, z1: doorHead });
  const win = (u0, u1, z0 = ySill, z1 = yHead) => ({ u0, u1, z0, z1 });
  const winV = (v0, v1, z0 = ySill, z1 = yHead) => ({ v0, v1, z0, z1 });
  const yel = (u0, u1) => win(u0, u1);
  const yelV = (v0, v1) => winV(v0, v1);
  const pan = (u0, u1) => ({ u0, u1, z0: pSill, z1: pHead, noSill: true });
  const uE = -1.5;
  const uW = 18.03;
  const vS = 3.59;
  const vN = 13.77;
  const uOutE = -1.69;
  const uOutW = 18.22;
  const vOutS = 3.4;
  const vOutN = 13.96;
  const footUV = [
    [uOutE, vOutS], [uOutE, vOutN], [3.435, vOutN], [3.435, 16.22], [9.685, 16.22], [9.685, vOutN],
    [uOutW, vOutN], [uOutW, vOutS], [13.939, vOutS], [13.939, 0], [6.451, 0], [6.451, vOutS],
  ];
  const foot = footUV.map((p, i) => {
    const prev = footUV[(i + footUV.length - 1) % footUV.length];
    const next = footUV[(i + 1) % footUV.length];
    const outward = (a, b) => {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      return [-dy / len, dx / len];
    };
    const n1 = outward(prev, p);
    const n2 = outward(p, next);
    const ledge = 0.04;
    return v2p(p[0] + (n1[0] + n2[0]) * ledge, p[1] + (n1[1] + n2[1]) * ledge);
  });
  withFinish("plinth", () => addSlab(foot, 0.07, V2_PLINTH - 0.07, plinthColor, true));
  const blind = [
    [-2.69, 2.4], [-2.69, 14.96], [2.435, 14.96], [2.435, 17.22], [10.685, 17.22], [10.685, 14.96],
    [19.22, 14.96], [19.22, 2.4], [14.939, 2.4], [14.939, -1], [5.451, -1], [5.451, 2.4],
  ].map(([u, v]) => v2p(u, v));
  const holeUV = footUV.map((p, i) => {
    const prev = footUV[(i + footUV.length - 1) % footUV.length];
    const next = footUV[(i + 1) % footUV.length];
    const outward = (a, b) => {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      return [-dy / len, dx / len];
    };
    const n1 = outward(prev, p);
    const n2 = outward(p, next);
    const tuck = 0.01;
    return v2p(p[0] + (n1[0] + n2[0]) * tuck, p[1] + (n1[1] + n2[1]) * tuck);
  });
  addSlabHole(blind, holeUV, 0.04, 0.02, 0xd4cfc4);
  const roadNear = fenceY + 13;
  addSlab(
    [[driveWest, fenceY - 0.25], [driveEast, fenceY - 0.25], [driveEast, roadNear + 0.4], [driveWest, roadNear + 0.4]],
    0.03, 0.035, 0xe6d3b0, false
  );
  const { gx0, gx1, gy0 } = garageBox;
  const yard = [
    [22.85, 17.62 - V2_HOUSE_SHIFT], [17.73, 17.62 - V2_HOUSE_SHIFT], [17.73, 19.88 - V2_HOUSE_SHIFT], [9.48, 19.88 - V2_HOUSE_SHIFT], [9.48, 17.62 - V2_HOUSE_SHIFT], [0.92, 17.62 - V2_HOUSE_SHIFT],
    [0.92, gy0 - 1 + 0.02], [gx1 + 1 - 0.02, gy0 - 1 + 0.02], [gx1 + 1 - 0.02, gy1 + 1 - 0.02], [driveWest, gy1 + 1 - 0.02],
    [driveWest, fenceY - 0.25], [driveEast, fenceY - 0.25],
    [driveEast, fenceY - grass], [22.85, fenceY - grass],
  ];
  addSlab(yard, 0.03, 0.035, 0xe6d3b0, false);
  addSlab([
    v2p(uOutE + 0.06, vOutN - 0.06), v2p(uOutW - 0.06, vOutN - 0.06),
    v2p(uOutW - 0.06, vOutS + 0.06), v2p(13.8, vOutS + 0.06),
    v2p(13.8, 2.4), v2p(6.6, 2.4), v2p(6.6, vOutS + 0.06), v2p(uOutE + 0.06, vOutS + 0.06),
  ], V2_PLINTH + 0.02, 0.08, 0xf3efe6, false);
  const markOutdoorDeck = (mesh) => {
    if (!mesh) return mesh;
    mesh.userData.outdoorLit = true;
    mesh.layers.enable(2);
    return mesh;
  };
  withFinish("base", () => markOutdoorDeck(addSlab([v2p(3.435, 16.22), v2p(9.685, 16.22), v2p(9.685, vOutN - 0.06), v2p(3.435, vOutN - 0.06)], V2_PLINTH + 0.02, 0.16, 0xcfc6b8, false)));
  withFinish("base", () => markOutdoorDeck(addSlab([v2p(13.939, vOutS + 0.02), v2p(6.451, vOutS + 0.02), v2p(6.451, 0), v2p(13.939, 0)], V2_PLINTH + 0.08, 0.1, 0xd7c4a3, false)));

  v2wallU(uE, vS, vN, ext, [
    yelV(4.35, 5.33),
    yelV(8.01, 9.0),
    yelV(12.0, 12.98),
  ], eave, V2_BRICK);
  v2wallU(uW, vS, vN, ext, [yelV(10.54, 11.52)], eave, V2_BRICK);
  const bay = 0x8a7360;
  const bayLower = { color: V2_BRICK, zTop: partTop };
  const terraceHoles = [
    pan(7.67, 8.65),
    pan(8.71, 9.69),
    pan(10.84, 11.83),
    door(11.87, 12.85, "glass"),
  ];
  const porchHoles = [
    door(4.64, 5.63, "gray"),
    door(6.84, 7.82, "gray"),
    yel(8.2, 9.18),
  ];
  v2wallV(vS, uOutE, 6.451, ext, [
    yel(-0.43, 1.54),
    yel(3.45, 5.43),
  ], eave, V2_BRICK);
  v2wallV(vS, 6.451, 13.939, ext, terraceHoles, partTop, bay, bayLower);
  v2wallV(vS, 13.939, uOutW, ext, [
    yel(15.08, 17.05),
  ], eave, V2_BRICK);
  v2wallV(vN, uOutE, 3.435, ext, [
    yel(-0.27, 0.71),
  ], eave, V2_BRICK);
  v2wallV(vN, 3.435, 9.685, ext, porchHoles, partTop, bay, bayLower);
  v2wallV(vN, 9.685, uOutW, ext, [
    yel(10.82, 12.79),
    yel(15.97, 16.95),
  ], eave, V2_BRICK);

  v2wallU(13.94, 3.78, 13.58, 0.28, [doorV(12.16, 12.94), { ...doorV(8.4, 9.17), slide: true }], partTop, V2_PART);
  v2wallU(6.45, 3.78, 8.18, 0.28, [], partTop, V2_PART);
  v2wallU(2.5, 3.78, 8.19, 0.18, [], partTop, V2_PART);
  v2wallU(0.8, 7.41, 10.45, 0.18, [doorV(8.29, 9.07)], partTop, V2_PART);
  v2wallU(1.85, 9.78, 13.58, 0.18, [], partTop, V2_PART);
  v2wallU(3.82, 9.74, 13.58, 0.18, [doorV(12.67, 13.45)], partTop, V2_PART);
  v2wallU(9.6, 9.69, 13.58, 0.18, [], partTop, V2_PART);
  v2wallU(6.39, 9.74, 13.58, 0.18, [doorV(10.4, 11.17), doorV(12.72, 13.49)], partTop, V2_PART);
  v2wallV(11.73, 1.82, 3.85, 0.18, [], partTop, V2_PART);
  v2wallV(10.36, -1.31, 0.89, 0.18, [], partTop, V2_PART);
  v2wallV(9.77, 0.8, 3.88, 0.22, [door(0.93, 1.71), door(2.87, 3.64)], partTop, V2_PART);
  v2wallV(8.1, 0.84, 6.45, 0.18, [door(1.55, 2.33), door(2.68, 3.45)], partTop, V2_PART);
  v2wallV(9.78, 6.3, 10.28, 0.24, [], partTop, V2_PART);
  v2wallV(10.01, 13.94, 17.84, 0.22, [door(14.22, 14.99)], partTop, V2_PART);
  v2wallV(7.75, 13.94, 17.84, 0.18, [door(14.19, 14.96), { ...door(16.11, 17.1), slide: true }], partTop, V2_PART);
  v2wallV(12.03, 13.94, 17.84, 0.18, [], partTop, V2_PART);
  v2wallV(11.7, 6.39, 9.65, 0.22, [], partTop, V2_PART);
  v2wallV(11.34, 3.76, 6.4, 0.22, [door(4.72, 5.5)], partTop, V2_PART);
  v2wallV(7.5, -1.31, 0.89, 0.18, [], partTop, V2_PART);
  v2wallU(15.31, 7.79, 9.97, 0.18, [], partTop, V2_PART);

  const terraceCols = [[6.46, 6.76], [13.64, 13.94]];
  const porchCols = [[3.44, 3.74], [9.39, 9.69]];
  const stepN = 3;
  const stepGround = 0.05;
  const stepTop = V2_PLINTH + 0.18;
  const stepRise = (stepTop - stepGround) / stepN;
  const tread = 0.3;
  for (let i = 0; i < stepN; i++) {
    const top = stepGround + (i + 1) * stepRise;
    const vNear = 16.22 + (stepN - 1 - i) * tread;
    const vFar = vNear + tread;
    withFinish("base", () => v2box(5.76, vNear, 7.36, vFar, stepGround - V2_PLINTH, top - V2_PLINTH, 0xcfc6b8));
  }

  const slabTuck = 0.03;
  asRoof(v2box(uOutE + ext - slabTuck, vOutS + ext - slabTuck, uOutW - ext + slabTuck, vOutN - ext + slabTuck, partTop, partTop + 0.18, 0xe4ddd0));
  const u0 = -2.09;
  const u1 = 18.67;
  const v0 = 3.0;
  const v1 = 14.41;
  const half = (v1 - v0) / 2;
  const ru0 = u0 + half;
  const ru1 = u1 - half;
  const rv = (v0 + v1) / 2;
  const pitch = 2.563 / 5.615;
  const ridge = eave + half * pitch;
  const roofDrop = 0.45;
  const gablePitch = 2.359 / 3.55;
  const over = 0.3;
  const tEast = 6.451;
  const tWest = 13.939;
  const tFront = 0;
  const pEast = 3.435;
  const pWest = 9.685;
  const pTip = 16.22;
  const gL = tEast - over;
  const gR = tWest + over;
  const gu = (tEast + tWest) / 2;
  const gf = tFront - over;
  const gp = eave + ((tWest - tEast) / 2) * gablePitch;
  const vMeet = v0 + ((gp - eave) / (ridge - eave)) * (rv - v0);
  const hipT = 1.7;
  const hiE = gL + hipT;
  const hiW = gR - hipT;
  const gableTris = trap ? [
    [[gL, gf, eave], [gR, gf, eave], [hiW, vMeet, gp]],
    [[gL, gf, eave], [hiW, vMeet, gp], [hiE, vMeet, gp]],
    [[gL, gf, eave], [hiE, vMeet, gp], [gL, v0, eave]],
    [[gR, gf, eave], [gR, v0, eave], [hiW, vMeet, gp]],
  ] : [
    [[gL, gf, eave], [gu, gf, gp], [gu, vMeet, gp]],
    [[gL, gf, eave], [gu, vMeet, gp], [gL, v0, eave]],
    [[gR, gf, eave], [gu, vMeet, gp], [gu, gf, gp]],
    [[gR, gf, eave], [gR, v0, eave], [gu, vMeet, gp]],
  ];
  v2roofBegin();
  v2shell(gableTris, roofDrop);
  const pL = pEast - over;
  const pR = pWest + over;
  const pu = (pEast + pWest) / 2;
  const pFront = pTip + over;
  const pp = eave + ((pWest - pEast) / 2) * gablePitch;
  const zMainN = (v) => eave + (ridge - eave) * ((v1 - v) / (v1 - rv));
  const vMeetN = v1 - ((pp - eave) / (ridge - eave)) * (v1 - rv);
  const vJoin = vMeetN + 0.08;
  const zJoin = zMainN(vJoin);
  const eavePt = (u, v) => [u, v, eave];
  const ridgeE = [ru0, rv, ridge];
  const ridgeW = [ru1, rv, ridge];
  const hipP = 1.35;
  const phE = pL + hipP;
  const phW = pR - hipP;
  const southJoin = trap
    ? [
      [eavePt(gL, v0), [hiE, vMeet, gp], ridgeE],
      [[hiE, vMeet, gp], [hiW, vMeet, gp], ridgeW],
      [[hiE, vMeet, gp], ridgeW, ridgeE],
      [[hiW, vMeet, gp], eavePt(gR, v0), ridgeW],
    ]
    : [
      [eavePt(gL, v0), [gu, vMeet, gp], ridgeE],
      [[gu, vMeet, gp], eavePt(gR, v0), ridgeW],
      [[gu, vMeet, gp], ridgeW, ridgeE],
    ];
  const northJoin = trap
    ? [
      [eavePt(pL, v1), [phE, vJoin, zJoin], ridgeE],
      [[phE, vJoin, zJoin], [phW, vJoin, zJoin], ridgeW],
      [[phE, vJoin, zJoin], ridgeW, ridgeE],
      [[phW, vJoin, zJoin], eavePt(pR, v1), ridgeW],
    ]
    : [
      [eavePt(pL, v1), [pu, vJoin, zJoin], ridgeE],
      [[pu, vJoin, zJoin], eavePt(pR, v1), ridgeW],
      [[pu, vJoin, zJoin], ridgeW, ridgeE],
    ];
  v2roof([
    [eavePt(u0, v0), eavePt(gL, v0), ridgeE],
    ...southJoin,
    [eavePt(gR, v0), eavePt(u1, v0), ridgeW],
    [eavePt(u0, v1), eavePt(pL, v1), ridgeE],
    ...northJoin,
    [eavePt(pR, v1), eavePt(u1, v1), ridgeW],
    [eavePt(u0, v0), ridgeE, eavePt(u0, v1)],
    [eavePt(u1, v1), ridgeW, eavePt(u1, v0)],
  ]);
  v2shell(trap ? [
    [[pL, pFront, eave], [pR, pFront, eave], [phW, vJoin, zJoin]],
    [[pL, pFront, eave], [phW, vJoin, zJoin], [phE, vJoin, zJoin]],
    [[pL, pFront, eave], [phE, vJoin, zJoin], [pL, v1, eave]],
    [[pR, pFront, eave], [pR, v1, eave], [phW, vJoin, zJoin]],
  ] : [
    [[pL, pFront, eave], [pu, pFront, pp], [pu, vJoin, zJoin]],
    [[pL, pFront, eave], [pu, vJoin, zJoin], [pL, v1, eave]],
    [[pR, pFront, eave], [pu, vJoin, zJoin], [pu, pFront, pp]],
    [[pR, pFront, eave], [pR, v1, eave], [pu, vJoin, zJoin]],
  ], roofDrop);
  v2roofFlush();
  const terraceTop = (u, v) => {
    if (!trap) {
      const rise = gp - eave;
      return u <= gu
        ? eave + rise * ((u - gL) / (gu - gL))
        : eave + rise * ((gR - u) / (gR - gu));
    }
    const t = Math.min(1, Math.max(0, (v - gf) / (vMeet - gf)));
    const z = eave + (gp - eave) * t;
    const uE = gL + (hiE - gL) * t;
    const uW = gR + (hiW - gR) * t;
    if (u <= gL || u >= gR) return eave;
    if (u < uE) return eave + (z - eave) * ((u - gL) / Math.max(uE - gL, 0.001));
    if (u > uW) return eave + (z - eave) * ((gR - u) / Math.max(gR - uW, 0.001));
    return z;
  };
  const porchTop = (u, v) => {
    if (!trap) {
      const rise = pp - eave;
      return u <= pu
        ? eave + rise * ((u - pL) / (pu - pL))
        : eave + rise * ((pR - u) / (pR - pu));
    }
    const t = Math.min(1, Math.max(0, (pFront - v) / (pFront - vJoin)));
    const z = eave + (zJoin - eave) * t;
    const uE = pL + (phE - pL) * t;
    const uW = pR + (phW - pR) * t;
    if (u <= pL || u >= pR) return eave;
    if (u < uE) return eave + (z - eave) * ((u - pL) / Math.max(uE - pL, 0.001));
    if (u > uW) return eave + (z - eave) * ((pR - u) / Math.max(pR - uW, 0.001));
    return z;
  };
  const terraceSoffit = (u) => terraceTop(u, vS - ext / 2) - roofDrop;
  const porchSoffit = (u) => porchTop(u, vN + ext / 2) - roofDrop;
  const terraceFrontSoffit = (u) => terraceTop(u, 0.16) - roofDrop;
  const porchFrontSoffit = (u) => porchTop(u, pFront - 0.2) - roofDrop;
  const insetPoly = (pts, d) => {
    const n = pts.length;
    let area = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      area += a[0] * b[1] - b[0] * a[1];
    }
    const sign = area >= 0 ? 1 : -1;
    const edges = [];
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const du = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(du, dz) || 1;
      edges.push({
        p: [a[0] + sign * (-dz / len) * d, a[1] + sign * (du / len) * d],
        dir: [du / len, dz / len],
      });
    }
    const out = [];
    for (let i = 0; i < n; i++) {
      const e0 = edges[(i + n - 1) % n];
      const e1 = edges[i];
      const det = e0.dir[0] * e1.dir[1] - e0.dir[1] * e1.dir[0];
      if (Math.abs(det) < 1e-8) {
        out.push(e1.p);
        continue;
      }
      const t = ((e1.p[0] - e0.p[0]) * e1.dir[1] - (e1.p[1] - e0.p[1]) * e1.dir[0]) / det;
      out.push([e0.p[0] + e0.dir[0] * t, e0.p[1] + e0.dir[1] * t]);
    }
    return out;
  };
  const windowFromPoly = (pts) => {
    const n = pts.length;
    if (n < 3) return null;
    let turn = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const c = pts[(i + 2) % n];
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (Math.abs(cross) < 1e-5) continue;
      const s = Math.sign(cross);
      if (turn && s !== turn) return null;
      turn = s;
    }
    if (!turn) return null;
    const zBase = Math.min(...pts.map((p) => p[1]));
    const zHi = Math.max(...pts.map((p) => p[1]));
    if (zHi - zBase < 0.16) return null;
    const basePts = pts.filter((p) => p[1] <= zBase + 0.035);
    if (basePts.length < 2) return null;
    const u0 = Math.min(...basePts.map((p) => p[0]));
    const u1 = Math.max(...basePts.map((p) => p[0]));
    if (u1 - u0 < 0.4) return null;
    const zTop = (u) => {
      let best = zBase;
      for (let i = 0; i < n; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % n];
        const du = b[0] - a[0];
        if (Math.abs(du) < 1e-8) continue;
        const t = (u - a[0]) / du;
        if (t < -0.002 || t > 1.002) continue;
        best = Math.max(best, a[1] + t * (b[1] - a[1]));
      }
      return best;
    };
    if (zTop((u0 + u1) / 2) < zBase + 0.12) return null;
    return { poly: pts, u0, u1, zBase, zTop };
  };
  const atticFloor = partTop + 0.18;
  const sill = atticFloor + 0.2;
  const windowUnderRoof = (outline, zFloor, gap, limit) => {
    const n = outline.length;
    let area = 0;
    for (let i = 0; i < n; i++) {
      const a = outline[i];
      const b = outline[(i + 1) % n];
      area += a[0] * b[1] - b[0] * a[1];
    }
    const sign = area >= 0 ? 1 : -1;
    const roof = [];
    for (let i = 0; i < n; i++) {
      const a = outline[i];
      const b = outline[(i + 1) % n];
      if (Math.abs(a[1] - b[1]) < 0.03 && Math.max(a[1], b[1]) <= eave + 0.02) continue;
      const du = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(du, dz) || 1;
      roof.push({
        p: [a[0] + sign * (-dz / len) * gap, a[1] + sign * (du / len) * gap],
        dir: [du / len, dz / len],
      });
    }
    if (roof.length < 2) return null;
    const hitZ = (line, z) => {
      if (Math.abs(line.dir[1]) < 1e-5) return null;
      const t = (z - line.p[1]) / line.dir[1];
      return [line.p[0] + line.dir[0] * t, z];
    };
    const meet = (l1, l2) => {
      const det = l1.dir[0] * l2.dir[1] - l1.dir[1] * l2.dir[0];
      if (Math.abs(det) < 1e-8) return [l2.p[0], l2.p[1]];
      const t = ((l2.p[0] - l1.p[0]) * l2.dir[1] - (l2.p[1] - l1.p[1]) * l2.dir[0]) / det;
      return [l1.p[0] + l1.dir[0] * t, l1.p[1] + l1.dir[1] * t];
    };
    const left = hitZ(roof[0], zFloor);
    const right = hitZ(roof[roof.length - 1], zFloor);
    if (!left || !right || right[0] - left[0] < 0.4) return null;
    const pts = [left];
    for (let i = 0; i < roof.length - 1; i++) pts.push(meet(roof[i], roof[i + 1]));
    pts.push(right);
    for (const p of pts) {
      const cap = limit(p[0]) - 0.04;
      if (p[1] > cap) p[1] = cap;
    }
    const win = windowFromPoly(pts);
    if (!win || win.zTop((win.u0 + win.u1) / 2) < zFloor + 0.22) return null;
    return win;
  };
  const fitUnderRoof = (outline, limit) => {
    for (let gap = 1; gap >= 0.12; gap -= 0.02) {
      const win = windowUnderRoof(outline, sill, gap, limit);
      if (win) return win;
    }
    return null;
  };
  const vFaceS = vS - ext / 2;
  const vFaceN = vN + ext / 2;
  const tS = Math.min(1, Math.max(0, (vFaceS - gf) / (vMeet - gf)));
  const sE = gL + (hiE - gL) * tS;
  const sW = gR + (hiW - gR) * tS;
  const tN = Math.min(1, Math.max(0, (pFront - vFaceN) / (pFront - vJoin)));
  const nE = pL + (phE - pL) * tN;
  const nW = pR + (phW - pR) * tN;
  const aboveEave = (zAt, uMin, uMax, uMid) => {
    const search = (a, b, aboveMovesLo) => {
      let lo = a;
      let hi = b;
      for (let i = 0; i < 28; i++) {
        const m = (lo + hi) / 2;
        if ((zAt(m) > eave) === aboveMovesLo) lo = m;
        else hi = m;
      }
      return (lo + hi) / 2;
    };
    return [search(uMin, uMid, false), search(uMid, uMax, true)];
  };
  const southOutline = trap
    ? [[aboveEave(terraceSoffit, gL, gR, gu)[0], eave], [sE, terraceSoffit(sE)], [sW, terraceSoffit(sW)], [aboveEave(terraceSoffit, gL, gR, gu)[1], eave]]
    : [[gL, eave], [gu, gp], [gR, eave]];
  const northOutline = trap
    ? [[aboveEave(porchSoffit, pL, pR, pu)[0], eave], [nE, porchSoffit(nE)], [nW, porchSoffit(nW)], [aboveEave(porchSoffit, pL, pR, pu)[1], eave]]
    : [[pL, eave], [pu, pp], [pR, eave]];
  const southWin = fitUnderRoof(southOutline, terraceSoffit);
  const northWin = fitUnderRoof(northOutline, porchSoffit);
  const gableWall = (v, u0, u1, zAt, hole, extraU = []) => {
    const va = v - ext / 2;
    const vb = v + ext / 2;
    const zHi = (u) => Math.max(zAt(u), eave);
    const knots = [u0, u1];
    const pushU = (u) => {
      if (u > u0 + 1e-4 && u < u1 - 1e-4) knots.push(u);
    };
    const mid = (u0 + u1) / 2;
    const crossing = (a, b) => {
      let lo = a;
      let hi = b;
      const up = zAt(b) > zAt(a);
      for (let i = 0; i < 24; i++) {
        const m = (lo + hi) / 2;
        if ((zAt(m) > eave) === up) hi = m;
        else lo = m;
      }
      return (lo + hi) / 2;
    };
    if (zAt(u0) < eave - 0.01 && zAt(mid) > eave) pushU(crossing(u0, mid));
    if (zAt(u1) < eave - 0.01 && zAt(mid) > eave) pushU(crossing(mid, u1));
    for (const u of extraU) pushU(u);
    if (hole) {
      pushU(hole.u0);
      pushU(hole.u1);
      for (const p of hole.poly) pushU(p[0]);
    }
    knots.sort((a, b) => a - b);
    const us = [];
    for (const u of knots) {
      if (!us.length || u - us[us.length - 1] > 1e-4) us.push(u);
    }
    const tris = [];
    const quad = (p, q, r, s) => {
      tris.push([p, q, r], [p, r, s]);
    };
    const prism = (a, b, za0, za1, zb0, zb1, capLo, capHi) => {
      quad([a, va, za0], [b, va, zb0], [b, va, zb1], [a, va, za1]);
      quad([a, vb, za0], [a, vb, za1], [b, vb, zb1], [b, vb, zb0]);
      if (capLo) quad([a, va, za0], [a, vb, za0], [b, vb, zb0], [b, va, zb0]);
      if (capHi) quad([a, va, za1], [b, va, zb1], [b, vb, zb1], [a, vb, za1]);
    };
    for (let i = 0; i < us.length - 1; i++) {
      const a = us[i];
      const b = us[i + 1];
      const inside = hole && (a + b) / 2 > hole.u0 + 1e-4 && (a + b) / 2 < hole.u1 - 1e-4;
      if (!inside) {
        prism(a, b, partTop, zHi(a), partTop, zHi(b), false, true);
        continue;
      }
      const za = Math.min(hole.zTop(a), zHi(a) - 0.02);
      const zb = Math.min(hole.zTop(b), zHi(b) - 0.02);
      prism(a, b, partTop, hole.zBase, partTop, hole.zBase, false, true);
      if (zHi(a) > za + 0.02 || zHi(b) > zb + 0.02) {
        prism(a, b, za, zHi(a), zb, zHi(b), true, true);
      }
    }
    const zA = zHi(u0);
    const zB = zHi(u1);
    quad([u0, va, partTop], [u0, vb, partTop], [u0, vb, zA], [u0, va, zA]);
    quad([u1, va, partTop], [u1, va, zB], [u1, vb, zB], [u1, vb, partTop]);
    withFinish("wall", () => v2solid(tris, bay));
  };
  const gableWindow = (v, outerSign, hole) => {
    const va = v + outerSign * (ext / 2 + 0.012);
    const vb = v - outerSign * (ext / 2);
    const glassV = (va + vb) / 2;
    const inner = windowFromPoly(insetPoly(hole.poly, 0.062)) || windowFromPoly(insetPoly(hole.poly, 0.04));
    if (inner) {
      const tris = [];
      for (let i = 1; i < inner.poly.length - 1; i++) {
        tris.push([
          [inner.poly[0][0], glassV, inner.poly[0][1]],
          [inner.poly[i][0], glassV, inner.poly[i][1]],
          [inner.poly[i + 1][0], glassV, inner.poly[i + 1][1]],
        ]);
      }
      const pane = v2glass(tris);
      pane.material.opacity = 0.28;
      const frame = [];
      const quad = (p, q, r, s) => {
        frame.push([p, q, r], [p, r, s]);
      };
      const outer = hole.poly;
      const inn = inner.poly;
      for (let i = 0; i < outer.length; i++) {
        const o0 = outer[i];
        const o1 = outer[(i + 1) % outer.length];
        const i0 = inn[i];
        const i1 = inn[(i + 1) % inn.length];
        quad([o0[0], va, o0[1]], [o1[0], va, o1[1]], [i1[0], va, i1[1]], [i0[0], va, i0[1]]);
        quad([o0[0], vb, o0[1]], [i0[0], vb, i0[1]], [i1[0], vb, i1[1]], [o1[0], vb, o1[1]]);
        quad([i0[0], va, i0[1]], [i1[0], va, i1[1]], [i1[0], vb, i1[1]], [i0[0], vb, i0[1]]);
        quad([o0[0], va, o0[1]], [o0[0], vb, o0[1]], [o1[0], vb, o1[1]], [o1[0], va, o1[1]]);
      }
      withFinish("frame", () => v2solid(frame, FRAME));
    }
    const bar = 0.017;
    const vLo = Math.min(va, vb);
    const vHi = Math.max(va, vb);
    for (const k of [1 / 3, 2 / 3]) {
      const u = hole.u0 + (hole.u1 - hole.u0) * k;
      const z1 = hole.zTop(u);
      withFinish("frame", () => v2box(u - bar, vLo, u + bar, vHi, hole.zBase, z1, FRAME));
    }
  };
  gableWall(vS, tEast, tWest, terraceSoffit, southWin, southOutline.map((p) => p[0]));
  gableWall(vN, pEast, pWest, porchSoffit, northWin, northOutline.map((p) => p[0]));
  if (southWin) gableWindow(vS, -1, southWin);
  if (northWin) gableWindow(vN, 1, northWin);
  const underSoffit = (u0, u1, zAt) => {
    let z = Infinity;
    for (let i = 0; i <= 8; i++) z = Math.min(z, zAt(u0 + (u1 - u0) * (i / 8)));
    return z - 0.12;
  };
  const wood = 0x6b5344;
  const column = (u0, v0, u1, v1, z0, z1) => withFinish("column", () => v2box(u0, v0, u1, v1, z0, z1, wood));
  const neighborTop = (cols, soffit) => Math.min(...cols.map(([c0, c1]) => underSoffit(c0, c1, soffit)));
  const terraceSide = neighborTop(terraceCols, terraceFrontSoffit);
  const porchSide = neighborTop(porchCols, porchFrontSoffit);
  for (const [c0, c1] of terraceCols) {
    column(c0, 0.02, c1, 0.32, 0.18, underSoffit(c0, c1, terraceFrontSoffit));
  }
  column(10.05, 0.02, 10.35, 0.32, 0.18, trap ? terraceSide : underSoffit(10.05, 10.35, terraceFrontSoffit));
  for (const [c0, c1] of porchCols) {
    column(c0, 15.92, c1, 16.22, 0.16, underSoffit(c0, c1, porchFrontSoffit));
  }
  column(6.41, 15.92, 6.71, 16.22, 0.16, trap ? porchSide : underSoffit(6.41, 6.71, porchFrontSoffit));

  const fasciaLo = eave - roofDrop;
  const board = 0.12;
  const gutterW = 0.14;
  const gutterC = 0x2a2826;
  const eaveBand = (ua, va, ub, vb, z0, z1, color) => withFinish(color === gutterC ? "gutter" : "roof", () => asRoof(v2box(ua, va, ub, vb, z0, z1, color)));
  const soffitHi = fasciaLo + 0.05;
  const gutterLo = fasciaLo - 0.1;
  const gutterHi = fasciaLo + 0.04;
  eaveBand(u0, v0 - board, gL, v0, fasciaLo, eave, V2_ROOF);
  eaveBand(gR, v0 - board, u1, v0, fasciaLo, eave, V2_ROOF);
  eaveBand(u0 - board, v0, u0, v1, fasciaLo, eave, V2_ROOF);
  eaveBand(u1, v0, u1 + board, v1, fasciaLo, eave, V2_ROOF);
  eaveBand(u0, v1, pL, v1 + board, fasciaLo, eave, V2_ROOF);
  eaveBand(pR, v1, u1, v1 + board, fasciaLo, eave, V2_ROOF);
  eaveBand(u0, v0, tEast, vOutS, fasciaLo, soffitHi, V2_ROOF);
  eaveBand(tWest, v0, u1, vOutS, fasciaLo, soffitHi, V2_ROOF);
  eaveBand(u0, v0, uOutE, v1, fasciaLo, soffitHi, V2_ROOF);
  eaveBand(uOutW, v0, u1, v1, fasciaLo, soffitHi, V2_ROOF);
  eaveBand(u0, vOutN, pEast, v1, fasciaLo, soffitHi, V2_ROOF);
  eaveBand(pWest, vOutN, u1, v1, fasciaLo, soffitHi, V2_ROOF);
  eaveBand(gL - board, gf, gL, v0, fasciaLo, eave, V2_ROOF);
  eaveBand(gR, gf, gR + board, v0, fasciaLo, eave, V2_ROOF);
  eaveBand(pL - board, v1, pL, pFront, fasciaLo, eave, V2_ROOF);
  eaveBand(pR, v1, pR + board, pFront, fasciaLo, eave, V2_ROOF);
  if (trap) {
    eaveBand(gL, gf - board, gR, gf, fasciaLo, eave, V2_ROOF);
    eaveBand(pL, pFront, pR, pFront + board, fasciaLo, eave, V2_ROOF);
  }
  // Жёлоб только под свесом (не шире board); на фронтонах террасы/крыльца желоба нет.
  const gW = Math.min(gutterW, board);
  eaveBand(u0, v0 - board, gL, v0 - board + gW, gutterLo, gutterHi, gutterC);
  eaveBand(gR, v0 - board, u1, v0 - board + gW, gutterLo, gutterHi, gutterC);
  eaveBand(u0 - board, v0, u0 - board + gW, v1, gutterLo, gutterHi, gutterC);
  eaveBand(u1 + board - gW, v0, u1 + board, v1, gutterLo, gutterHi, gutterC);
  eaveBand(u0, v1 + board - gW, pL, v1 + board, gutterLo, gutterHi, gutterC);
  eaveBand(pR, v1 + board - gW, u1, v1 + board, gutterLo, gutterHi, gutterC);
  if (trap) {
    // Только горизонтальный карниз трапеции (не по скатам фронтона).
    eaveBand(gL, gf - board, gR, gf - board + gW, gutterLo, gutterHi, gutterC);
    eaveBand(pL, pFront + board - gW, pR, pFront + board, gutterLo, gutterHi, gutterC);
  }
  const pipe = 0.07;
  const uvWorld = (u, v, z) => {
    const [e, n] = planToWorld(V2_XE - u, v2Ys + v);
    return [e, z + V2_PLINTH, n];
  };
  const spout = (gu, gv, wu, wv, zTop = gutterLo + 0.03, zWallBot = 0.12, zEnd = 0.02, zOut = -0.1) => {
    const zBend = fasciaLo - 0.22;
    const beam = (ua, va, za, ub, vb, zb) => withFinish("gutter", () => asRoof(addBeam(
      uvWorld(ua, va, za), uvWorld(ub, vb, zb), pipe, gutterC
    )));
    beam(gu, gv, zBend, gu, gv, zTop);
    beam(gu, gv, zBend, wu, wv, zBend);
    beam(wu, wv, zWallBot, wu, wv, zBend);
    const ox = gu - wu;
    const oy = gv - wv;
    const len = Math.hypot(ox, oy) || 1;
    const kick = 0.2;
    const ku = wu + (ox / len) * kick;
    const kv = wv + (oy / len) * kick;
    beam(wu, wv, zWallBot, ku, kv, zEnd);
    beam(ku, kv, zOut, ku, kv, zEnd + 0.06);
  };
  // Центр желоба под кромкой свеса (не за границей кровли).
  const gCen = board - gW / 2;
  spout(u0 - gCen, v0 - gCen, uOutE - 0.05, vOutS - 0.05);
  spout(u1 + gCen, v0 - gCen, uOutW + 0.05, vOutS - 0.05);
  spout(u0 - gCen, v1 + gCen, uOutE - 0.05, vOutN + 0.05);
  spout(u1 + gCen, v1 + gCen, uOutW + 0.05, vOutN + 0.05);
  if (trap) {
    const out = 0.05 + pipe / 2;
    spout(gL + gW / 2, gf - gCen, 6.46 - out, 0.14);
    spout(gR - gW / 2, gf - gCen, 13.94 + out, 0.14);
    spout(pL + gW / 2, pFront + gCen, 3.44 - out, 16.1);
    spout(pR - gW / 2, pFront + gCen, 9.69 + out, 16.1);
  }

  mountFacadeOverlays({
    uOutE, uOutW, vOutS, vOutN, vS, vN, eave,
    tEast, tWest, pEast, pWest, gablePitch,
    south: [
      { u0: -0.43, u1: 1.54, z0: 0.8, z1: 2.15, kind: "win" },
      { u0: 3.45, u1: 5.43, z0: 0.8, z1: 2.15, kind: "win" },
      { u0: 7.67, u1: 8.65, z0: 0.28, z1: 2.15, kind: "win" },
      { u0: 8.71, u1: 9.69, z0: 0.28, z1: 2.15, kind: "win" },
      { u0: 10.84, u1: 11.83, z0: 0.28, z1: 2.15, kind: "win" },
      { u0: 11.87, u1: 12.85, z0: 0, z1: 2.15, kind: "door" },
      { u0: 15.08, u1: 17.05, z0: 0.8, z1: 2.15, kind: "win" },
    ],
    north: [
      { u0: -0.27, u1: 0.71, z0: 0.8, z1: 2.15, kind: "win" },
      { u0: 4.64, u1: 5.63, z0: 0, z1: 2.15, kind: "door" },
      { u0: 6.84, u1: 7.82, z0: 0, z1: 2.15, kind: "door" },
      { u0: 8.2, u1: 9.18, z0: 0.8, z1: 2.15, kind: "win" },
      { u0: 10.82, u1: 12.79, z0: 0.8, z1: 2.15, kind: "win" },
      { u0: 15.97, u1: 16.95, z0: 0.8, z1: 2.15, kind: "win" },
    ],
    east: [
      { u0: 4.35, u1: 5.33, z0: 0.8, z1: 2.15, kind: "win" },
      { u0: 8.01, u1: 9.0, z0: 0.8, z1: 2.15, kind: "win" },
      { u0: 12.0, u1: 12.98, z0: 0.8, z1: 2.15, kind: "win" },
    ],
    west: [
      { u0: 10.54, u1: 11.52, z0: 0.8, z1: 2.15, kind: "win" },
    ],
    southGable: trap ? {
      peakZ: terraceSoffit(gu),
      over: 0.15,
      drop: 0.05,
      soffit: terraceSoffit,
    } : null,
    northGable: trap ? {
      peakZ: porchSoffit(pu),
      over: 0.15,
      drop: 0.05,
      soffit: porchSoffit,
    } : null,
    southWin,
    northWin,
  });

  addFloorNotes([
    ["Детская-1", -1.31, 3.78, 0.888871, 7.405063, 0.4, 0.62, 5.73, [[0.888871, 3.78, 2.405832, 8.01]]],
    ["Детская-2", 2.58, 3.78, 6.31, 8.02, 0.4],
    ["Ванная", -1.31, 7.585063, 0.708871, 10.272578, 0.4],
    ["Холл", 0.89, 8.22, 6.31, 11.24, 0.4, 5.05, 9.9],
    ["Кабинет", -1.31, 10.452578, 1.755156, 13.58, 0.4, null, null, [[0.888871, 9.883434, 1.755156, 10.452578]]],
    ["Гардероб-1", 1.935156, 11.821717, 3.73, 13.58, 0.4],
    ["Гардероб-2", 1.935156, 9.883434, 3.73, 11.641717, 0.4],
    ["Прихожая", 3.91, 11.43, 6.3, 13.58, 0.4],
    ["Прачечная", 6.48, 9.9, 9.51, 11.57, 0.4],
    ["Котельная", 6.48, 11.8, 9.51, 13.58, 0.4],
    ["Кухня", 9.69, 9.9, 13.8, 13.58, 0.4],
    ["Гостиная", 6.48, 3.78, 13.8, 9.9, 0.4],
    ["Терраса", 6.45, 0, 13.94, 3.4, 0.48],
    ["Мастер-спальня", 14.08, 3.78, 17.84, 7.66, 0.4],
    ["Гардероб", 15.4, 7.84, 17.84, 9.9, 0.4],
    ["Коридор", 14.08, 7.84, 15.22, 9.9, 0.4],
    ["С/у", 14.08, 10.12, 17.84, 12.0, 0.4],
    ["Кладовая", 14.08, 12.12, 17.84, 13.58, 0.4],
    ["Крыльцо", 3.43, 13.96, 9.69, 16.22, 0.48],
  ].map(([name, ua, va, ub, vb, floorY, lu, lv, extra]) => {
    const box = (a, b, c, d) => [V2_XE - c, v2Ys + b, V2_XE - a, v2Ys + d];
    const boxes = [box(ua, va, ub, vb), ...(extra || []).map((p) => box(p[0], p[1], p[2], p[3]))];
    return [
      name, boxes[0][0], boxes[0][1], boxes[0][2], boxes[0][3], floorY,
      lu == null ? null : V2_XE - lu, lv == null ? null : v2Ys + lv,
      boxes,
    ];
  }));
  // Ночь: терраса / крыльцо — outdoor Spot у низа софита (A / A2).
  {
    const deckY = 0.48;
    const hang = (sof) => sof - 0.07;
    const terrV = (0 + 3.4) * 0.5;
    const terrUE = 6.45 + (13.94 - 6.45) * 0.28;
    const terrUW = 6.45 + (13.94 - 6.45) * 0.72;
    const porchV = (13.96 + 16.22) * 0.5;
    const porchUE = 3.43 + (9.69 - 3.43) * 0.28;
    const porchUW = 3.43 + (9.69 - 3.43) * 0.72;
    addRoomCeilingLights([
      {
        name: "Терраса-E",
        x: V2_XE - terrUE, y: v2Ys + terrV,
        outdoor: true, floorY: deckY, lightY: hang(terraceSoffit(terrUE)),
        distance: 4.2, intensity: 14,
      },
      {
        name: "Терраса-W",
        x: V2_XE - terrUW, y: v2Ys + terrV,
        outdoor: true, floorY: deckY, lightY: hang(terraceSoffit(terrUW)),
        distance: 4.2, intensity: 14,
      },
      {
        name: "Крыльцо-E",
        x: V2_XE - porchUE, y: v2Ys + porchV,
        outdoor: true, floorY: deckY, lightY: hang(porchSoffit(porchUE)),
        distance: 3.8, intensity: 12,
      },
      {
        name: "Крыльцо-W",
        x: V2_XE - porchUW, y: v2Ys + porchV,
        outdoor: true, floorY: deckY, lightY: hang(porchSoffit(porchUW)),
        distance: 3.8, intensity: 12,
      },
    ]);
  }
  const siteD = (u, v) => [V2_XE - u, v2Ys + v];
  const furnLow = [];
  const furnHigh = [];
  for (let i = 0; i < FURNITURE_D.length; i += 4) {
    const vm = (FURNITURE_D[i + 1] + FURNITURE_D[i + 3]) / 2;
    const dest = vm < vOutS + 0.02 || vm > vOutN - 0.06 ? furnHigh : furnLow;
    dest.push(FURNITURE_D[i], FURNITURE_D[i + 1], FURNITURE_D[i + 2], FURNITURE_D[i + 3]);
  }
  addFloorLines(siteD, furnLow, 0.43, 0x000000, 0.22, 0.02);
  addFloorLines(siteD, furnHigh, 0.51, 0x000000, 0.22, 0.02);
  v2House = trap ? overlayHost : houseGroup;
  if (trap) v2HouseD2.visible = false;
  sectionHeight = null;
  return { u0, u1, v0, v1, board, pFront, pR, gf, gR, vOutN, uOutE, vOutS };
  }
  const footD = buildVariantD(false);
  buildVariantD(true);
  const { u0, u1, v0, v1, board, pFront, pR, gf, gR, vOutN, uOutE, vOutS } = footD;
  bucket = variant2Group;
  const houseWest = V2_XE - 18.22;
  const { gx0: gWest, gx1: gEast, gy0: gSouth, gy1: gNorth } = garageBox;
  const metres = (n) => `${n.toFixed(2).replace(".", ",")} м`;
  const footOn = (px, py, ax, ay, bx, by) => {
    const abx = bx - ax;
    const aby = by - ay;
    const t = ((px - ax) * abx + (py - ay) * aby) / (abx * abx + aby * aby);
    return [ax + t * abx, ay + t * aby];
  };
  const [westX, westY] = footOn(gWest, gSouth, -18, 22.877, -12.963, -4.345);
  const hatch = [29.823 - 0.3586313514065793, 19.178 - 0.06642232612109211];
  const [septicX, septicY] = footOn(hatch[0], hatch[1], 32.835, 22.877, 39.044, -10.647);
  addSiteDim(gWest - 0.35, gNorth, gWest - 0.35, fenceY, "7,00 м", 1);
  addSiteDim(driveWest, 24, driveEast, 24, "9,93 м", 1);
  addSiteDim(wellE, wellN, wellE, fenceY, "3,00 м", -1, 1.05);
  addSiteDim(wellE, wellN, gWest, gNorth, metres(Math.hypot(wellE - gWest, wellN - gNorth)), -1);
  addSiteDim(hatch[0], hatch[1], septicX, septicY, "4,00 м", -1, 0.7);
  addSiteDim(hatch[0], hatch[1], hatch[0], fenceY, metres(fenceY - hatch[1]), 1, 0.7);
  addSiteDim(gWest, gSouth, westX, westY, metres(Math.hypot(gWest - westX, gSouth - westY)), 1, 0.7);
  roofDims = new THREE.Group();
  variant2Group.add(roofDims);
  bucket = roofDims;
  const rx = (u) => V2_XE - u;
  const ry = (v) => v2Ys + v;
  const eastRoof = rx(u0 - board);
  const westRoof = rx(u1 + board);
  const northEave = ry(v1 + board);
  const southEave = ry(v0 - board);
  const porchRoofN = ry(pFront + board);
  const porchRoofW = rx(pR + board);
  const terrRoofS = ry(gf - board);
  const terrRoofW = rx(gR + board);
  const toFence = (x, y, ax, ay, bx, by) => {
    const [fx, fy] = footOn(x, y, ax, ay, bx, by);
    return [fx, fy, Math.hypot(fx - x, fy - y)];
  };
  addSiteDim(porchRoofW, porchRoofN, porchRoofW, fenceY, metres(fenceY - porchRoofN), 1, 0.9);
  const [eastFx, eastFy, eastD] = toFence(eastRoof, northEave, 32.835, fenceY, 39.044, -10.647);
  addSiteDim(eastRoof, northEave, eastFx, eastFy, metres(eastD), -1, 0.9);
  const [southFx, southFy, southD] = toFence(terrRoofW, terrRoofS, 39.044, -10.647, -12.963, -4.345);
  addSiteDim(terrRoofW, terrRoofS, southFx, southFy, metres(southD), -1, 0.9);
  const [westFx, westFy, westD] = toFence(westRoof, southEave, -18, fenceY, -12.963, -4.345);
  addSiteDim(westRoof, southEave, westFx, westFy, metres(westD), 1, 0.9, 4.5);
  const gapY = Math.max(gNorth, ry(vOutN));
  addSiteDim(gEast, gapY, houseWest, gapY, "6,00 м", 1, 0.8, 18.5 - gapY);
  const houseSE = [rx(uOutE), ry(vOutS)];
  const bathNW = [rx(-7.7), ry(-1.74)];
  addSiteDim(
    houseSE[0], houseSE[1], bathNW[0], bathNW[1],
    metres(Math.hypot(bathNW[0] - houseSE[0], bathNW[1] - houseSE[1])),
    1, 0.85, 0.9
  );
  bucket = variant2Group;
  v2Ys = V2_YS;
  addBath();
}

function addDreamHouse(group, site) {
  // Одноэтажный дом 13,37 × 17,15. Терраса на юго-востоке под общей вальмой.
  // Цоколь 0,45 м. Стены 3,00 м от пола.
  // Большие окна и двери: верх 2,20 м от пола, подоконник больших 0,80 м.
  // Маленькие окна: 1,50–2,20 м, тот же верх.
  // Конёк вдоль север–юг, уклон 22°, свес 0,60 м. Крыльцо-веранда 6,7 × 2 м, двускатный козырёк на всю ширину.
  bucket = group;
  const P = 0.45;
  const wallTop = P + 3.0;
  sectionHeight = wallTop;
  const partTop = P + 2.7;
  const sill = P + 0.8;
  const head = P + 2.2;
  const doorTop = head;
  const bathSill = P + 1.5;
  const ext = 0.38;
  const part = 0.16;
  const uE = 5.04;
  const uW = 18.03;
  const vS = -0.74;
  const vN = 16.03;
  const vT = 3.57;
  const uT = 9.53;
  const uWallE = uE - ext / 2;
  const uWallW = uW + ext / 2;
  const vWallS = vS - ext / 2;
  const vWallN = vN + ext / 2;
  const porchOut = 2;
  const doorC = (12.13 + 13.13) / 2;
  // Новое крыльцо: широкая веранда ~6,7 × 2 м от западного угла до прихожей,
  // двускатный козырёк на всю ширину. Плановые x 25,07…91,77 → u 11,31…17,88.
  const stairL = 11.31;
  const stairR = 17.88;
  const porchW = stairR - stairL;
  const vFace = vWallN + porchOut;
  const board = 0.12;
  const gutterW = 0.14;
  const pL = stairL + board;
  const pFront = vFace - board;
  // Площадка по центру козырька и не дальше наружной грани западной стены.
  const uWestEave = 18.82;
  const roofEast = pL - board;
  const roofWest = uWestEave + board;
  const canopyMid = (roofEast + roofWest) / 2;
  const porchR = uWallW;
  const porchL = canopyMid - (porchR - canopyMid);
  const box = (u0, v0, u1, v1, z0, z1, color, cast = true) => {
    let pts = [site(u0, v0), site(u1, v0), site(u1, v1), site(u0, v1)];
    const area = pts[0][0] * (pts[1][1] - pts[3][1])
      + pts[1][0] * (pts[2][1] - pts[0][1])
      + pts[2][0] * (pts[3][1] - pts[1][1])
      + pts[3][0] * (pts[0][1] - pts[2][1]);
    if (area > 0) pts = [pts[0], pts[3], pts[2], pts[1]];
    let role = null;
    if (color === V2_BRICK) role = "wall";
    else if (color === V2_ROOF) role = "roof";
    else if (color === 0x2a2826) role = "gutter";
    else if (color === 0x6b5344) role = "column";
    else if (color === 0xcfc6b8 || color === 0xd7c4a3) role = "base";
    const draw = () => planBox(pts, z0, z1, color, cast);
    return role ? withFinish(role, draw) : draw();
  };
  const glassOf = (mesh) => {
    mesh.material.transparent = true;
    mesh.material.opacity = 0.28;
    mesh.material.depthWrite = false;
    mesh.castShadow = false;
    return mesh;
  };
  const winOn = (u0, v0, u1, v1, z0, z1, withSill) => {
    const a = site(u0, v0);
    const b = site(u1, v1);
    const x0 = Math.min(a[0], b[0]);
    const x1 = Math.max(a[0], b[0]);
    const y0 = Math.min(a[1], b[1]);
    const y1 = Math.max(a[1], b[1]);
    if (y1 - y0 >= x1 - x0) {
      const x = (a[0] + b[0]) / 2;
      addOpeningFrame(x - 0.12, x + 0.12, y0, y1, z0, z1, withSill);
    } else {
      const y = (a[1] + b[1]) / 2;
      addOpeningFrame(x0, x1, y - 0.12, y + 0.12, z0, z1, withSill);
    }
  };
  const winX = (u, v0, v1, z0, z1, withSill) => {
    winOn(u, v0, u, v1, z0, z1, withSill);
    glassOf(box(u - 0.02, Math.min(v0, v1), u + 0.02, Math.max(v0, v1), z0, z1, 0xb7d4e4, false));
  };
  const winY = (v, u0, u1, z0, z1, withSill) => {
    winOn(u0, v, u1, v, z0, z1, withSill);
    glassOf(box(Math.min(u0, u1), v - 0.02, Math.max(u0, u1), v + 0.02, z0, z1, 0xb7d4e4, false));
  };
  const wallU = (u, v0, v1, thick, holes, zTop, color) => {
    const a = u - thick / 2;
    const b = u + thick / 2;
    const list = holes.slice().sort((p, q) => p.v0 - q.v0);
    let v = Math.min(v0, v1);
    const vEnd = Math.max(v0, v1);
    for (const h of list) {
      if (h.v0 > v + 0.02) box(a, v, b, h.v0, P - 0.04, zTop, color);
      if (h.z0 > P + 0.02) box(a, h.v0, b, h.v1, P - 0.04, h.z0, color);
      if (zTop > h.z1 + 0.02) box(a, h.v0, b, h.v1, h.z1, zTop, color);
      if (!h.open) winX(u, h.v0, h.v1, h.z0, h.z1, h.z0 > P + 0.25);
      v = Math.max(v, h.v1);
    }
    if (vEnd > v + 0.02) box(a, v, b, vEnd, P - 0.04, zTop, color);
  };
  const wallV = (v, u0, u1, thick, holes, zTop, color) => {
    const a = v - thick / 2;
    const b = v + thick / 2;
    const list = holes.slice().sort((p, q) => p.u0 - q.u0);
    let u = Math.min(u0, u1);
    const uEnd = Math.max(u0, u1);
    for (const h of list) {
      if (h.u0 > u + 0.02) box(u, a, h.u0, b, P - 0.04, zTop, color);
      if (h.z0 > P + 0.02) box(h.u0, a, h.u1, b, P - 0.04, h.z0, color);
      if (zTop > h.z1 + 0.02) box(h.u0, a, h.u1, b, h.z1, zTop, color);
      if (!h.open) winY(v, h.u0, h.u1, h.z0, h.z1, h.z0 > P + 0.25);
      u = Math.max(u, h.u1);
    }
    if (uEnd > u + 0.02) box(u, a, uEnd, b, P - 0.04, zTop, color);
  };
  const holeV = (v0, v1, z0, z1, open = false) => ({ v0, v1, z0, z1, open });
  const holeU = (u0, u1, z0, z1, open = false) => ({ u0, u1, z0, z1, open });
  const doorV = (v0, v1) => holeV(v0, v1, P, doorTop);
  const doorU = (u0, u1) => holeU(u0, u1, P, doorTop);
  const winLiveV = (v0, v1, z0 = sill) => holeV(v0, v1, z0, head);
  const winLiveU = (u0, u1, z0 = sill) => holeU(u0, u1, z0, head);

  const quad = (u0, v0, u1, v1) => [site(u0, v0), site(u1, v0), site(u1, v1), site(u0, v1)];
  // Отмостка как на схеме: с запада без ступеньки, выступ крыльца до u = stairL − 1 м.
  const vBlindFront = 19.13;
  const blindOuter = [
    site(uWallE - 1, vWallS - 1),
    site(uWallW + 1, vWallS - 1),
    site(uWallW + 1, vBlindFront),
    site(stairL - 1, vBlindFront),
    site(stairL - 1, vWallN + 1),
    site(uWallE - 1, vWallN + 1),
  ];
  const blindHole = [
    site(uWallE, vWallS),
    site(uWallW, vWallS),
    site(uWallW, vWallN),
    site(porchR, vFace),
    site(porchL, vFace),
    site(porchL, vWallN),
    site(uWallE, vWallN),
  ];
  const blindMesh = addSlabHole(blindOuter, blindHole, 0.02, 0.045, 0xd4cfc4);
  blindMesh.material.polygonOffset = true;
  blindMesh.material.polygonOffsetFactor = -2;
  blindMesh.material.polygonOffsetUnits = -2;
  withFinish("plinth", () => addSlab(quad(uWallE, vWallS, uWallW, vWallN), 0.06, 0.39, 0xb7b2a8, true));
  addSlab(quad(uWallE, vWallS, uWallW, vWallN), 0.45, 0.02, 0xf7f4ee, false);
  const markOutdoorDeck = (mesh) => {
    if (!mesh) return mesh;
    mesh.userData.outdoorLit = true;
    mesh.layers.enable(2);
    return mesh;
  };
  withFinish("base", () => markOutdoorDeck(addSlab(quad(uWallE, vWallS, uT, vT), 0.47, 0.035, 0xd7c4a3, false)));

  // Несущие доведены до наружной грани пересекаемой стены: угол получается сплошным.
  const extHalf = ext / 2;
  const uBear = 11.4;
  wallU(uE, vT - extHalf, vN + extHalf, ext, [
    winLiveV(5.06, 6.56),
    winLiveV(8.21, 9.71),
    winLiveV(10.04, 11.54),
    winLiveV(12.94, 14.44),
  ], wallTop, V2_BRICK);
  wallU(uW, vS - extHalf, vN + extHalf, ext, [
    holeV(-0.19, 0.81, bathSill, head),
    winLiveV(4.48, 5.98),
    winLiveV(8.84, 9.84),
    holeV(11.27, 12.27, bathSill, head),
    holeV(13.09, 14.08, bathSill, head),
  ], wallTop, V2_BRICK);
  wallV(vN, uE - extHalf, uW + extHalf, ext, [
    winLiveU(6.38, 7.88),
    holeU(9.89, 10.49, bathSill, head),
    doorU(12.24, 13.24),
    // Маленькое окно постирочной по центру её наружной стены.
    holeU(14.02, 14.82, bathSill, head),
  ], wallTop, V2_BRICK);
  wallV(vS, uT - extHalf, uW + extHalf, ext, [
    winLiveU(10.89, 12.39),
    winLiveU(15.08, 16.58),
  ], wallTop, V2_BRICK);
  wallU(uT, vS - extHalf, vT + extHalf, ext, [], wallTop, V2_BRICK);
  // Поперечная несущая продолжается внутрь дома до продольной стены.
  wallV(vT, uE - extHalf, uBear + extHalf, ext, [
    winLiveU(5.2, 6.7),
    doorU(6.88, 7.87),
    winLiveU(8.05, 8.9),
  ], wallTop, V2_BRICK);
  // Продольная несущая: проход у зала и сдвижная дверь в тамбур — обычная коробка.
  wallU(uBear, vT - extHalf, 9.01, ext, [], wallTop, V2_BRICK);
  wallU(uBear, 10.61, vN + extHalf, ext, [doorV(14.15, 14.95)], wallTop, V2_BRICK);

  wallU(9.16, 10.64, 16.05, part, [doorV(10.79, 11.59)], partTop, V2_PART);
  wallV(10.66, 9.12, 11.52, part, [], partTop, V2_PART);
  wallV(3.45, uBear + extHalf, 13.21, part, [doorU(11.74, 12.54)], partTop, V2_PART);
  wallV(3.45, 13.21, 17.89, part, [], partTop, V2_PART);
  wallU(13.21, 3.48, 8.81, part, [doorV(6.05, 6.85)], partTop, V2_PART);
  wallV(8.865, 13.15, 13.75, part, [], partTop, V2_PART);
  wallV(7.115, 13.21, 17.98, part, [], partTop, V2_PART);
  wallU(13.71, 8.79, 15.96, part, [
    doorV(9.03, 9.83),
    doorV(11.76, 12.56),
    doorV(13.62, 14.42),
  ], partTop, V2_PART);
  wallU(13.75, -0.63, 3.47, part, [doorV(-0.46, 0.34), doorV(2.48, 3.28)], partTop, V2_PART);
  wallV(13.195, 9.14, 11.36, part, [], partTop, V2_PART);
  wallV(12.745, 11.44, 17.92, part, [doorU(12.05, 12.85)], partTop, V2_PART);
  wallU(15.30, 12.74, 15.99, part, [doorV(13.63, 14.43)], partTop, V2_PART);
  wallV(1.19, 13.73, 18.10, part, [], partTop, V2_PART);
  wallV(10.76, 13.76, 17.92, part, [], partTop, V2_PART);

  const ceil = (ua, va, ub, vb) => asRoof(addSlab(quad(ua, va, ub, vb), partTop, 0.1, 0xe4ddd0, false));
  const open0 = 9.01;
  const open1 = 10.61;
  ceil(uT, vWallS, uWallW, vT - extHalf);
  ceil(uWallE, vT + extHalf, uBear - extHalf, open0);
  ceil(uBear + extHalf, vT + extHalf, uWallW, open0);
  ceil(uWallE, open0, uWallW, open1);
  ceil(uWallE, open1, uBear - extHalf, vWallN);
  ceil(uBear + extHalf, open1, uWallW, vWallN);

  const u0 = 4.25;
  const u1 = uWestEave;
  const rv0 = -1.53;
  const rv1 = 16.82;
  const eave = wallTop;
  const half = (u1 - u0) / 2;
  const uR = (u0 + u1) / 2;
  const vA = rv0 + half;
  const vB = rv1 - half;
  const zR = eave + half * Math.tan(22 * Math.PI / 180);
  const lift = ([u, v, z]) => {
    const [x, y] = site(u, v);
    const [e, n] = planToWorld(x, y);
    return [e, z, n];
  };
  const roofTris = [
    [[u0, rv0, eave], [u1, rv0, eave], [uR, vA, zR]],
    [[u0, rv1, eave], [uR, vB, zR], [u1, rv1, eave]],
    [[u0, rv0, eave], [uR, vA, zR], [uR, vB, zR]],
    [[u0, rv0, eave], [uR, vB, zR], [u0, rv1, eave]],
    [[u1, rv0, eave], [u1, rv1, eave], [uR, vB, zR]],
    [[u1, rv0, eave], [uR, vB, zR], [uR, vA, zR]],
  ].map(([a, b, c]) => {
    const A = lift(a);
    const B = lift(b);
    const C = lift(c);
    const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const ac = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    const ny = ab[2] * ac[0] - ab[0] * ac[2];
    return ny > 0 ? [A, C, B] : [A, B, C];
  });
  withFinish("roof", () => asRoof(addMesh(geometryFromTriangles(roofTris, true), V2_ROOF)));
  const uvW = (u, v, z) => {
    const [x, y] = site(u, v);
    const [e, n] = planToWorld(x, y);
    return [e, z, n];
  };
  const shell = (tris, drop) => {
    const raw = [];
    for (const [a, b, c] of tris) {
      const ad = [a[0], a[1], a[2] - drop];
      const bd = [b[0], b[1], b[2] - drop];
      const cd = [c[0], c[1], c[2] - drop];
      raw.push([a, b, c], [ad, cd, bd]);
      for (const [p, q, r, s] of [[a, b, bd, ad], [b, c, cd, bd], [c, a, ad, cd]]) {
        raw.push([p, q, r], [p, r, s]);
      }
    }
    const mapped = raw.map(([a, b, c]) => {
      const A = lift(a);
      const B = lift(b);
      const C = lift(c);
      const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
      const ac = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
      const ny = ab[2] * ac[0] - ab[0] * ac[2];
      return ny > 0 ? [A, C, B] : [A, B, C];
    });
    return withFinish("roof", () => asRoof(addMesh(geometryFromTriangles(mapped, true), V2_ROOF)));
  };

  // Западный край козырька совпадает с западным карнизом дома: тот же скат 22°,
  // конек поднимается до этой плоскости и боковые грани сливаются.
  const pR = u1;
  const pu = (pL + pR) / 2;
  const drop = 0.45;
  const fasciaLo = eave - drop;
  const slope = Math.tan(22 * Math.PI / 180);
  const zPeak = eave + ((pR - pL) / 2) * slope;
  const vMeet = rv1 - (zPeak - eave) / slope;
  const vJoin = vMeet - 0.08;
  shell([
    [[pL, pFront, eave], [pu, pFront, zPeak], [pu, vJoin, zPeak]],
    [[pL, pFront, eave], [pu, vJoin, zPeak], [pL, rv1, eave]],
    [[pR, pFront, eave], [pu, vJoin, zPeak], [pu, pFront, zPeak]],
    [[pR, pFront, eave], [pR, rv1, eave], [pu, vJoin, zPeak]],
  ], drop);
  const addRoofTris = (tris, color = V2_ROOF) => {
    const mapped = tris.map(([a, b, c]) => {
      const A = lift(a);
      const B = lift(b);
      const C = lift(c);
      const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
      const ac = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
      const ny = ab[2] * ac[0] - ab[0] * ac[2];
      return ny > 0 ? [A, C, B] : [A, B, C];
    });
    withFinish("roof", () => asRoof(addMesh(geometryFromTriangles(mapped, true), color)));
  };
  const rake = (uA, zA, uB, zB) => {
    const va = pFront;
    const vb = pFront + board;
    const quad = (p, q, r, s) => [[p, q, r], [p, r, s]];
    addRoofTris([
      ...quad([uA, va, zA], [uB, va, zB], [uB, vb, zB], [uA, vb, zA]),
      ...quad([uA, va, zA - drop], [uA, vb, zA - drop], [uB, vb, zB - drop], [uB, va, zB - drop]),
      ...quad([uA, vb, zA - drop], [uA, vb, zA], [uB, vb, zB], [uB, vb, zB - drop]),
      ...quad([uA, va, zA], [uA, va, zA - drop], [uB, va, zB - drop], [uB, va, zB]),
      ...quad([uA, va, zA], [uA, vb, zA], [uA, vb, zA - drop], [uA, va, zA - drop]),
      ...quad([uB, vb, zB], [uB, va, zB], [uB, va, zB - drop], [uB, vb, zB - drop]),
    ]);
  };
  rake(pL, eave, pu, zPeak);
  rake(pu, zPeak, pR, eave);
  // Фронтон зашит по внутреннему треугольнику, под ним ровный потолок крыльца.
  const zSoffit = fasciaLo;
  const zIn = zPeak - drop;
  const g0 = pFront - 0.07;
  const g1 = pFront - 0.02;
  const gableQuad = (p, q, r, s) => [[p, q, r], [p, r, s]];
  const ceilT = 0.08;
  const L0 = [pL, g0, zSoffit];
  const K0 = [pu, g0, zIn];
  const R0 = [pR, g0, zSoffit];
  const L1 = [pL, g1, zSoffit];
  const K1 = [pu, g1, zIn];
  const R1 = [pR, g1, zSoffit];
  addRoofTris([
    [L1, K1, R1],
    [L0, R0, K0],
    ...gableQuad(L0, L1, K1, K0),
    ...gableQuad(R1, K1, K0, R0),
    ...gableQuad(L0, R0, R1, L1),
  ], V2_ROOF);
  asRoof(box(porchL, vWallN, porchR, g0, zSoffit, zSoffit + ceilT, 0xe4ddd0, false));

  const gutterC = 0x2a2826;
  const gutterLo = fasciaLo - 0.1;
  const gutterHi = fasciaLo + 0.04;
  const fascia = (ua, va, ub, vb) => asRoof(box(ua, va, ub, vb, fasciaLo, eave, V2_ROOF));
  const gutter = (ua, va, ub, vb) => asRoof(box(ua, va, ub, vb, gutterLo, gutterHi, gutterC));
  fascia(u0, rv0 - board, u1, rv0);
  fascia(u0, rv1, pL - board, rv1 + board);
  fascia(u0 - board, rv0, u0, rv1);
  // Западный карниз дома продолжается карнизом козырька: одна кромка до фронта.
  fascia(u1, rv0, u1 + board, pFront);
  fascia(pL - board, rv1, pL, pFront);
  const gout = board + gutterW;
  // Жёлоб только по наружному контуру. Внутренний угол у северного ската — без трубы.
  gutter(u0, rv0 - board - gutterW, u1, rv0 - board);
  gutter(u0 - board - gutterW, rv0, u0 - board, rv1);
  gutter(u1 + board, rv0, u1 + gout, pFront + gout);
  gutter(u0, rv1 + board, pL - board, rv1 + gout);
  gutter(pL - gout, rv1 + board, pL - board, pFront + gout);
  gutter(u0 - gout, rv0 - gout, u0 - board, rv0 - board);
  gutter(u1 + board, rv0 - gout, u1 + gout, rv0 - board);
  gutter(u0 - gout, rv1 + board, u0 - board, rv1 + gout);

  const pipe = 0.07;
  const spout = (gu, gv, wu, wv) => {
    const zTop = gutterLo + 0.03;
    const zBend = fasciaLo - 0.22;
    const zWallBot = P + 0.12;
    const beam = (ua, va, za, ub, vb, zb) => withFinish("gutter", () => asRoof(addBeam(
      uvW(ua, va, za), uvW(ub, vb, zb), pipe, gutterC
    )));
    beam(gu, gv, zBend, gu, gv, zTop);
    beam(gu, gv, zBend, wu, wv, zBend);
    beam(wu, wv, zWallBot, wu, wv, zBend);
    const ox = gu - wu;
    const oy = gv - wv;
    const len = Math.hypot(ox, oy) || 1;
    const kick = 0.2;
    const ku = wu + (ox / len) * kick;
    const kv = wv + (oy / len) * kick;
    beam(wu, wv, zWallBot, ku, kv, P + 0.02);
    beam(ku, kv, P - 0.1, ku, kv, P + 0.08);
  };
  const gMid = board + gutterW / 2;
  const gap = 0.05;
  spout(u0 - gMid, rv0 - gMid, uWallE - gap, vWallS - gap);
  spout(u1 + gMid, rv0 - gMid, uWallW + gap, vWallS - gap);
  spout(u0 - gMid, rv1 + gMid, uWallE - gap, vWallN + gap);
  const col = 0.34;
  const sideClear = 0.10;
  // Колонны крыльца — вплотную к ступеням (porchL..porchR).
  const cL1 = porchL;
  const cL0 = cL1 - col;
  const cR0 = porchR;
  const cR1 = cR0 + col;
  const cV1 = vFace - 0.1;
  const cV0 = cV1 - col;
  const colTop = (u) => eave + Math.min(Math.abs(u - pL), Math.abs(u - pR)) * slope - drop;
  spout(pL - gMid, pFront + gMid, cL0 - 0.04, cV1 + 0.04);
  spout(pR + gMid, pFront + gMid, cR1 + 0.04, cV1 + 0.04);

  // Терраса: одна угловая колонна — точно в углу террасы (u4,85; v-0,93).
  box(4.85, -0.93, 5.11, -0.67, P, eave - 0.05, 0x6b5344);

  const stepRise = (P - 0.02) / 3;
  const tread = 0.3;
  const treadC = 0xcfc6b8;
  for (let i = 0; i < 3; i++) {
    const z0 = 0.02 + i * stepRise;
    const z1 = i === 2 ? P : z0 + stepRise;
    const v1 = vFace - i * tread;
    const stepMesh = box(porchL, vWallN, porchR, v1, z0, z1, treadC);
    if (i === 2) markOutdoorDeck(stepMesh);
  }
  box(cL0, cV0, cL1, cV1, 0, colTop((cL0 + cL1) / 2), 0x6b5344);
  box(cR0, cV0, cR1, cV1, 0, colTop((cR0 + cR1) / 2), 0x6b5344);

  const rooms = [
    ["Терраса", 4.85, -0.93, 9.34, 3.38],
    ["Мастер-спальня", 9.72, -0.56, 13.67, 3.39],
    ["Ванная-1", 13.83, -0.56, 17.86, 1.13],
    ["Гардеробная", 13.83, 1.25, 17.86, 3.39],
    ["Детская", 13.29, 3.50, 17.86, 7.03],
    ["Кабинет", 13.29, 7.19, 17.86, 10.68],
    ["Корридор", 11.61, 3.50, 13.13, 8.78],
    ["Зал", 5.21, 3.76, 11.24, 10.58],
    ["Кухня", 5.21, 10.74, 9.10, 15.86],
    ["Кладовая", 9.23, 10.74, 11.20, 13.12],
    ["Гардероб", 9.23, 13.27, 11.20, 15.86],
    ["Прихожая", 11.58, 8.95, 13.63, 12.67],
    ["Тамбур", 11.58, 12.82, 13.63, 15.86],
    ["Ванная-2", 13.79, 10.84, 17.86, 12.67],
    ["Постирочная", 13.79, 12.82, 15.22, 15.86],
    ["Котельная", 15.38, 12.82, 17.86, 15.86],
  ].map(([name, ua, va, ub, vb]) => {
    const corners = [site(ua, va), site(ub, va), site(ub, vb), site(ua, vb)];
    const xs = corners.map((p) => p[0]);
    const ys = corners.map((p) => p[1]);
    return [name, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), P + 0.08];
  });
  addFloorNotes(rooms);
  // Ночь: терраса / крыльцо — outdoor Spot (Б / В, addDreamHouse).
  {
    const terrU = (uWallE + uT) * 0.5;
    const terrV = (vWallS + vT) * 0.5;
    const porchU = (porchL + porchR) * 0.5;
    const porchV = (vWallN + vFace) * 0.5;
    const [terrX, terrY] = site(terrU, terrV);
    const [porchX, porchY] = site(porchU, porchV);
    addRoomCeilingLights([
      {
        name: "Терраса",
        x: terrX, y: terrY,
        outdoor: true, floorY: 0.505, lightY: fasciaLo - 0.03,
        distance: 4.2, intensity: 14,
      },
      {
        name: "Крыльцо",
        x: porchX, y: porchY,
        outdoor: true, floorY: P, lightY: zSoffit - 0.03,
        distance: 3.8, intensity: 12,
      },
    ]);
  }
  addFloorLines(site, FURNITURE_LINES, P + 0.08, 0x2a2622, 0.5, 0.03);
  addFloorLines(site, WALL_LINES, P + 0.09, 0x1a1814, 0.55, 0.02);

  const op = (a, b, z0, z1) => ({ u0: a, u1: b, z0, z1, kind: z0 <= P + 0.02 ? "door" : "win" });
  const live = (a, b) => op(a, b, sill, head);
  const bath = (a, b) => op(a, b, bathSill, head);
  const porchGable = {
    u0: pL, u1: pR, peakU: pu, peakZ: zPeak, eave, over: 0, drop,
  };
  mountAnyOverlays(
    group,
    (u, v, z) => {
      const [x, y] = site(u, v);
      const [e, n] = planToWorld(x, y);
      return [e, z, n];
    },
    (u0, v0, u1, v1, z0, z1, color) => {
      let pts = [site(u0, v0), site(u1, v0), site(u1, v1), site(u0, v1)];
      const area = pts[0][0] * (pts[1][1] - pts[3][1])
        + pts[1][0] * (pts[2][1] - pts[0][1])
        + pts[2][0] * (pts[3][1] - pts[1][1])
        + pts[3][0] * (pts[0][1] - pts[2][1]);
      if (area > 0) pts = [pts[0], pts[3], pts[2], pts[1]];
      return planBox(pts, z0, z1, color);
    },
    (api) => [
      wallFace(api, {
        name: "dE", along: "y", outer: uWallE, sign: -1, span0: vT, span1: vN, eave,
        openings: [live(5.06, 6.56), live(8.21, 9.71), live(10.04, 11.54), live(12.94, 14.44)],
      }),
      wallFace(api, {
        name: "dW", along: "y", outer: uWallW, sign: 1, span0: vS, span1: vN, eave,
        openings: [bath(-0.19, 0.81), live(4.48, 5.98), live(8.84, 9.84), bath(11.27, 12.27), bath(13.09, 14.08)],
      }),
      wallFace(api, {
        name: "dN", along: "x", outer: vWallN, sign: 1, span0: uE, span1: uW, eave,
        gable: porchGable,
        openings: [live(6.38, 7.88), bath(9.89, 10.49), op(12.24, 13.24, P, doorTop), bath(14.02, 14.82)],
      }),
      wallFace(api, {
        name: "dS", along: "x", outer: vWallS, sign: -1, span0: uT, span1: uW, eave,
        openings: [live(10.89, 12.39), live(15.08, 16.58)],
      }),
      wallFace(api, {
        name: "dT", along: "x", outer: vT - ext / 2, sign: -1, span0: uE, span1: uBear, eave,
        openings: [live(5.2, 6.7), op(6.88, 7.87, P, doorTop), live(8.05, 8.9)],
      }),
      wallFace(api, {
        name: "dP", along: "x", outer: pFront - 0.07, sign: 1, span0: pL, span1: pR, eave,
        gable: porchGable,
        openings: [],
      }),
    ]
  );
  sectionHeight = null;
}

function addFloorLines(site, lines, z, color, opacity, w) {
  const pos = [];
  for (let i = 0; i < lines.length; i += 4) {
    const [x0, y0] = site(lines[i], lines[i + 1]);
    const [x1, y1] = site(lines[i + 2], lines[i + 3]);
    const [e0, n0] = planToWorld(x0, y0);
    const [e1, n1] = planToWorld(x1, y1);
    let dx = e1 - e0;
    let dz = n1 - n0;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    dx /= len;
    dz /= len;
    const px = -dz * w;
    const pz = dx * w;
    const ax = e0 + px;
    const az = n0 + pz;
    const bx = e1 + px;
    const bz = n1 + pz;
    const cx = e1 - px;
    const cz = n1 - pz;
    const dx2 = e0 - px;
    const dz2 = n0 - pz;
    pos.push(ax, z, az, bx, z, bz, cx, z, cz, ax, z, az, cx, z, cz, dx2, z, dz2);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geom.computeVertexNormals();
  // Lambert: ночью гаснет вместе со светом; +polygonOffset — не пробивает стены.
  const mesh = new THREE.Mesh(geom, new THREE.MeshLambertMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  }));
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = -1;
  bucket.add(mesh);
}

function addSouthSetback(corner) {
  const ax = 39.044;
  const ay = -10.647;
  const bx = -12.963;
  const by = -4.345;
  const abx = bx - ax;
  const aby = by - ay;
  const t = ((corner[0] - ax) * abx + (corner[1] - ay) * aby) / (abx * abx + aby * aby);
  const fx = ax + t * abx;
  const fy = ay + t * aby;
  const metres = `${Math.hypot(fx - corner[0], fy - corner[1]).toFixed(2).replace(".", ",")} м`;
  addSiteDim(corner[0], corner[1], fx, fy, metres, -1, 0.7);
}

function addVariantB() {
  const shift = (V2_YS + 16.22 + 2 + 0.14) - (22.877 - 3);
  const site = (u, v) => [V2_XE - u, V2_YS + v - shift];
  addDreamHouse(variantBGroup, site);
  bucket = variantBGroup;
  addSiteDim(V2_XE - 18.22 - 6, 11.5, V2_XE - 18.22, 11.5, "6,00 м", 1);
  // Размер терраса → баня (вариант Б).
  addSiteDim(15.31, 0.59, 27.86, 0.92, "12,55 м", -1, 0.7);
  addSlab([
    [16.31, 21.38], [16.31, 18.74], [0.94, 18.74], [0.94, 6.42],
    [-3.08, 6.42], [-3.08, 16.86], [-10.04, 16.86], [-10.04, 22.63],
    [-0.11, 22.63], [-0.11, 21.38],
  ], 0.03, 0.035, 0xe6d3b0, false);
  addSlab([
    [0.93, 20.65], [4.53, 20.74], [10.53, 20.73], [16.32, 18.75], [0.94, 18.73],
  ], 0.03, 0.035, 0xe6d3b0, false);
  addSouthSetback(site(18.22, -0.93));
  rememberTour("vb", site(12.74, 19.6), site(12.74, 17.4));
}

function addVariantC() {
  const x0 = 1.94;
  const x1 = 15.31;
  const y1 = 18.88;
  const cx = (x0 + x1) / 2;
  const cy = (1.73 + y1) / 2;
  const garageEast = -4.06;
  const houseGap = 7;
  const shiftX = (garageEast + houseGap) - (cx - (y1 - cy));
  const site = (u, v) => {
    const sx = V2_XE - u;
    const sy = V2_YS + v;
    const mx = x0 + x1 - sx;
    return [cx - (sy - cy) + shiftX, cy + (mx - cx)];
  };
  addDreamHouse(variantCGroup, site);
  bucket = variantCGroup;
  // Южнее крыльца: линия 7 м от гаража до стены дома, не под козырьком.
  addSiteDim(garageEast, 9, garageEast + houseGap, 9, "7,00 м", -1);
  // Размер терраса → баня (вариант В).
  addSiteDim(20.09, 3.62, 27.86, 0.92, "8,23 м", -1, 0.7);
  // Южная кромка отмостки гаража. Дальше вглубь участка, до торца дома, плитки нет.
  const yFar = 22.877 - 7 - 0.18 - 6 - 0.12 - 0.18 - 2 - 1;
  addSlab([
    [-0.11, 22.63], [-0.11, 21.38], [21.09, 21.38], [21.09, 17.99],
    [1.94, 17.99], [1.94, 14.40], [-0.06, 14.40], [-0.06, 8.40],
    [1.94, 8.40], [1.94, yFar], [-3.08, yFar], [-3.08, 16.86],
    [-10.04, 16.86], [-10.04, 22.63],
  ], 0.03, 0.035, 0xe6d3b0, false);
  addSlab([
    [-3.08, 16.86], [-0.11, 22.63], [1.93, 9.07], [1.94, yFar], [-3.08, yFar],
  ], 0.03, 0.035, 0xe6d3b0, false);
  addSlab([
    [-5.24, 15.96], [0.03, 18.00], [1.93, 9.07], [1.93, yFar], [-3.70, yFar], [-5.24, 7.66],
  ], 0.03, 0.035, 0xe6d3b0, false);
  addSouthSetback(site(4.85, 16.22));
  rememberTour("vc", site(12.74, 19.6), site(12.74, 17.4));
}

if (bootWants("v2", "d2")) {
  addVariant2();
  rememberTour("v2", v2p(6.23, 17.7), v2p(6.23, 15.5));
  rememberTour("d2", v2p(6.23, 17.7), v2p(6.23, 15.5));
}
const liteDeferredBuilt = Object.create(null);
if (bootWants("vb")) {
  addVariantB();
  liteDeferredBuilt.vb = true;
}
if (bootWants("vc")) {
  addVariantC();
  liteDeferredBuilt.vc = true;
}

function addVariantD2Scene() {
  bucket = variantD2Group;
  buildVariantD2({
    planBox, addBeam, asRoof, withFinish, withCanopy, addFloorNotes, addRoomCeilingLights, addCeilingLightsOnFloorRects, addCeilingLightsFromWalls, addFloorLines,
    planToWorld, geometryFromTriangles, addMesh, addSlab, addSlabHole, addWallRun,
    addParkedModel, wallFace,
    mountOverlays(make) {
      mountAnyOverlays(
        variantD2Group,
        (x, y, z) => {
          const [e, n] = planToWorld(x - 1, y);
          return [e, z, n];
        },
        (x0, y0, x1, y1, z0, z1, color) => planBox(
          [[x0 - 1, y0], [x1 - 1, y0], [x1 - 1, y1], [x0 - 1, y1]], z0, z1, color
        ),
        make
      );
    },
    sectionHeight(value) {
      if (arguments.length === 0) return sectionHeight;
      sectionHeight = value;
    },
  });
}
if (bootWants("vd1")) {
  addVariantD2Scene();
  liteDeferredBuilt.vd1 = true;
}

function addVariantD3Scene() {
  bucket = variantD3Group;
  buildVariantD3({
    planBox, addBeam, asRoof, withFinish, withCanopy, addFloorNotes, addRoomCeilingLights, addCeilingLightsOnFloorRects, addCeilingLightsFromWalls, addFloorLines,
    planToWorld, geometryFromTriangles, addMesh, addSlab, addSlabHole, addWallRun,
    addParkedModel, wallFace,
    mountOverlays(make) {
      mountAnyOverlays(
        variantD3Group,
        (x, y, z) => {
          const [e, n] = planToWorld(x - 1, y);
          return [e, z, n];
        },
        (x0, y0, x1, y1, z0, z1, color) => planBox(
          [[x0 - 1, y0], [x1 - 1, y0], [x1 - 1, y1], [x0 - 1, y1]], z0, z1, color
        ),
        make
      );
    },
    sectionHeight(value) {
      if (arguments.length === 0) return sectionHeight;
      sectionHeight = value;
    },
  });
}
// D3+ и 3.1* — лениво: одновременная сборка всех домов роняет GPU (Render process gone).

function addVariantD4Scene() {
  bucket = variantD4Group;
  buildVariantD4({
    planBox, addBeam, asRoof, withFinish, withCanopy, addFloorNotes, addRoomCeilingLights, addCeilingLightsOnFloorRects, addCeilingLightsFromWalls, addFloorLines,
    planToWorld, geometryFromTriangles, addMesh, addSlab, addSlabHole, addWallRun,
    addParkedModel, wallFace,
    mountOverlays(make) {
      mountAnyOverlays(
        variantD4Group,
        (x, y, z) => {
          const [e, n] = planToWorld(x + D4_BASE.x, y + D4_BASE.y);
          return [e, z, n];
        },
        (x0, y0, x1, y1, z0, z1, color) => planBox(
          [[x0 + D4_BASE.x, y0 + D4_BASE.y], [x1 + D4_BASE.x, y0 + D4_BASE.y], [x1 + D4_BASE.x, y1 + D4_BASE.y], [x0 + D4_BASE.x, y1 + D4_BASE.y]], z0, z1, color
        ),
        make
      );
    },
    sectionHeight(value) {
      if (arguments.length === 0) return sectionHeight;
      sectionHeight = value;
    },
  });
}
function addVariantD6Scene() {
  bucket = variantD6Group;
  buildVariantD6({
    planBox, addBeam, asRoof, withFinish, withCanopy, addFloorNotes, addRoomCeilingLights, addCeilingLightsOnFloorRects, addCeilingLightsFromWalls, addFloorLines,
    planToWorld, geometryFromTriangles, addMesh, addSlab, addSlabHole, addWallRun,
    addParkedModel, wallFace,
    mountOverlays(make) {
      mountAnyOverlays(
        variantD6Group,
        (x, y, z) => {
          const [e, n] = planToWorld(x + D6_BASE.x, y + D6_BASE.y);
          return [e, z, n];
        },
        (x0, y0, x1, y1, z0, z1, color) => planBox(
          [[x0 + D6_BASE.x, y0 + D6_BASE.y], [x1 + D6_BASE.x, y0 + D6_BASE.y], [x1 + D6_BASE.x, y1 + D6_BASE.y], [x0 + D6_BASE.x, y1 + D6_BASE.y]], z0, z1, color
        ),
        make
      );
    },
    sectionHeight(value) {
      if (arguments.length === 0) return sectionHeight;
      sectionHeight = value;
    },
  });
}
function addVariant31Scene() {
  bucket = variant31Group;
  buildVariant31({
    planBox, addBeam, asRoof, withFinish, withCanopy, addFloorNotes, addRoomCeilingLights, addCeilingLightsOnFloorRects, addCeilingLightsFromWalls, addFloorLines,
    planToWorld, geometryFromTriangles, addMesh, addSlab, addSlabHole, addWallRun,
    addParkedModel, wallFace,
    mountOverlays(make) {
      mountAnyOverlays(
        variant31Group,
        (x, y, z) => {
          const [e, n] = planToWorld(x + V31_BASE.x, y + V31_BASE.y);
          return [e, z, n];
        },
        (x0, y0, x1, y1, z0, z1, color) => planBox(
          [[x0 + V31_BASE.x, y0 + V31_BASE.y], [x1 + V31_BASE.x, y0 + V31_BASE.y], [x1 + V31_BASE.x, y1 + V31_BASE.y], [x0 + V31_BASE.x, y1 + V31_BASE.y]], z0, z1, color
        ),
        make
      );
    },
    sectionHeight(value) {
      if (arguments.length === 0) return sectionHeight;
      sectionHeight = value;
    },
  });
}

function addVariant31aScene() {
  bucket = variant31aGroup;
  buildVariant31a({
    planBox, addBeam, asRoof, withFinish, withCanopy, addFloorNotes, addRoomCeilingLights, addCeilingLightsOnFloorRects, addCeilingLightsFromWalls, addFloorLines,
    planToWorld, geometryFromTriangles, addMesh, addSlab, addSlabHole, addWallRun,
    addParkedModel, wallFace,
    mountOverlays(make) {
      mountAnyOverlays(
        variant31aGroup,
        (x, y, z) => {
          const [e, n] = planToWorld(x + V31A_BASE.x, y + V31A_BASE.y);
          return [e, z, n];
        },
        (x0, y0, x1, y1, z0, z1, color) => planBox(
          [[x0 + V31A_BASE.x, y0 + V31A_BASE.y], [x1 + V31A_BASE.x, y0 + V31A_BASE.y], [x1 + V31A_BASE.x, y1 + V31A_BASE.y], [x0 + V31A_BASE.x, y1 + V31A_BASE.y]], z0, z1, color
        ),
        make
      );
    },
    sectionHeight(value) {
      if (arguments.length === 0) return sectionHeight;
      sectionHeight = value;
    },
  });
}

function addVariant31bScene() {
  bucket = variant31bGroup;
  buildVariant31b({
    planBox, addBeam, asRoof, withFinish, withCanopy, addFloorNotes, addRoomCeilingLights, addCeilingLightsOnFloorRects, addCeilingLightsFromWalls, addFloorLines,
    planToWorld, geometryFromTriangles, addMesh, addSlab, addSlabHole, addWallRun,
    addParkedModel, wallFace,
    mountOverlays(make) {
      mountAnyOverlays(
        variant31bGroup,
        (x, y, z) => {
          const [e, n] = planToWorld(x + V31B_BASE.x, y + V31B_BASE.y);
          return [e, z, n];
        },
        (x0, y0, x1, y1, z0, z1, color) => planBox(
          [[x0 + V31B_BASE.x, y0 + V31B_BASE.y], [x1 + V31B_BASE.x, y0 + V31B_BASE.y], [x1 + V31B_BASE.x, y1 + V31B_BASE.y], [x0 + V31B_BASE.x, y1 + V31B_BASE.y]], z0, z1, color
        ),
        make
      );
    },
    sectionHeight(value) {
      if (arguments.length === 0) return sectionHeight;
      sectionHeight = value;
    },
  });
}

function addVariant31dScene() {
  bucket = variant31dGroup;
  buildVariant31d({
    planBox, addBeam, asRoof, withFinish, withCanopy, addFloorNotes, addRoomCeilingLights, addCeilingLightsOnFloorRects, addCeilingLightsFromWalls, addFloorLines,
    planToWorld, geometryFromTriangles, addMesh, addSlab, addSlabHole, addWallRun,
    addParkedModel, wallFace,
    mountOverlays(make) {
      mountAnyOverlays(
        variant31dGroup,
        (x, y, z) => {
          const [e, n] = planToWorld(x + V31D_BASE.x, y + V31D_BASE.y);
          return [e, z, n];
        },
        (x0, y0, x1, y1, z0, z1, color) => planBox(
          [[x0 + V31D_BASE.x, y0 + V31D_BASE.y], [x1 + V31D_BASE.x, y0 + V31D_BASE.y], [x1 + V31D_BASE.x, y1 + V31D_BASE.y], [x0 + V31D_BASE.x, y1 + V31D_BASE.y]], z0, z1, color
        ),
        make
      );
    },
    sectionHeight(value) {
      if (arguments.length === 0) return sectionHeight;
      sectionHeight = value;
    },
  });
  // Содержимое топочной (без стен/пола/потолка) в чистый габарит 3,92×1,96.
  // Оси группы = оси плана дома (AZ_*), иначе контент «мировой» и лезет сквозь стены.
  // +π: дверь W→E (тамбур), окно S→N (фасад).
  {
    const { x0, y0, x1, y1 } = V31D_TOPO_CLEAR;
    const roomW = x1 - x0;
    const roomD = y1 - y0;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    // проёмы 3.1d: дверь в вост. стене [3.145..3.276 × 16.522..17.501], окно на севере [0.659..2.019]
    const doorCy = (16.522 + 17.501) / 2;
    const doorW = Math.max(0.7, 17.501 - 16.522 - 0.04);
    const winCx = (0.659 + 2.019) / 2;
    const winW = Math.max(0.8, 2.019 - 0.659 - 0.16);
    const doorZ = doorCy - cy; // локальный +Z = юг топочной; после +π → север плана
    const winX = -(winCx - cx); // после +π локальный +X → запад плана
    const FLOOR_Y = 0.45 + 0.12; // PLINTH+стяжка как в variant-31d
    const embedded = buildTopochnayaV3({
      embed: true,
      lights: false,
      room: { w: roomW, d: roomD, h: 2.7 },
      doorZ,
      doorW,
      doorH: 2.1,
      winX,
      winW,
      winH: 1.1, // YELL: подоконник FLOOR+0.8 → HEAD 2.45
      winSill: 0.8,
    });
    const [e, n] = planToWorld(cx + V31D_BASE.x, cy + V31D_BASE.y);
    // local +X → plan +x (как у стен дома); +π меняет двери/окно под проёмы 3.1d
    const dirX = planDeltaToWorld(1, 0);
    const yawPlanX = Math.atan2(-dirX.z, dirX.x); // Three.js: +X → (cos θ, −sin θ)
    embedded.group.position.set(e, FLOOR_Y, n);
    embedded.group.rotation.y = yawPlanX + Math.PI;
    // Скрыть до совместного reveal с мебелью (иначе топочная «всплывает» раньше).
    embedded.group.visible = false;
    variant31dGroup.add(embedded.group);
    pendingTopoEmbed = {
      group: embedded.group,
      ready: Promise.resolve(embedded.ready).then(() => {
        // Чуть выше стен: середина корпусов ГАЗ (низ 1.15, h 0.68) и ЭЛ (низ 1.12, h 0.72).
        // section хранится как у стен: плоскость мира = section / 2.
        const gasMid = 1.15 + 0.68 / 2;
        const elMid = 1.12 + 0.72 / 2;
        const topoCutY = FLOOR_Y + (gasMid + elMid) / 2 + 0.10;
        stampTopoEmbedSection(embedded.group, topoCutY * 2);
        const roofOn = !roofToggle || roofToggle.checked;
        if (!roofOn) applyTopoSectionNow(embedded.group);
      }).catch((err) => {
        console.warn("topo embed", err);
      }),
    };
  }
}

function addVariant31cScene() {
  // 3.1c = оболочка 3.1d без embed топочной и без раскладки мебели/машин.
  pendingTopoEmbed = null;
  bucket = variant31cGroup;
  buildVariant31c({
    planBox, addBeam, asRoof, withFinish, withCanopy, addFloorNotes, addRoomCeilingLights, addCeilingLightsOnFloorRects, addCeilingLightsFromWalls, addFloorLines,
    planToWorld, geometryFromTriangles, addMesh, addSlab, addSlabHole, addWallRun,
    addParkedModel, wallFace,
    mountOverlays(make) {
      mountAnyOverlays(
        variant31cGroup,
        (x, y, z) => {
          const [e, n] = planToWorld(x + V31C_BASE.x, y + V31C_BASE.y);
          return [e, z, n];
        },
        (x0, y0, x1, y1, z0, z1, color) => planBox(
          [[x0 + V31C_BASE.x, y0 + V31C_BASE.y], [x1 + V31C_BASE.x, y0 + V31C_BASE.y], [x1 + V31C_BASE.x, y1 + V31C_BASE.y], [x0 + V31C_BASE.x, y1 + V31C_BASE.y]], z0, z1, color
        ),
        make
      );
    },
    sectionHeight(value) {
      if (arguments.length === 0) return sectionHeight;
      sectionHeight = value;
    },
  });
}

/** Embed топочной 3.1d: ждём ready и показываем вместе с мебелью. */
let pendingTopoEmbed = null;

/** Содержимое котельной режется своей плоскостью. Свои материалы — не общий GLB с видом topo3. */
function stampTopoEmbedSection(root, section) {
  root.traverse((obj) => {
    if (!obj.isMesh && !obj.isSprite) return;
    if (!obj.material) return;
    obj.userData.section = section;
    if (Array.isArray(obj.material)) obj.material = obj.material.map((m) => (m ? m.clone() : m));
    else obj.material = obj.material.clone();
  });
}

function applyTopoSectionNow(root) {
  root.traverse((obj) => {
    if ((obj.isMesh || obj.isSprite) && obj.userData.section != null && !obj.userData.sectionCap) {
      applySectionCutToMesh(obj, true);
    }
  });
}

async function waitInteriorExtras() {
  if (!pendingTopoEmbed?.ready) return;
  await pendingTopoEmbed.ready;
}

function revealInteriorExtras() {
  if (pendingTopoEmbed?.group) pendingTopoEmbed.group.visible = true;
}

const heavyBuilt = Object.create(null);
const HEAVY_VARIANT_IDS = new Set(["vd3", "vd4", "vd6", "v31", "v31a", "v31b", "v31c", "v31d"]);
const LITE_DEFER_IDS = new Set(["vb", "vc", "vd1"]);
const VARIANT_BUSY_LABEL = {
  vd3: "Д3", vd4: "Д4", vd6: "Д6",
  v31: "3.1", v31a: "3.1a", v31b: "3.1b", v31c: "3.1c", v31d: "3.1d",
  vb: "B", vc: "C", vd1: "Д2",
};

/** Окно/вкладка не в фокусе: rAF стопорится или 1 Гц — прогрев «замирает». */
function pageInactive() {
  return typeof document !== "undefined" && (document.hidden || !document.hasFocus());
}

/** Macrotask без rAF — работает в фоне (как MessageChannel в furniture-tour-place). */
function yieldMacrotask() {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(0);
  });
}

/** Отдать кадры браузеру — иначе showSceneBusy не успевает нарисоваться до sync-сборки.
 *  В неактивном окне — macrotask, иначе прогрузка встаёт вместе с rAF. */
function yieldFrames(n = 2) {
  const left0 = Math.max(1, n | 0);
  if (pageInactive()) {
    let chain = Promise.resolve();
    for (let i = 0; i < left0; i++) chain = chain.then(() => yieldMacrotask());
    return chain;
  }
  return new Promise((resolve) => {
    let left = left0;
    const tick = () => {
      left -= 1;
      if (left <= 0) resolve();
      else if (pageInactive()) {
        // Ушли в фон mid-yield — добить без rAF.
        let chain = Promise.resolve();
        for (let i = 0; i < left; i++) chain = chain.then(() => yieldMacrotask());
        chain.then(resolve);
      } else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** На телефоне B/C/Д2 не собираем на старте — иначе OOM / context lost. */
async function ensureLiteDeferredVariant(id) {
  if (!IS_LITE || !id || !LITE_DEFER_IDS.has(id) || liteDeferredBuilt[id]) return false;
  if (!earlyWants(id)) return false;
  const label = VARIANT_BUSY_LABEL[id] || id;
  try {
    liteDeferredBuilt[id] = true;
    updateSceneBusy(`Геометрия ${label}…`, 0.28);
    await yieldFrames(1);
    if (id === "vb") addVariantB();
    else if (id === "vc") addVariantC();
    else if (id === "vd1") addVariantD2Scene();
    else {
      delete liteDeferredBuilt[id];
      return false;
    }
    tourHitTargetsLive = null;
    walkCacheByVariant.clear();
    syncRoomCeilingLights();
    if (typeof applyFacadeStyle === "function" && facadeSelect) {
      refreshInteriorSurfaces();
    }
    return true;
  } catch (err) {
    delete liteDeferredBuilt[id];
    console.warn("lite defer build", id, err);
    throw err;
  }
}

/** Сборка тяжёлого варианта. Busy снаружи (setVariant) — без вложенного depth. */
async function ensureHeavyVariant(id) {
  if (!id || heavyBuilt[id]) return false;
  if (!HEAVY_VARIANT_IDS.has(id)) return false;
  const label = VARIANT_BUSY_LABEL[id] || id;
  try {
    heavyBuilt[id] = true;
    updateSceneBusy(`Геометрия ${label}…`, 0.28);
    await yieldFrames(1);
    if (id === "vd3") addVariantD3Scene();
    else if (id === "vd4") addVariantD4Scene();
    else if (id === "vd6") addVariantD6Scene();
    else if (id === "v31") addVariant31Scene();
    else if (id === "v31a") addVariant31aScene();
    else if (id === "v31b") addVariant31bScene();
    else if (id === "v31c") addVariant31cScene();
    else if (id === "v31d") addVariant31dScene();
    else {
      delete heavyBuilt[id];
      return false;
    }
    updateSceneBusy("Отделка и свет…", 0.7);
    await yieldFrames(1);
    tourHitTargetsLive = null;
    walkCacheByVariant.clear();
    syncRoomCeilingLights();
    if (typeof applyFacadeStyle === "function" && facadeSelect) {
      refreshInteriorSurfaces();
    }
    return true;
  } catch (err) {
    delete heavyBuilt[id];
    console.warn("variant build", id, err);
    throw err;
  }
}

/** Серая крышка среза: чёрные и белые диагональные полосы, одна на все грани разреза. */
let sectionHatchMat = null;
function sectionHatchMaterial() {
  if (sectionHatchMat) return sectionHatchMat;
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext("2d");
  g.fillStyle = "#8d8d8d";
  g.fillRect(0, 0, size, size);
  const period = 16;
  for (let i = -size; i < size * 2; i += period) {
    g.strokeStyle = "#111111";
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(i, size);
    g.lineTo(i + size, 0);
    g.stroke();
    g.strokeStyle = "#f4f4f4";
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(i + period / 2, size);
    g.lineTo(i + period / 2 + size, 0);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  sectionHatchMat = new THREE.MeshBasicMaterial({
    map: tex,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  return sectionHatchMat;
}

function buildSectionCap(mesh, worldY) {
  const geom = mesh.geometry;
  const pos = geom.getAttribute("position");
  if (!pos) return null;
  const index = geom.getIndex();
  mesh.updateWorldMatrix(true, false);
  const inv = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
  const plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), worldY);
  plane.applyMatrix4(inv);
  const triCount = index ? index.count / 3 : pos.count / 3;
  const vert = (i) => new THREE.Vector3().fromBufferAttribute(pos, index ? index.getX(i) : i);
  const eps = 1e-5;
  const points = [];
  const weld = new Map();
  const pointId = (v) => {
    const key = `${Math.round(v.x * 2000)},${Math.round(v.y * 2000)},${Math.round(v.z * 2000)}`;
    const hit = weld.get(key);
    if (hit != null) return hit;
    const id = points.length;
    points.push(v);
    weld.set(key, id);
    return id;
  };
  const edgeCount = new Map();
  const addEdge = (a, b) => {
    if (a === b) return;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    edgeCount.set(key, (edgeCount.get(key) || 0) + 1);
  };
  const onPlane = (v) => Math.abs(plane.distanceToPoint(v)) <= eps;
  const hitPoint = (a, b) => {
    const da = plane.distanceToPoint(a);
    const db = plane.distanceToPoint(b);
    return a.clone().lerp(b, da / (da - db));
  };
  for (let t = 0; t < triCount; t++) {
    const a = vert(t * 3);
    const b = vert(t * 3 + 1);
    const c = vert(t * 3 + 2);
    const da = plane.distanceToPoint(a);
    const db = plane.distanceToPoint(b);
    const dc = plane.distanceToPoint(c);
    const above = [da, db, dc].filter((d) => d > eps).length;
    const below = [da, db, dc].filter((d) => d < -eps).length;
    const ids = [a, b, c];
    const dist = [da, db, dc];
    if (above === 0 || below === 0) continue;
    const hits = [];
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      if (Math.abs(dist[i]) <= eps) hits.push(ids[i]);
      else if (dist[i] * dist[j] < -eps * eps) hits.push(hitPoint(ids[i], ids[j]));
    }
    if (hits.length >= 2) addEdge(pointId(hits[0]), pointId(hits[1]));
  }
  const adj = new Map();
  const link = (a, b) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a).push(b);
  };
  for (const [key, count] of edgeCount) {
    if (count !== 1) continue;
    const [a, b] = key.split("|").map(Number);
    link(a, b);
    link(b, a);
  }
  const used = new Set();
  const edgeKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const loops = [];
  for (const [key, count] of edgeCount) {
    if (count !== 1 || used.has(key)) continue;
    const [start, next] = key.split("|").map(Number);
    const loop = [start];
    used.add(key);
    let prev = start;
    let cur = next;
    let guard = 0;
    while (cur !== start && guard++ < points.length + 2) {
      loop.push(cur);
      const nexts = adj.get(cur) || [];
      let nxt = null;
      for (const n of nexts) {
        const ek = edgeKey(cur, n);
        if (n !== prev && !used.has(ek)) {
          nxt = n;
          used.add(ek);
          break;
        }
      }
      if (nxt == null) break;
      prev = cur;
      cur = nxt;
    }
    if (cur === start && loop.length >= 3) loops.push(loop);
  }
  if (!loops.length) return null;
  const toWorld = mesh.matrixWorld;
  const sink = new THREE.Vector3(0, -0.0015, 0);
  const out = [];
  const uvs = [];
  const hatch = 2.5; // повторов штриховки на метр плана
  for (const loop of loops) {
    const worldPts = loop.map((id) => points[id].clone().applyMatrix4(toWorld).add(sink));
    const poly = worldPts.map((w) => w.clone().applyMatrix4(inv));
    const c = new THREE.Vector3();
    const cw = new THREE.Vector3();
    for (let i = 0; i < poly.length; i++) {
      c.add(poly[i]);
      cw.add(worldPts[i]);
    }
    c.multiplyScalar(1 / poly.length);
    cw.multiplyScalar(1 / poly.length);
    const uv = (w) => [w.x * hatch, w.z * hatch];
    const cu = uv(cw);
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      const pu = uv(worldPts[i]);
      const qu = uv(worldPts[(i + 1) % worldPts.length]);
      out.push(c.x, c.y, c.z, p.x, p.y, p.z, q.x, q.y, q.z);
      uvs.push(cu[0], cu[1], pu[0], pu[1], qu[0], qu[1]);
    }
  }
  if (!out.length) return null;
  const capGeom = new THREE.BufferGeometry();
  capGeom.setAttribute("position", new THREE.Float32BufferAttribute(out, 3));
  capGeom.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  const up = new THREE.Vector3(0, 1, 0).transformDirection(inv);
  const normals = [];
  for (let i = 0; i < out.length / 3; i++) normals.push(up.x, up.y, up.z);
  capGeom.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  return capGeom;
}

/** Собрать section-меши (дорого — один раз на пачку обновлений). */
function collectSectionMeshes() {
  const meshes = [];
  scene.traverse((obj) => {
    if ((obj.isMesh || obj.isSprite) && obj.userData.section != null && !obj.userData.sectionCap) meshes.push(obj);
  });
  return meshes;
}

function applySectionCutToMesh(obj, on) {
  const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
  for (const mat of mats) {
    if (!on) {
      if (mat.clippingPlanes) {
        mat.clippingPlanes = null;
        mat.needsUpdate = true;
      }
      continue;
    }
    const y = obj.userData.section * 0.5;
    let plane = mat.userData.sectionPlane;
    if (!plane) {
      plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), y);
      mat.userData.sectionPlane = plane;
    } else {
      plane.constant = y;
    }
    mat.clippingPlanes = [plane];
    // Срез только в кадре. Тень стены остаётся полной, как при надетой крыше.
    mat.clipShadows = false;
    mat.needsUpdate = true;
  }
  let cap = obj.userData.capMesh;
  if (on && obj.isMesh && !obj.userData.sectionNoCap) {
    if (!obj.userData.capTried) {
      obj.userData.capTried = true;
      const capGeom = buildSectionCap(obj, obj.userData.section * 0.5);
      if (capGeom) {
        cap = new THREE.Mesh(capGeom, sectionHatchMaterial());
        cap.userData.sectionCap = true;
        cap.castShadow = false;
        cap.receiveShadow = true;
        obj.add(cap);
        obj.userData.capMesh = cap;
      }
    }
    if (cap) cap.visible = true;
  } else if (cap) {
    cap.visible = false;
  }
}

function applySectionCut(on) {
  for (const obj of collectSectionMeshes()) applySectionCutToMesh(obj, on);
}

/** Разнести needsUpdate section-материалов по кадрам (без фриза на старте тура). */
function enqueueSectionCutJobs(on) {
  const meshes = collectSectionMeshes();
  const chunk = 12;
  for (let i = 0; i < meshes.length; i += chunk) {
    const slice = meshes.slice(i, i + chunk);
    enqueueTourBoot(() => {
      for (const obj of slice) applySectionCutToMesh(obj, on);
    });
  }
}

/** Стекло проёма не должно становиться сплошным щитом в карте солнца. */
function isRoofGlass(mesh) {
  if (!mesh?.isMesh) return false;
  if (mesh.userData?._glassBasic) return true;
  const src = mesh.userData?._roofVisMat || mesh.material;
  const mats = Array.isArray(src) ? src : [src];
  return mats.some((m) => m?.transparent && (m.opacity ?? 1) < 0.45);
}

/** Крыша снята с картинки, но меш всё ещё кидает солнечную тень. */
function setRoofShadowOnly(mesh, on) {
  if (!mesh?.isMesh) return;
  if (on) {
    if (mesh.userData._roofCastBak === undefined) mesh.userData._roofCastBak = mesh.castShadow;
    if (!mesh.userData._roofVisMat) {
      mesh.userData._roofVisMat = mesh.material;
      const hide = (m) => {
        const c = m.clone();
        c.colorWrite = false;
        c.depthWrite = false;
        c.transparent = false;
        c.opacity = 1;
        return c;
      };
      const src = mesh.material;
      mesh.userData._roofShadowMat = Array.isArray(src) ? src.map(hide) : hide(src);
    }
    mesh.material = mesh.userData._roofShadowMat;
    mesh.visible = true;
    mesh.castShadow = true;
    mesh.userData._roofShadowOnly = true;
  } else if (mesh.userData._roofShadowOnly) {
    if (mesh.userData._roofVisMat) mesh.material = mesh.userData._roofVisMat;
    if (mesh.userData._roofCastBak !== undefined) {
      mesh.castShadow = mesh.userData._roofCastBak;
      delete mesh.userData._roofCastBak;
    }
    mesh.userData._roofShadowOnly = false;
  }
}

function setRoofMeshesVisible(on) {
  const canopyOn = !canopyToggle || canopyToggle.checked;
  scene.traverse((obj) => {
    if (!obj.userData || !obj.userData.roof) return;
    const show = on && (!obj.userData.canopy || canopyOn);
    if (!obj.isMesh) {
      obj.visible = true;
      return;
    }
    // Дверь и стекло прячутся вместе с крышей, но не остаются в карте солнца:
    // иначе проём — сплошная тень и рисунка рам на полу нет.
    if (obj.userData.finish === "door" || isRoofGlass(obj)) {
      setRoofShadowOnly(obj, false);
      obj.castShadow = false;
      obj.visible = show;
      return;
    }
    if (show) {
      setRoofShadowOnly(obj, false);
      obj.visible = true;
    } else {
      setRoofShadowOnly(obj, true);
    }
  });
  tourHitTargetsLive = null;
  if (renderer?.shadowMap) renderer.shadowMap.needsUpdate = true;
}

function showRoofs(on) {
  setRoofMeshesVisible(on);
  applySectionCut(!on);
}

/**
 * Стены — светло-бежевый всегда (и со снятой крышей / в правке).
 * Плитка пола + скрытая подложка — только при включённой крыше; иначе подложка.
 */
function refreshInteriorSurfaces() {
  const roofOn = !!(roofToggle && roofToggle.checked);
  if (facadeSelect) applyFacadeStyle(scene, facadeSelect.value);
  // Оси плана в world XZ — плитка параллельна стенам, не кадастровому северу.
  const u = planDeltaToWorld(1, 0);
  const v = planDeltaToWorld(0, 1);
  syncInteriorSurfaces(scene, {
    wallsBeige: true,
    floorTiles: roofOn,
    planU: [u.x, u.z],
    planV: [v.x, v.z],
  });
  // После смены Roof-d и т.п. панели снова могут попасть в ROOM_LIT_LAYER.
  sealExteriorFromRoomLights();
}

function showCanopies(on) {
  const roofOn = !roofToggle || roofToggle.checked;
  scene.traverse((obj) => {
    if (!obj.userData || !obj.userData.canopy) return;
    const show = on && (!obj.userData.roof || roofOn);
    if (obj.isMesh && obj.userData.roof && obj.userData.finish !== "door") {
      if (show) {
        setRoofShadowOnly(obj, false);
        obj.visible = true;
      } else {
        setRoofShadowOnly(obj, true);
      }
      return;
    }
    // Стойки/машины — только «Навес». Кровля навеса без картинки всё равно в тени.
    obj.visible = show;
  });
  if (renderer?.shadowMap) renderer.shadowMap.needsUpdate = true;
}

const VIEW_KEY = "house-light-view";
const facadeSelect = document.getElementById("facade-style");
const facadeList = document.getElementById("facade-style-list");
const facadeCards = new Map();

function splitFacadeName(name) {
  const parts = String(name || "").split(" · ");
  if (parts.length >= 2) return { line1: parts[0], line2: parts.slice(1).join(" · ") };
  return { line1: name || "", line2: "" };
}

function syncFacadeCards() {
  const id = facadeSelect.value;
  for (const [cardId, card] of facadeCards) {
    card.classList.toggle("active", cardId === id);
    card.setAttribute("aria-selected", cardId === id ? "true" : "false");
  }
}

for (const choice of FACADE_CHOICES) {
  const opt = document.createElement("option");
  opt.value = choice.id;
  opt.textContent = choice.name;
  facadeSelect.appendChild(opt);

  const card = document.createElement("button");
  card.type = "button";
  card.className = "facade-card";
  card.role = "option";
  card.dataset.id = choice.id;
  card.title = choice.name;

  const { line1, line2 } = splitFacadeName(choice.name);
  const hearts = choice.likes ? `<span class="hearts">${"♥".repeat(choice.likes)}</span>` : "";
  // Лайкнутые каталога — исходные фото; нумерованные — рендер 3.1c с юга.
  const catalogThumb = choice.thumb || "";
  const modelThumb = `style-thumbs/${encodeURIComponent(choice.id)}.jpg`;
  let thumb;
  if (choice.id === "model") {
    thumb = document.createElement("span");
    thumb.className = "thumb empty";
    thumb.setAttribute("aria-hidden", "true");
    thumb.textContent = "—";
  } else {
    thumb = document.createElement("img");
    thumb.className = "thumb";
    thumb.loading = "lazy";
    thumb.decoding = "async";
    thumb.alt = "";
    thumb.src = catalogThumb || `${modelThumb}?v=3`;
    thumb.addEventListener("error", () => {
      const empty = document.createElement("span");
      empty.className = "thumb empty";
      empty.setAttribute("aria-hidden", "true");
      empty.textContent = choice.id;
      thumb.replaceWith(empty);
    });
  }
  const meta = document.createElement("span");
  meta.className = "meta";
  meta.innerHTML = `<span class="line1">${line1}${hearts ? ` ${hearts}` : ""}</span>${
    line2 ? `<span class="line2">${line2}</span>` : ""
  }`;
  card.append(thumb, meta);
  card.addEventListener("click", () => {
    if (facadeSelect.value === choice.id) return;
    facadeSelect.value = choice.id;
    facadeSelect.dispatchEvent(new Event("change"));
  });
  facadeList.appendChild(card);
  facadeCards.set(choice.id, card);
}
const VARIANT_IDS = ["v2", "d2", "vb", "vc", "vd1", "vd3", "vd4", "vd6", "v31", "v31a", "v31b", "v31c", "v31d", "topo3"];
const VARIANT_BUTTON = {
  v2: "var-v2",
  d2: "var-d2",
  vb: "var-b",
  vc: "var-c",
  vd1: "var-vd1",
  vd3: "var-vd3",
  vd4: "var-vd4",
  vd6: "var-vd6",
  v31: "var-v31",
  v31a: "var-v31a",
  v31b: "var-v31b",
  v31c: "var-v31c",
  v31d: "var-v31d",
  topo3: "var-topo3",
};
const allowedVariants = Array.isArray(window.__houseAllowedVariants) && window.__houseAllowedVariants.length
  ? window.__houseAllowedVariants.filter((id) => VARIANT_IDS.includes(id))
  : null;
if (allowedVariants) {
  for (const id of VARIANT_IDS) {
    const button = document.getElementById(VARIANT_BUTTON[id]);
    if (button) button.hidden = !allowedVariants.includes(id);
  }
}
let viewVariant = "v2";
let pendingVariant = allowedVariants ? allowedVariants[0] : "v2";
const BLURB_2 = "Вариант A. Терраса и гостиная на юг, вход на север, детские на восток. Потолок 3,5 м. Жёлтые окна от 0,80 м, белые панорамные от 0,10 м. Крыша над крыльцом как над террасой.";
const BLURB_D2 = "Вариант A2. Тот же дом: крыша над террасой и крыльцом — скатная трапеция с прямым передним краем. Средние столбы террасы и крыльца одной высоты с соседними.";
const BLURB_B = "Вариант Б. Терраса и мастер-спальня на юг, вход на север. Крыльцо-веранда 6,7 × 2 м, двускатный козырёк на всю ширину.";
const BLURB_C = "Вариант В. Тот же дом отзеркален, вход на запад к гаражу. Отмостка и плитка ведут от ворот к крыльцу.";
const BLURB_VD1 = "Вариант Д1. Детская на север, мастер-спальня на юг, вход с запада. Дом на 1 м ближе к воротам, навес 6,3×7,3 м. До северного забора 4 м. Потолок 3,2 м до перекрытия.";
const BLURB_VD3 = "Вариант Д3. Тот же контур, что у Д1, с другой нарезкой восточного крыла: два гардероба и спальня на север, мастер-ванная у холла, гардероб и мастер-спальня на юг. Контур дома, терраса и крыша как у Д1.";
const BLURB_VD4 = "Вариант Д4. Тот же контур, терраса и навес, что у Д3. Запад: тамбур, постирочная и кабинет. Север: спальня-1. Восток: один мастер-блок и спальня-2.";
const BLURB_VD6 = "Вариант Д6. Конёк восток-запад от края навеса до края крыши. Конёк юг-север врезается в него ендовами, не сплющивается.";
const BLURB_V31A = "Вариант 3.1a. Как 3.1 с прямоугольным парковочным навесом; въезд с севера по линии западной стены (ворота 4 м, откат на запад; калитка справа).";
const BLURB_V31 = "Вариант 3.1. Дом с плана агентства: двускатный навес у ворот на западе (без фронтона, низ обшит деревом), L-контур, двускатные крыши 20 см. Жёлтые окна обычные, голубые — панорамные.";
const BLURB_V31B = "Вариант 3.1b. Вальмовая крыша без фронтонов; северное крыльцо с навесом на колоннах и свесом как у 3.1. Въезд с севера по линии западной стены (ворота 4 м, откат на запад; калитка справа). Жёлтые окна обычные, голубые — панорамные.";
const BLURB_V31C = "Вариант 3.1c. Тот же дом, что 3.1d (П-крыша, свес 0,80 м, второй свет, подложка), без мебели, машин и внутренностей котельной.";
const BLURB_V31D = "Вариант 3.1d. План обновлён: вальмовая крыша под габарит; навес на западе; крыльцо с колоннами; терраса у гостиной; мебель, машины и топочная внутри.";
const BLURB_TOPO3 = "Топочная Вариант 3.1. Комната 3,50×1,98×2,70 м: газ, электрокотёл, термоаккумулятор со змеевиком, ТТ, гребёнка/смеситель, лапамойка, топливо, щиты и трубы. Жёлтым подсвечены фронты ≥1 м перед котлами. Крутите вид мышью; Сбоку/Сверху — ракурсы.";

let tourActive = false;
let tourFurniturePlace = null;
const tourFurnBatch = createTourStaticBatch(THREE);
/** Клик «Экскурсия»: бар → склейка по кадрам → startTour. Не merge на влёте. */
let tourMergeJob = null;
/** Пока крутим мышь — не печь shadow map (иначе рывки на боковом повороте). */
let tourLookBurstUntil = 0;
/** EDT после посадки — не в rAF (иначе longtask = «дом пропал»). */
let tourNavApplyScheduled = false;
let tourUiPause = false; // каталог открыт — не крутить взгляд и не стопать экскурсию
let furnitureCatalogApi = null;
let characterCatalogApi = null;

/** Экскурсия: FOV. Больше ° = шире кадр. − сужает, = расширяет.
 * Старт всегда TOUR_FOV_DEFAULT (не из localStorage — иначе после «−» залипает 28°). */
const TOUR_FOV_ORBIT = 66;
const TOUR_FOV_DEFAULT = 66;
const TOUR_FOV_MIN = 28;
const TOUR_FOV_MAX = 95;
const TOUR_FOV_STEP = 3;
let tourFov = TOUR_FOV_DEFAULT;
try {
  // сбросить старые ключи, чтобы больше не подтягивали 28°
  for (const k of [
    "house-light-tour-fov",
    "house-light-tour-fov-v2",
    "house-light-tour-fov-v3",
    "house-light-tour-fov-v4",
  ]) localStorage.removeItem(k);
} catch {
  /* ignore */
}

const tourHud = document.getElementById("tour-hud");
let tourFpsEMA = 60;
let tourFpsLast = performance.now();
let tourHudNote = "";
let tourHudNoteUntil = 0;

function showTourHudNote(text, ms = 2600) {
  tourHudNote = text;
  tourHudNoteUntil = performance.now() + ms;
  if (tourHud && tourActive) {
    tourHud.hidden = false;
    tourHud.textContent = text;
  }
}

function applyCameraFov(fov) {
  camera.fov = fov;
  camera.updateProjectionMatrix();
}

function syncTourHud(dt = 0.016) {
  if (!tourHud) return;
  if (!tourActive) {
    tourHud.hidden = true;
    return;
  }
  const inst = dt > 1e-4 ? (1 / dt) : 60;
  tourFpsEMA = tourFpsEMA * 0.9 + inst * 0.1;
  tourHud.hidden = false;
  tourHud.textContent = performance.now() < tourHudNoteUntil && tourHudNote
    ? tourHudNote
    : `FOV ${Math.round(camera.fov)}° · ${Math.round(tourFpsEMA)} FPS`;
}

function nudgeTourFov(widen) {
  // widen>0 → шире (больше FOV), widen<0 → уже
  tourFov = Math.min(
    TOUR_FOV_MAX,
    Math.max(TOUR_FOV_MIN, tourFov + widen * TOUR_FOV_STEP),
  );
  applyCameraFov(tourFov);
  syncTourHud(0.016);
}

function roundView(n) {
  return Math.round(n * 100) / 100;
}

function camToken() {
  return [camera.position.x, camera.position.y, camera.position.z, controls.target.x, controls.target.y, controls.target.z]
    .map((n) => roundView(n).toFixed(2))
    .join(",");
}

function scaleToken() {
  return roundView(camera.position.distanceTo(controls.target)).toFixed(2);
}

function parseCam(raw) {
  if (!raw) return null;
  const parts = raw.split(",").map((part) => Number(part.trim()));
  if (parts.length !== 6 || parts.some((n) => !Number.isFinite(n) || Math.abs(n) > 1000)) return null;
  return parts;
}

function applyCamQuery(cam, scale) {
  const target = new THREE.Vector3(cam[3], cam[4], cam[5]);
  const pos = new THREE.Vector3(cam[0], cam[1], cam[2]);
  const offset = pos.clone().sub(target);
  if (offset.lengthSq() < 1e-6) {
    offset.set(14.55, 9.5, -17.49);
    controls.target.copy(target);
    camera.position.copy(target).add(offset);
  } else if (Number.isFinite(scale) && scale >= 0.3 && scale <= 400) {
    offset.setLength(scale);
    controls.target.copy(target);
    camera.position.copy(target).add(offset);
  } else {
    // Точные координаты из URL — без пересчёта длины.
    controls.target.copy(target);
    camera.position.copy(pos);
  }
  controls.update();
}

/** Ссылка на точную позу экскурсии: ?tour=1&pose=e,n,eye,yawDeg,pitchDeg,speed&fov=&date=&time=&style=
 * Открытие такой ссылки сразу стартует экскурсию с этой позы (без влёта с орбиты). */
let tourPoseFromUrl = null;

function parseTourPoseQuery(params) {
  if (params.get("tour") !== "1") return null;
  const parts = String(params.get("pose") || "").split(",").map((part) => Number(part.trim()));
  if (parts.length < 5 || parts.length > 6 || parts.some((n) => !Number.isFinite(n) || Math.abs(n) > 1000)) return null;
  const [east, north, eye, yawDeg, pitchDeg, speedRaw] = parts;
  if (eye < 0.2 || eye > 120 || yawDeg < -720 || yawDeg > 720 || pitchDeg < -89 || pitchDeg > 89) return null;
  const pose = {
    east,
    north,
    eye,
    yaw: yawDeg * Math.PI / 180,
    pitch: pitchDeg * Math.PI / 180,
  };
  const speed = Math.round(Number(speedRaw));
  if (speed >= 1 && speed <= 9) pose.speed = speed;
  const fov = Number(params.get("fov"));
  if (Number.isFinite(fov) && fov >= 20 && fov <= 120) pose.fov = fov;
  // Точное время экскурсии — из time=HH:MM как есть (слайдер округляет до 10 мин).
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(String(params.get("time") || "").trim());
  if (timeMatch) {
    const total = Number(timeMatch[1]) * 60 + Number(timeMatch[2]);
    if (total >= 0 && total <= 1440) pose.clockMin = total;
  }
  return pose;
}

function tourShareUrl() {
  const tour = activeTour();
  const pose = tour && typeof tour.getPose === "function"
    ? tour.getPose()
    : {
      east: camera.position.x,
      north: camera.position.z,
      eye: camera.position.y,
      yaw: Math.atan2(controls.target.x - camera.position.x, controls.target.z - camera.position.z),
      pitch: 0,
      speed: tourSpeed,
    };
  const deg = (rad) => Math.round(rad * 180 / Math.PI * 100) / 100;
  const poseToken = [
    pose.east.toFixed(3),
    pose.north.toFixed(3),
    pose.eye.toFixed(3),
    deg(pose.yaw).toFixed(2),
    deg(pose.pitch).toFixed(2),
    String(Math.round(pose.speed) || tourSpeed || 5),
  ].join(",");
  const url = new URL(location.pathname, location.href);
  url.search = "";
  url.hash = "";
  const token = VARIANT_SHARE_TOKEN[viewVariant];
  if (token) url.searchParams.set("variants", token);
  url.searchParams.set("tour", "1");
  url.searchParams.set("pose", poseToken);
  url.searchParams.set("fov", String(Math.round(camera.fov)));
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value || "")) url.searchParams.set("date", dateInput.value);
  // Время экскурсии идёт (×30) — снимок момента нажатия, с точностью до минуты.
  const clock = tourClockMin != null ? tourClockMin : minutesFromTimeInput();
  const totalMin = ((Math.floor(clock) % 1440) + 1440) % 1440;
  url.searchParams.set("time", `${String(Math.floor(totalMin / 60)).padStart(2, "0")}:${String(totalMin % 60).padStart(2, "0")}`);
  const styleId = currentFacadeStyleId();
  if (styleId) url.searchParams.set("style", styleId);
  return url.href;
}

/** Ссылка на сцену осмотра/редактирования: та же камера (позиция + цель),
 * крыша как сейчас (в редактировании снята), вариант, стиль, дата и время. */
function viewShareUrl() {
  const url = new URL(location.pathname, location.href);
  url.search = "";
  url.hash = "";
  const token = VARIANT_SHARE_TOKEN[viewVariant];
  if (token) url.searchParams.set("variants", token);
  url.searchParams.set("mode", canEditFurniture() ? "edit" : "view");
  // Явно 0/1, чтобы чужая сохранённая крыша/навес не подменили сцену.
  url.searchParams.set("roof", roofToggle.checked ? "1" : "0");
  if (canopyToggle) url.searchParams.set("canopy", canopyToggle.checked ? "1" : "0");
  url.searchParams.set("cam", camToken());
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value || "")) url.searchParams.set("date", dateInput.value);
  url.searchParams.set("time", timeToken());
  const styleId = currentFacadeStyleId();
  if (styleId) url.searchParams.set("style", styleId);
  return url.href;
}

async function copyViewSceneLink() {
  if (tourActive) return;
  const href = viewShareUrl();
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(href);
      setTourFurnHint("Ссылка на сцену скопирована · L — ещё раз", "idle");
      window.setTimeout(() => { if (!tourActive && tourFurniturePlace) tourFurniturePlace.tick(0); }, 2600);
    } else {
      throw new Error("clipboard");
    }
  } catch {
    window.prompt("Ссылка на сцену", href);
  }
  return href;
}

async function copyTourPoseLink() {
  if (!tourActive) return;
  // Снимок синхронно: экскурсия и её часы продолжают идти, пока ждём clipboard.
  const href = tourShareUrl();
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(href);
      showTourHudNote("Ссылка на позу скопирована · L — ещё раз");
    } else {
      throw new Error("clipboard");
    }
  } catch {
    showTourHudNote("Не удалось скопировать — ссылка в окне", 4000);
    window.prompt("Ссылка на позу экскурсии", href);
  }
  return href;
}

function timeToken() {
  const minutes = Number(timeInput.value);
  if (minutes >= 1440) return "24:00";
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function parseTime(raw) {
  if (!raw) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 24 || minute > 59) return null;
  if (hour === 24 && minute !== 0) return null;
  const total = Math.min(1440, Math.max(0, Math.round((hour * 60 + minute) / 10) * 10));
  return total;
}

const VARIANT_SHARE_TOKEN = {
  v2: "a",
  d2: "a2",
  vb: "b",
  vc: "c",
  vd1: "d1",
  vd3: "d3",
  vd4: "d4",
  vd6: "d6",
  v31: "v31",
  v31a: "v31a",
  v31b: "v31b",
  v31c: "v31c",
  v31d: "v31d",
  topo3: "topo3",
};

function compactVariantsQuery(raw) {
  if (!raw) return "";
  const tokenToId = {
    a: "v2", v2: "v2", a2: "d2",
    b: "vb", vb: "vb", c: "vc", vc: "vc",
    d1: "vd1", vd1: "vd1",
    d3: "vd3", vd3: "vd3",
    d4: "vd4", vd4: "vd4",
    d6: "vd6", vd6: "vd6",
    v31: "v31", "3.1": "v31",
    v31a: "v31a", "3.1a": "v31a",
    v31b: "v31b", "3.1b": "v31b",
    v31c: "v31c", "3.1c": "v31c",
    v31d: "v31d", "3.1d": "v31d",
    topo3: "topo3", t3: "topo3",
  };
  const seen = Object.create(null);
  const tokens = [];
  String(raw).replace(/^\[|\]$/g, "").split(/[,;\s]+/).forEach((part) => {
    const token = part.trim().toLowerCase().replace(/^["']|["']$/g, "");
    const id = tokenToId[token];
    if (!id || seen[id] || !VARIANT_SHARE_TOKEN[id]) return;
    seen[id] = true;
    tokens.push(VARIANT_SHARE_TOKEN[id]);
  });
  return tokens.join(",");
}

function parseRoofQuery(raw) {
  if (raw == null || raw === "") return null;
  const v = String(raw).trim().toLowerCase();
  if (v === "0" || v === "off" || v === "false" || v === "no") return false;
  if (v === "1" || v === "on" || v === "true" || v === "yes") return true;
  return null;
}

const STYLE_KEY = "house-light-facade-style";

function currentFacadeStyleId() {
  const id = facadeSelect?.value;
  return id && id !== "model" ? id : "";
}

function persistFacadeStyle(id = currentFacadeStyleId()) {
  if (!id) return;
  try {
    localStorage.setItem(STYLE_KEY, id);
  } catch {
    /* ignore */
  }
}

function writeViewQuery() {
  if (tourActive) return;
  const params = new URLSearchParams(location.search);
  const variants = compactVariantsQuery(params.get("variants"));
  const nextParams = new URLSearchParams();
  if (variants) nextParams.set("variants", variants);
  // без крыши / навеса — явно в ссылке, чтобы открытие всегда было «как отправили»
  if (!roofToggle.checked) nextParams.set("roof", "0");
  if (canopyToggle && !canopyToggle.checked) nextParams.set("canopy", "0");
  // style в URL только при копировании ссылки — не пишем при обычном saveView
  const query = nextParams.toString();
  const next = location.pathname + (query ? `?${query}` : "") + (location.hash === "#styles" ? location.hash : "");
  const now = location.pathname + location.search + location.hash;
  if (next !== now) history.replaceState(history.state, "", next);
}

function saveView() {
  const styleId = currentFacadeStyleId();
  // в экскурсии камеру не пишем, но отделку — всегда (иначе рефрш сбрасывает стиль)
  if (tourActive) {
    persistFacadeStyle(styleId);
    return;
  }
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify({
      px: camera.position.x,
      py: camera.position.y,
      pz: camera.position.z,
      tx: controls.target.x,
      ty: controls.target.y,
      tz: controls.target.z,
      roof: roofToggle.checked,
      canopy: canopyToggle ? canopyToggle.checked : true,
      variant: viewVariant,
      date: dateInput.value,
      minutes: Number(timeInput.value),
      timePlay: editTimeRunning,
      style: styleId || facadeSelect.value,
    }));
    persistFacadeStyle(styleId || facadeSelect.value);
  } catch {
    // браузер может запретить localStorage
  }
  writeViewQuery();
}

let cameraLockedByUrl = false;

function loadView() {
  const params = new URLSearchParams(location.search);
  // cam/style/roof из URL важнее localStorage и перезаписывают его.
  const queryStyle = params.get("style");
  const queryCam = parseCam(params.get("cam"));
  const queryScale = Number(params.get("scale"));
  const queryDate = params.get("date");
  const queryMinutes = parseTime(params.get("time"));
  tourPoseFromUrl = parseTourPoseQuery(params);
  let cameraOk = false;
  let styleFromStore = "";
  try {
    const saved = JSON.parse(localStorage.getItem(VIEW_KEY) || "null");
    if (saved) {
      const nums = [saved.px, saved.py, saved.pz, saved.tx, saved.ty, saved.tz];
      const known = VARIANT_IDS.includes(saved.variant);
      const variantOk = known && (!allowedVariants || allowedVariants.includes(saved.variant));
      cameraOk = variantOk && nums.every((n) => Number.isFinite(n));
      if (variantOk) pendingVariant = saved.variant;
      // Камеру из localStorage ставим только если в URL нет cam.
      if (cameraOk && !queryCam) {
        camera.position.set(saved.px, saved.py, saved.pz);
        controls.target.set(saved.tx, saved.ty, saved.tz);
        controls.update();
      }
      if (typeof saved.roof === "boolean") {
        roofToggle.checked = saved.roof;
        showRoofs(saved.roof);
      }
      if (canopyToggle && typeof saved.canopy === "boolean") {
        canopyToggle.checked = saved.canopy;
        showCanopies(saved.canopy);
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(saved.date)) dateInput.value = saved.date;
      if (Number.isFinite(saved.minutes)) {
        timeInput.value = String(Math.min(1440, Math.max(0, saved.minutes)));
      }
      if (saved.timePlay) {
        try { localStorage.setItem(TIME_PLAY_KEY, "1"); } catch { /* ignore */ }
      }
      if (saved.style && FACADE_CHOICES.some((s) => s.id === saved.style)) styleFromStore = saved.style;
    }
  } catch {
    // битая запись не мешает обычному виду
  }
  if (!styleFromStore) {
    try {
      const styleOnly = localStorage.getItem(STYLE_KEY);
      if (styleOnly && FACADE_CHOICES.some((s) => s.id === styleOnly)) styleFromStore = styleOnly;
    } catch {
      /* ignore */
    }
  }
  // roof=0|1 / canopy=0|1 в URL важнее localStorage
  const queryRoof = parseRoofQuery(params.get("roof"));
  if (queryRoof != null) {
    roofToggle.checked = queryRoof;
    showRoofs(queryRoof);
  }
  const queryCanopy = parseRoofQuery(params.get("canopy"));
  if (canopyToggle && queryCanopy != null) {
    canopyToggle.checked = queryCanopy;
    showCanopies(queryCanopy);
  }
  if (queryStyle && FACADE_CHOICES.some((s) => s.id === queryStyle)) facadeSelect.value = queryStyle;
  else if (styleFromStore) facadeSelect.value = styleFromStore;
  if (/^\d{4}-\d{2}-\d{2}$/.test(queryDate || "")) dateInput.value = queryDate;
  if (queryMinutes != null) timeInput.value = String(queryMinutes);
  if (queryCam) {
    applyCamQuery(queryCam, queryScale);
    cameraLockedByUrl = true;
    // URL-ракурс сразу пишем в localStorage, чтобы не откатывался к старому виду.
    try {
      const prev = JSON.parse(localStorage.getItem(VIEW_KEY) || "{}") || {};
      localStorage.setItem(VIEW_KEY, JSON.stringify({
        ...prev,
        px: camera.position.x,
        py: camera.position.y,
        pz: camera.position.z,
        tx: controls.target.x,
        ty: controls.target.y,
        tz: controls.target.z,
        roof: roofToggle.checked,
        canopy: canopyToggle ? canopyToggle.checked : true,
        variant: pendingVariant,
        date: dateInput.value,
        minutes: Number(timeInput.value),
        style: facadeSelect.value,
      }));
    } catch {
      // браузер может запретить localStorage
    }
    return true;
  }
  return cameraOk;
}

const restoredCamera = loadView();
if (!facadeSelect.value || facadeSelect.value === "model" || !FACADE_CHOICES.some((s) => s.id === facadeSelect.value)) {
  facadeSelect.value = FACADE_CHOICES[0]?.id || "nordic-white";
}
persistFacadeStyle();
syncFacadeCards();
refreshInteriorSurfaces();
facadeSelect.addEventListener("change", () => {
  syncFacadeCards();
  refreshInteriorSurfaces();
  persistFacadeStyle();
  saveView();
});

let saveTimer = 0;
const noteFurnControl = () => tourFurniturePlace?.noteControlActivity?.();
controls.addEventListener("start", () => {
  noteFurnControl();
  if (!_bootPictureHeld) _bootUserOrbited = true;
});
controls.addEventListener("change", () => {
  noteFurnControl();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveView, 200);
});
controls.addEventListener("end", () => {
  clearTimeout(saveTimer);
  saveView();
});
window.addEventListener("beforeunload", () => {
  clearTimeout(saveTimer);
  saveView();
});

roofToggle.addEventListener("change", () => {
  if (tourActive && !roofToggle.checked) stopTour(true);
  // Срез стен нужен clipping; на lite включаем только когда крышу сняли.
  if (IS_LITE) renderer.localClippingEnabled = !roofToggle.checked;
  showRoofs(roofToggle.checked);
  refreshInteriorSurfaces();
  syncInteriorLights(true);
  renderer.shadowMap.needsUpdate = true;
  if (tourFurniturePlace) tourFurniturePlace.tick(0);
  syncFurnitureOrbitLock();
  saveView();
  syncTourButton();
  // Мебель здесь не переспавниваем: крыша — только видимость (showRoofs).
  // onVariantChange (полный loadVariant со сносом placed) — для смены варианта.
});
canopyToggle?.addEventListener("change", () => {
  showCanopies(canopyToggle.checked);
  renderer.shadowMap.needsUpdate = true;
  saveView();
});

const blurb = document.getElementById("blurb");

function focusPoint(id) {
  // Д2 стоит в другом месте плана, чем дом А. Крутить нужно вокруг него, а не вокруг пустой точки.
  if (id === "topo3") return topoBuilt.focus.clone();
  if (id === "v31" || id === "v31a" || id === "v31b" || id === "v31c" || id === "v31d") return new THREE.Vector3(2.76, 1.5, 2.40);
  if (id === "vd1" || id === "vd3" || id === "vd4" || id === "vd6") return new THREE.Vector3(3.56, 1.5, -0.94);
  return new THREE.Vector3(-3.69, 1.5, -3.45);
}

function retargetKeepOffset(id) {
  const focus = focusPoint(id);
  const offset = new THREE.Vector3().subVectors(camera.position, controls.target);
  controls.target.copy(focus);
  camera.position.copy(focus).add(offset);
  // Смена варианта не должна уводить осмотр под диск: иначе кадр «только лёд»,
  // пока камера не вынырнет, а _diskVisSaved конфликтует с visible групп.
  if (diskWorldSide === "above" && camera.position.y < GROUND_DISK_Y + 1.2) {
    camera.position.y = Math.max(focus.y + 4, GROUND_DISK_Y + 6);
  }
  controls.update();
  saveView();
}

function placeCamera(id, kind) {
  const focus = focusPoint(id);
  let offset;
  if (id === "topo3" || viewVariant === "topo3") {
    const rigs = topoCameraRigs(focus);
    const rig = kind === "top" ? rigs.top : rigs.iso;
    controls.target.copy(rig.target);
    camera.position.copy(rig.pos);
    controls.update();
    saveView();
    return;
  }
  offset = kind === "top"
    ? new THREE.Vector3(0, 53.5, 0.31)
    : new THREE.Vector3(14.55, 9.5, -17.49);
  controls.target.copy(focus);
  camera.position.copy(focus).add(offset);
  controls.update();
  saveView();
}

greenhouseGroup.visible = false;
// Старые якоря сбрасываем, но #styles оставляем — по этой ссылке снова открывается каталог.
if (location.hash && location.hash !== "#styles") {
  history.replaceState(null, "", location.pathname + location.search);
}

let _bootVariantSettled = false;

async function setVariant(id) {
  let next = id === "vb" || id === "vc" || id === "d2" || id === "vd1" || id === "vd3" || id === "vd4" || id === "vd6" || id === "v31" || id === "v31a" || id === "v31b" || id === "v31c" || id === "v31d" || id === "topo3" ? id : "v2";
  if (allowedVariants && !allowedVariants.includes(next)) {
    if (allowedVariants.includes(viewVariant)) return false;
    next = allowedVariants[0];
  }
  if (tourActive) stopTour(false);
  const needsHeavy = HEAVY_VARIANT_IDS.has(next) && !heavyBuilt[next];
  const needsLiteDefer = IS_LITE && LITE_DEFER_IDS.has(next) && !liteDeferredBuilt[next];
  const needsBuild = needsHeavy || needsLiteDefer;
  const switching = next !== viewVariant;
  const showBusy = switching || needsBuild || !_bootVariantSettled;
  // Полноэкранный слой только пока дом ещё без готовых шейдеров.
  // После этого картинка видна, её можно крутить, дальше нижний бар.
  if (showBusy) {
    const label = VARIANT_BUSY_LABEL[next] || next;
    _bootPictureHeld = true;
    showSceneBusy(
      needsBuild ? `Сборка варианта ${label}…` : (!_bootVariantSettled ? "Загрузка сцены…" : "Переключение варианта…"),
      needsBuild ? 0.12 : 0.35,
      { block: true },
    );
    await yieldFrames(2);
  }
  try {
    await ensureLiteDeferredVariant(next);
    await ensureHeavyVariant(next);
    viewVariant = next;
    const topo = viewVariant === "topo3";
    const eastHouse = viewVariant === "vd1" || viewVariant === "vd3" || viewVariant === "vd4" || viewVariant === "vd6" || viewVariant === "v31" || viewVariant === "v31a" || viewVariant === "v31b" || viewVariant === "v31c" || viewVariant === "v31d";
    setAboveRootVisible(sharedGroup, !topo);
    setAboveRootVisible(ground, !topo);
    setAboveRootVisible(groundEdge, !topo);
    setAboveRootVisible(northDriveGroup, !topo && !eastHouse);
    setAboveRootVisible(variant2Group, !topo && !eastHouse);
    if (v2House) v2House.visible = viewVariant === "v2";
    if (v2HouseD2) v2HouseD2.visible = viewVariant === "d2";
    if (roofDims) roofDims.visible = !topo && (viewVariant === "v2" || viewVariant === "d2");
    setAboveRootVisible(variantBGroup, viewVariant === "vb");
    setAboveRootVisible(variantCGroup, viewVariant === "vc");
    setAboveRootVisible(variantD2Group, viewVariant === "vd1");
    setAboveRootVisible(variantD3Group, viewVariant === "vd3");
    setAboveRootVisible(variantD4Group, viewVariant === "vd4");
    setAboveRootVisible(variantD6Group, viewVariant === "vd6");
    setAboveRootVisible(variant31Group, viewVariant === "v31");
    setAboveRootVisible(variant31aGroup, viewVariant === "v31a");
    setAboveRootVisible(variant31bGroup, viewVariant === "v31b");
    setAboveRootVisible(variant31cGroup, viewVariant === "v31c");
    setAboveRootVisible(variant31dGroup, viewVariant === "v31d");
    setAboveRootVisible(topochnayaGroup, topo);
    syncTopoStandaloneLights();
    for (const g of visibleTopGroups()) pruneTinyShadowCasters(g);
    syncHiddenVariantMatrixFreeze();
    renderer.setClearColor(topo ? 0x1c2228 : 0xd5e2ef);
    if (topo) {
      roofToggle.checked = false;
      showRoofs(false);
    }
    blurb.textContent = viewVariant === "vb" ? BLURB_B
      : viewVariant === "vc" ? BLURB_C
        : viewVariant === "d2" ? BLURB_D2
          : viewVariant === "vd1" ? BLURB_VD1
            : viewVariant === "vd3" ? BLURB_VD3
              : viewVariant === "vd4" ? BLURB_VD4
                : viewVariant === "vd6" ? BLURB_VD6
                  : viewVariant === "v31" ? BLURB_V31
                    : viewVariant === "v31a" ? BLURB_V31A
                      : viewVariant === "v31b" ? BLURB_V31B
                      : viewVariant === "v31c" ? BLURB_V31C
                      : viewVariant === "v31d" ? BLURB_V31D
                        : viewVariant === "topo3" ? BLURB_TOPO3
                : BLURB_2;
    document.getElementById("var-v2").classList.toggle("active", viewVariant === "v2");
    document.getElementById("var-d2").classList.toggle("active", viewVariant === "d2");
    document.getElementById("var-b").classList.toggle("active", viewVariant === "vb");
    document.getElementById("var-c").classList.toggle("active", viewVariant === "vc");
    document.getElementById("var-vd1").classList.toggle("active", viewVariant === "vd1");
    document.getElementById("var-vd3").classList.toggle("active", viewVariant === "vd3");
    document.getElementById("var-vd4").classList.toggle("active", viewVariant === "vd4");
    document.getElementById("var-vd6").classList.toggle("active", viewVariant === "vd6");
    const v31Btn = document.getElementById("var-v31");
    if (v31Btn) v31Btn.classList.toggle("active", viewVariant === "v31");
    const v31aBtn = document.getElementById("var-v31a");
    if (v31aBtn) v31aBtn.classList.toggle("active", viewVariant === "v31a");
    const v31bBtn = document.getElementById("var-v31b");
    if (v31bBtn) v31bBtn.classList.toggle("active", viewVariant === "v31b");
    const v31cBtn = document.getElementById("var-v31c");
    if (v31cBtn) v31cBtn.classList.toggle("active", viewVariant === "v31c");
    const v31dBtn = document.getElementById("var-v31d");
    if (v31dBtn) v31dBtn.classList.toggle("active", viewVariant === "v31d");
    const topoBtn = document.getElementById("var-topo3");
    if (topoBtn) topoBtn.classList.toggle("active", viewVariant === "topo3");
    showRoofs(roofToggle.checked);
    if (showBusy) updateSceneBusy("Свет…", 0.85);
    armDaylightForVariant();
    sealExteriorFromRoomLights();
    applyRoomLitReceivers(tourFurnitureBucket);
    // Осмотр и экскурсия: один и тот же набор оконных Spot.
    syncInteriorLights(true);
    if (showBusy) {
      updateSceneBusy(needsBuild ? "Шейдеры…" : "Готово…", needsBuild ? 0.92 : 0.95);
      await yieldFrames(needsBuild || !_bootVariantSettled ? 6 : 2);
      await waitScenePrograms();
      _bootVariantSettled = true;
      // Стены и трава уже с шейдерами: открыть картинку и орбиту.
      _bootPictureHeld = false;
      if (sceneBusyEl) sceneBusyEl.classList.remove("blocking");
      if (!tourActive) controls.enabled = true;
      _bootUserOrbited = false;
      updateSceneBusy("Мебель…", 0.55);
    }
    saveView();
    syncPrintSheets(viewVariant);
    syncTourButton();
    if (tourFurniturePlace) {
      if (IS_LITE) {
        // Телефон: мебель после первого кадра дома — иначе OOM / context lost на старте.
        queueMicrotask(() => {
          tourFurniturePlace.onVariantChange?.().catch?.(() => {});
        });
      } else {
        if (showBusy) updateSceneBusy("Мебель…", 0.55);
        await tourFurniturePlace.onVariantChange();
      }
    }
    // Шейдеры дня и ночи собираем при видимой картинке: живой кадр держит текущее время.
    if (showBusy) await prewarmDayNightShaders();
    // Зеркала: найти плоскости и прогреть шейдер отражения здесь,
    // иначе первый подход к шкафу или M01 даёт паузу. Картинку не закрывать.
    if (!IS_LITE && tourFurniturePlace) {
      if (showBusy) updateSceneBusy("Зеркала…", 0.965);
      try {
        if (tourGirl?.ready) await tourGirl.ready;
        if (tourGirl?.root) {
          const girlWas = tourGirl.root.visible;
          tourGirl.root.visible = true;
          tourGirl.setDrawn?.(true);
          let girlCompile = null;
          try {
            if (typeof renderer.compileAsync === "function") girlCompile = renderer.compileAsync(tourGirl.root, camera);
            else renderer.compile(tourGirl.root, camera);
          } catch (err) {
            console.warn("girl shader", err);
          }
          // Сразу спрятать: иначе на видимой картинке Софи мелькнёт в осмотре.
          tourGirl.setDrawn?.(false);
          tourGirl.root.visible = girlWas;
          if (girlCompile) {
            try { await girlCompile; } catch (err) { console.warn("girl shader", err); }
          }
        }
        await mirrorReflect.prewarm(() => yieldFrames(1));
      } catch (err) {
        console.warn("mirror prewarm", err);
      }
    }
    // Тени: только флаг на следующий кадр, без blocking и без renderer.compile.
    if (showBusy) {
      updateSceneBusy("Тени…", 0.97);
      await yieldFrames(1);
    }
    if (renderer?.shadowMap) enqueueInspectShadowRefresh();
    // EDT nav под нижним баром, картинка уже крутится.
    try {
      activeTour().invalidateNavPrewarm?.();
      const keepH = viewVariant === "vd1" || viewVariant === "vd3" || viewVariant === "vd4" || viewVariant === "vd6"
        || viewVariant === "v31" || viewVariant === "v31a" || viewVariant === "v31b" || viewVariant === "v31c" || viewVariant === "v31d";
      if (showBusy) updateSceneBusy("Навигация…", 0.98);
      await yieldFrames(1);
      const extra = getTourWalkObstacles(keepH, { persist: true });
      activeTour().prewarmNav?.(extra, { keepHouse: keepH });
    } catch (err) { console.warn("tour nav prewarm", err); }
    if (showBusy) {
      _holdFrameRender = false;
      _bootPictureHeld = false;
      forceHideSceneBusy();
      if (!tourActive) controls.enabled = true;
    }
    return true;
  } finally {
    _bootPictureHeld = false;
    forceHideSceneBusy();
    try { syncFurnitureOrbitLock(); } catch { /* ignore */ }
    if (!tourActive) controls.enabled = true;
  }
}

async function chooseVariant(id, focusId) {
  if (await setVariant(id)) retargetKeepOffset(focusId);
}

document.getElementById("var-v2").addEventListener("click", () => chooseVariant("v2", "v2"));
document.getElementById("var-d2").addEventListener("click", () => chooseVariant("d2", "v2"));
document.getElementById("var-b").addEventListener("click", () => chooseVariant("vb", "v2"));
document.getElementById("var-c").addEventListener("click", () => chooseVariant("vc", "v2"));
document.getElementById("var-vd1").addEventListener("click", () => chooseVariant("vd1", "vd1"));
document.getElementById("var-vd3").addEventListener("click", () => chooseVariant("vd3", "vd3"));
document.getElementById("var-vd4").addEventListener("click", () => chooseVariant("vd4", "vd4"));
document.getElementById("var-vd6").addEventListener("click", () => chooseVariant("vd6", "vd6"));
document.getElementById("var-v31").addEventListener("click", () => chooseVariant("v31", "v31"));
document.getElementById("var-v31a").addEventListener("click", () => chooseVariant("v31a", "v31a"));
document.getElementById("var-v31b").addEventListener("click", () => chooseVariant("v31b", "v31b"));
document.getElementById("var-v31c").addEventListener("click", () => chooseVariant("v31c", "v31c"));
document.getElementById("var-v31d").addEventListener("click", () => chooseVariant("v31d", "v31d"));
document.getElementById("var-topo3").addEventListener("click", () => {
  void (async () => {
    if (!(await setVariant("topo3"))) return;
    roofToggle.checked = false;
    showRoofs(false);
    const rig = topoCameraRigs(topoBuilt.focus).iso;
    controls.target.copy(rig.target);
    camera.position.copy(rig.pos);
    controls.update();
    saveView();
  })();
});

window.__topoRender = {
  async setView(name) {
    if (viewVariant !== "topo3") await setVariant("topo3");
    // для топочной всегда без «крыши», иначе снаружи глухой ящик
    roofToggle.checked = false;
    showRoofs(false);
    await Promise.race([
      topoBuilt.ready.catch(() => {}),
      new Promise((r) => setTimeout(r, 10000)),
    ]);
    await new Promise((r) => setTimeout(r, 600));
    const rigs = topoCameraRigs(topoBuilt.focus);
    const rig = rigs[name] || rigs.iso;
    controls.target.copy(rig.target);
    camera.position.copy(rig.pos);
    controls.update();
    renderer.render(scene, camera);
    return name;
  },
  views: () => Object.keys(topoCameraRigs()),
};

const d2Tour = createD2Tour(planToWorld, d2WalkBoxes(), d2FenceSegments(), null, d2WalkBoxes(true));
const d3Tour = createD2Tour(planToWorld, d3WalkBoxes(), d3FenceSegments(), null, d3WalkBoxes(true));
const d4Tour = createD2Tour(planToWorld, d4WalkBoxes(), d4FenceSegments(D4_BASE), D4_BASE, d4WalkBoxes(true));
const d6Tour = createD2Tour(planToWorld, d6WalkBoxes(), d6FenceSegments(D6_BASE), D6_BASE, d6WalkBoxes(true));
const v31Tour = createD2Tour(planToWorld, v31WalkBoxes(), v31FenceSegments(V31_BASE), V31_BASE, v31WalkBoxes(true));
const v31aTour = createD2Tour(planToWorld, v31aWalkBoxes(), v31aFenceSegments(V31A_BASE), V31A_BASE, v31aWalkBoxes(true));
const v31bTour = createD2Tour(planToWorld, v31bWalkBoxes(), v31bFenceSegments(V31B_BASE), V31B_BASE, v31bWalkBoxes(true));
const v31cTour = createD2Tour(planToWorld, v31cWalkBoxes(), v31cFenceSegments(V31C_BASE), V31C_BASE, v31cWalkBoxes(true));
const v31dTour = createD2Tour(planToWorld, v31dWalkBoxes(), v31dFenceSegments(V31D_BASE), V31D_BASE, v31dWalkBoxes(true));
function v31TourPose(toWorld) {
  const [e, n] = toWorld(-8.50, 13.00);
  const [e1, n1] = toWorld(-7.50, 13.00);
  return { east: e, north: n, yaw: Math.atan2(e1 - e, n1 - n) };
}
function v31aTourPose(toWorld) {
  const [e, n] = toWorld(-7.36, 21.50);
  const [e1, n1] = toWorld(-7.36, 20.50);
  return { east: e, north: n, yaw: Math.atan2(e1 - e, n1 - n) };
}
function v31bTourPose(toWorld) {
  // У северных ворот, смотрим на юг вдоль заезда у западной стены.
  const [e, n] = toWorld(-7.36, 21.50);
  const [e1, n1] = toWorld(-7.36, 20.50);
  return { east: e, north: n, yaw: Math.atan2(e1 - e, n1 - n) };
}
function v31cTourPose(toWorld) {
  // Как 3.1d: у северных ворот / заезда, взгляд на юг к дому.
  const [e, n] = toWorld(-7.36, 21.50);
  const [e1, n1] = toWorld(-7.36, 20.50);
  return { east: e, north: n, yaw: Math.atan2(e1 - e, n1 - n) };
}
function v31dTourPose(toWorld) {
  // У северных ворот / заезда, взгляд на юг к дому (как 3.1a/3.1b).
  const [e, n] = toWorld(-7.36, 21.50);
  const [e1, n1] = toWorld(-7.36, 20.50);
  return { east: e, north: n, yaw: Math.atan2(e1 - e, n1 - n) };
}
function activeTour() {
  if (viewVariant === "vd4") return d4Tour;
  if (viewVariant === "vd6") return d6Tour;
  if (viewVariant === "v31") return v31Tour;
  if (viewVariant === "v31a") return v31aTour;
  if (viewVariant === "v31b") return v31bTour;
  if (viewVariant === "v31c") return v31cTour;
  if (viewVariant === "v31d") return v31dTour;
  return viewVariant === "vd3" ? d3Tour : d2Tour;
}
const _daylightLiteOpts = IS_LITE ? { lite: true } : null;
/** На IS_LITE — один набор оконных Spot; остальные лениво (иначе ~200 Spot / OOM на телефоне). */
const _daylightByKey = Object.create(null);
const allTourDaylights = [];
function makeDaylight(key, windows, shift = null) {
  if (_daylightByKey[key]) return _daylightByKey[key];
  const d = createTourDaylight(planToWorld, windows, shift, _daylightLiteOpts);
  d.object.visible = false;
  d.dim();
  scene.add(d.object);
  _daylightByKey[key] = d;
  allTourDaylights.push(d);
  return d;
}
const tourDaylight = makeDaylight("v2");
let tourDaylightD3 = null;
let tourDaylightD4 = null;
let tourDaylightD6 = null;
let tourDaylightV31 = null;
let tourDaylightV31a = null;
let tourDaylightV31b = null;
let tourDaylightV31c = null;
let tourDaylightV31d = null;
if (!IS_LITE) {
  tourDaylightD3 = makeDaylight("vd3", D3_WINDOWS);
  tourDaylightD4 = makeDaylight("vd4", D4_WINDOWS, D4_BASE);
  tourDaylightD6 = makeDaylight("vd6", D6_WINDOWS, D6_BASE);
  tourDaylightV31 = makeDaylight("v31", V31_WINDOWS, V31_BASE);
  tourDaylightV31a = makeDaylight("v31a", V31A_WINDOWS, V31A_BASE);
  tourDaylightV31b = makeDaylight("v31b", V31B_WINDOWS, V31B_BASE);
  tourDaylightV31c = makeDaylight("v31c", V31C_WINDOWS, V31C_BASE);
  tourDaylightV31d = makeDaylight("v31d", V31D_WINDOWS, V31D_BASE);
}
function activeDaylight() {
  if (viewVariant === "vd4") {
    tourDaylightD4 = makeDaylight("vd4", D4_WINDOWS, D4_BASE);
    return tourDaylightD4;
  }
  if (viewVariant === "vd6") {
    tourDaylightD6 = makeDaylight("vd6", D6_WINDOWS, D6_BASE);
    return tourDaylightD6;
  }
  if (viewVariant === "v31") {
    tourDaylightV31 = makeDaylight("v31", V31_WINDOWS, V31_BASE);
    return tourDaylightV31;
  }
  if (viewVariant === "v31a") {
    tourDaylightV31a = makeDaylight("v31a", V31A_WINDOWS, V31A_BASE);
    return tourDaylightV31a;
  }
  if (viewVariant === "v31b") {
    tourDaylightV31b = makeDaylight("v31b", V31B_WINDOWS, V31B_BASE);
    return tourDaylightV31b;
  }
  if (viewVariant === "v31c") {
    tourDaylightV31c = makeDaylight("v31c", V31C_WINDOWS, V31C_BASE);
    return tourDaylightV31c;
  }
  if (viewVariant === "v31d") {
    tourDaylightV31d = makeDaylight("v31d", V31D_WINDOWS, V31D_BASE);
    return tourDaylightV31d;
  }
  if (viewVariant === "vd3") {
    tourDaylightD3 = makeDaylight("vd3", D3_WINDOWS);
    return tourDaylightD3;
  }
  return tourDaylight;
}
/** Активный набор оконных SpotLight в сцене; яркость — по высоте солнца. */
function syncTourDaylightPresence() {
  armDaylightForVariant();
  syncInteriorLights(true);
}

// До первого кадра: один набор Spot (без превышения MAX_VERTEX_UNIFORM_VECTORS).
armDaylightForVariant();
const tourButton = document.getElementById("tour");
let savedTourView = null;
let tourStamp = 0;
let tourSpeed = 5;
function resetTourStepDt() {}

function keepTourGirlOutOfWalls(e, n) {
  // Софи остаётся на камере. Прыжок вбок от стены в зеркале читается
  // как рывок назад: стену держит ход камеры, не отдельный сдвиг тела.
  return [e, n];
}

function shownNode(obj) {
  let node = obj;
  while (node) {
    if (!node.visible) return false;
    node = node.parent;
  }
  return true;
}

function pointInWalkPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function convexWalkPoly(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function floorWalkPoly(mesh) {
  if (mesh.userData.walkPoly?.length >= 3) return mesh.userData.walkPoly;
  const pos = mesh.geometry?.attributes?.position;
  if (!pos) return null;
  mesh.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  let top = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    if (v.y > top) top = v.y;
  }
  const pts = [];
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    if (v.y >= top - 0.02) pts.push([v.x, v.z]);
  }
  const poly = convexWalkPoly(pts);
  mesh.userData.walkPoly = poly;
  return poly;
}

let floorWalkCache = null;
let floorWalkVariant = "";

function floorWalkMeshes() {
  if (floorWalkCache && floorWalkVariant === viewVariant) return floorWalkCache;
  const list = [];
  scene.traverse((obj) => {
    if (!obj.isMesh || !obj.userData?.floorSlab) return;
    if (!(obj.userData.walkTop > 0.05)) return;
    if (!floorWalkPoly(obj)) return;
    list.push(obj);
  });
  floorWalkCache = list;
  floorWalkVariant = viewVariant;
  return list;
}

function walkGround(e, n) {
  // Трава участка и диск земли на 0.02. Запас 0.035 поднимал шаг и персонажа над газоном.
  let best = GROUND_DISK_Y;
  for (const mesh of walkSurfaces) {
    const top = mesh.userData.walkTop;
    if (!(top > best) || !shownNode(mesh)) continue;
    if (pointInWalkPoly(e, n, mesh.userData.walkPoly)) best = top;
  }
  // Плита пола 3.1d помечена walkTop, но в walkSurfaces не попадала:
  // экскурсия шла по цоколю 0.065, на полметра ниже видимого пола.
  for (const mesh of floorWalkMeshes()) {
    const top = mesh.userData.walkTop;
    if (!(top > best) || !shownNode(mesh)) continue;
    if (pointInWalkPoly(e, n, mesh.userData.walkPoly)) best = top;
  }
  return best;
}

function underTourFurniture(obj) {
  for (let p = obj; p; p = p.parent) {
    if (p.userData?.tourFurn || p.name === "tour-furniture-ghost") return true;
  }
  return false;
}

function tourFurnitureHitTargets() {
  const out = [];
  if (ground.visible) out.push(ground);
  for (const mesh of walkSurfaces) {
    if (shownNode(mesh) && mesh.isMesh) out.push(mesh);
  }
  scene.traverse((obj) => {
    if (!obj.isMesh || !shownNode(obj) || !obj.geometry) return;
    // дети holder/ghost тоже мебель — иначе sampleFloorY сажает ванну на собственный борт/дно
    if (underTourFurniture(obj)) return;
    if (obj.userData?.roof && !obj.userData?.walkTop) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (mat && mat.transparent && mat.opacity < 0.35) return;
    if (obj.userData?.finish === "door") return;
    // стены / пол / плиты внутри видимых групп (floorSlab — только для мебели, не walkGround)
    if (
      obj.userData?.foot
      || obj.userData?.walkTop
      || obj.userData?.floorSlab
      || obj.userData?.finish === "wall"
      || obj.userData?.finish === "frame"
    ) {
      out.push(obj);
    }
  });
  return out;
}

const tourFurnHint = document.getElementById("tour-furn-hint");
const tourGazeReticle = document.getElementById("tour-gaze-reticle");
function setTourGazeReticle(mode) {
  if (!tourGazeReticle) return;
  // Прицел только в экскурсии; в осмотре выбор мышкой.
  const aim = tourActive && (mode === "edit" || mode === "delete" || mode === "copy");
  tourGazeReticle.hidden = !aim;
  tourGazeReticle.classList.toggle("edit", mode === "edit");
  tourGazeReticle.classList.toggle("delete", mode === "delete");
  tourGazeReticle.classList.toggle("copy", mode === "copy");
}
function setTourFurnHint(msg, mode) {
  setTourGazeReticle(mode || "off");
  if (!tourFurnHint) return;
  if (!msg) {
    tourFurnHint.hidden = true;
    tourFurnHint.textContent = "";
    tourFurnHint.classList.remove("place", "delete", "edit", "copy");
    return;
  }
  tourFurnHint.hidden = false;
  tourFurnHint.textContent = msg;
  tourFurnHint.classList.toggle("place", mode === "place");
  tourFurnHint.classList.toggle("delete", mode === "delete");
  tourFurnHint.classList.toggle("edit", mode === "edit");
  tourFurnHint.classList.toggle("copy", mode === "copy");
}

function canEditFurniture() {
  // Только осмотр со снятой крышей — не в «Экскурсии».
  return !tourActive && !roofToggle.checked;
}

function syncFurnitureOrbitLock() {
  if (tourActive) return;
  // Каталог орбиту не блокирует: панель — отдельный DOM, клики по карточкам
  // до canvas не доходят, а фоновый прогрев моделей не должен запирать камеру.
  const busy = !!tourFurniturePlace?.blocksOrbit?.();
  controls.enabled = !busy;
}

tourFurniturePlace = createTourFurniturePlace({
  getVariant: () => viewVariant,
  planToWorld,
  worldToPlan,
  walkGround,
  canEditFurniture,
  isTourActive: () => tourActive,
  camera,
  renderer,
  scene,
  bucket: tourFurnitureBucket,
  domElement: renderer.domElement,
  hitTargets: tourFurnitureHitTargets,
  waitInteriorExtras,
  revealInteriorExtras,
  // стены для упора мебели — и при снятой крыше (не зависеть от visible сечений)
  getWallObstacles: () => collectFurnitureWallPolys(),
  setStatus: (msg) => {
    const el = document.getElementById("furniture-catalog-status");
    if (el) el.textContent = msg;
  },
  setHint: setTourFurnHint,
  onBusy: (kind, msg, progress, opts) => {
    // Мебель: нижний бар (block:false). Не поднимать blocking снова.
    if (kind === "show") {
      if (sceneBusyDepth > 0 && sceneBusyEl && !sceneBusyEl.hidden) {
        if (!_bootPictureHeld && sceneBusyEl.classList.contains("blocking")) {
          sceneBusyEl.classList.remove("blocking");
        }
        updateSceneBusy(msg, progress);
        if (!tourActive) controls.enabled = true;
      } else {
        showSceneBusy(msg, progress, { block: _bootPictureHeld, ...opts });
      }
    } else if (kind === "update") {
      updateSceneBusy(msg, progress);
      if (!_bootPictureHeld && sceneBusyEl?.classList.contains("blocking")) {
        sceneBusyEl.classList.remove("blocking");
      }
    } else if (kind === "hide") {
      // Не снимать внешний depth смены варианта — setVariant сам закроет после «Тени…».
      if (sceneBusyDepth > 1) hideSceneBusy();
    }
  },
  /** JSON раскладки готов — сразу W/G/H/L в маску, не ждать GLB. */
  onWalkLayoutReady: () => {
    try {
      const keepHouse = viewVariant === "vd1" || viewVariant === "vd3" || viewVariant === "vd4" || viewVariant === "vd6" || viewVariant === "v31" || viewVariant === "v31a" || viewVariant === "v31b" || viewVariant === "v31c" || viewVariant === "v31d";
      // Прогреть кэш даже до старта тура; в активном туре — сразу rebuild маски.
      getTourWalkObstacles(keepHouse, { persist: false });
      refreshTourFurnitureObstacles();
      scheduleTourNavPrewarm(200);
    } catch (err) { console.warn(err); }
  },
  /** После расстановки: обновить пятна с точных holder-матриц. */
  afterFurnitureReveal: () => {
    applyRoomLitReceivers(tourFurnitureBucket);
    // После показа мебели карта теней ещё от дома без caster'ов — перепечь.
    if (renderer?.shadowMap) renderer.shadowMap.needsUpdate = true;
    const runColliders = () => {
      try {
        refreshTourFurnitureObstacles();
        // Тихий refresh только если prewarm ещё не был (setVariant уже строил под busy).
        if (!tourActive && !activeTour()?.navPrewarmed) scheduleTourNavPrewarm(80);
      } catch (err) { console.warn(err); }
    };
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(runColliders, { timeout: 900 });
    } else {
      setTimeout(runColliders, 50);
    }
  },
  onModeChange: () => {
    syncFurnitureOrbitLock();
  },
});

function visibleTopGroups() {
  return [
    sharedGroup, northDriveGroup, variant2Group, variantBGroup, variantCGroup,
    variantD2Group, variantD3Group, variantD4Group, variantD6Group,
    variant31Group, variant31aGroup, variant31bGroup, variant31cGroup, variant31dGroup,
  ].filter((g) => g && g.visible);
}

/** Walk-полигоны из реестра сборки (не traverse сцены). */
function collectWalkPolys(kind) {
  if (kind === "car") {
    const out = [];
    for (const holder of carFootHolders) {
      if (!holder?.userData?.carFoot) continue;
      // orphan/detached: parent-цепочка без Scene → shownNode=true, фантом в комнате
      if (!holder.parent || !shownNode(holder)) continue;
      let live = false;
      for (let n = holder; n; n = n.parent) {
        if (n === scene) { live = true; break; }
      }
      if (!live) continue;
      out.push(holder.userData.carFoot);
    }
    return out;
  }
  const out = [];
  for (const g of visibleTopGroups()) {
    const list = footByGroup.get(g);
    if (!list) continue;
    for (const foot of list) out.push(foot);
  }
  return out;
}

/** Контуры стен для мебели — из того же реестра foot. */
function collectFurnitureWallPolys() {
  return collectWalkPolys("foot");
}

/** Кэш walk для варианта (память + localStorage) — повторный вход в экскурсию без пересбора. */
function walkCacheKey(id) {
  // v6: car никогда из кэша (скрытые варианты + устаревший AABB = фантом в комнате)
  return `house-light-walk-v6:${id}`;
}

function loadPersistedWalkCache(id) {
  try {
    const raw = localStorage.getItem(walkCacheKey(id));
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || data.v !== 1 || !Array.isArray(data.foot)) return null;
    for (const foot of data.foot) measureFootPoly(foot);
    if (Array.isArray(data.car)) for (const foot of data.car) measureFootPoly(foot);
    if (Array.isArray(data.furn)) for (const foot of data.furn) measureFootPoly(foot);
    return data;
  } catch {
    return null;
  }
}

function persistWalkCache(id, data) {
  try {
    localStorage.setItem(walkCacheKey(id), JSON.stringify({
      v: 1,
      foot: data.foot,
      car: data.car || [],
      furn: data.furn || [],
    }));
  } catch {
    /* quota */
  }
}

/** Фоновый EDT до первого клика «Экскурсия» — иначе посадка = 0.5–1с blank. */
function scheduleTourNavPrewarm(delayMs = 400) {
  const keepHouse = viewVariant === "vd1" || viewVariant === "vd3" || viewVariant === "vd4" || viewVariant === "vd6" || viewVariant === "v31" || viewVariant === "v31a" || viewVariant === "v31b" || viewVariant === "v31c" || viewVariant === "v31d";
  const run = () => {
    if (tourActive) return;
    try {
      const extra = getTourWalkObstacles(keepHouse, { persist: true });
      activeTour().prewarmNav?.(extra, { keepHouse });
    } catch (err) { console.warn("tour nav prewarm", err); }
  };
  const kick = () => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => run(), { timeout: 5000 });
    } else {
      setTimeout(run, 200);
    }
  };
  setTimeout(kick, Math.max(0, delayMs));
}

function scheduleDeferredTourNav() {
  if (tourNavApplyScheduled) return;
  tourNavApplyScheduled = true;
  const tryApply = () => {
    if (!tourActive) { tourNavApplyScheduled = false; return; }
    if (activeTour().entryFlight || performance.now() < tourLookBurstUntil) {
      setTimeout(tryApply, 180);
      return;
    }
    if (!activeTour().navDeferred) { tourNavApplyScheduled = false; return; }
    // Сначала отдать кадр(ы) с домом, потом EDT — не в том же rAF что render.
    requestAnimationFrame(() => {
      setTimeout(() => {
        tourNavApplyScheduled = false;
        if (!tourActive || activeTour().entryFlight) return;
        if (performance.now() < tourLookBurstUntil) {
          scheduleDeferredTourNav();
          return;
        }
        try { activeTour().applyDeferredNav?.(); } catch (err) { console.warn("tour nav", err); }
      }, 48);
    });
  };
  setTimeout(tryApply, 120);
}

function getTourWalkObstacles(keepHouse, opts = {}) {
  const persist = opts.persist !== false;
  const id = viewVariant;
  let cached = walkCacheByVariant.get(id);
  if (!cached) {
    cached = loadPersistedWalkCache(id);
    if (cached) walkCacheByVariant.set(id, cached);
  }
  const carNow = collectWalkPolys("car");
  const footNow = keepHouse ? [] : collectWalkPolys("foot");
  // Только живые видимые машины. Кэш car запрещён: чужой AABB оказывался у окон.
  const car = carNow;
  const foot = footNow.length ? footNow : (keepHouse ? [] : (cached?.foot || []));
  for (const p of car) if (p && !p.kind) p.kind = "car";
  // Шкафы / стеллажи / гардеробы / кухня — в маске наравне со стенами (W/G/H/L).
  const furnNow = tourFurniturePlace?.collectWalkPolys?.() || [];
  const furn = furnNow.length ? furnNow : (cached?.furn || []);
  if (carNow.length || footNow.length || furnNow.length || (cached?.car?.length)) {
    const next = {
      foot: footNow.length ? footNow : (cached?.foot || []),
      car: carNow,
      furn: furnNow.length ? furnNow : (cached?.furn || []),
    };
    walkCacheByVariant.set(id, next);
    if (persist) persistWalkCache(id, next);
  }
  return car.concat(foot).concat(furn);
}

function syncTourButton() {
  const ready = viewVariant === "vd1" || viewVariant === "vd3" || viewVariant === "vd4" || viewVariant === "vd6" || viewVariant === "v31" || viewVariant === "v31a" || viewVariant === "v31b" || viewVariant === "v31c" || viewVariant === "v31d" || tourPoseOf[viewVariant];
  if (tourMergeJob) {
    tourButton.disabled = false;
    tourButton.classList.add("active");
    tourButton.textContent = "Стоп";
    tourButton.title = "Отменить склейку мебели";
    return;
  }
  tourButton.disabled = tourActive ? false : !ready;
  tourButton.classList.toggle("active", tourActive);
  tourButton.textContent = tourActive ? "Стоп" : "Экскурсия";
  tourButton.title = tourActive
    ? "Остановить · L — ссылка на позу · − уже · = шире (FOV)"
    : roofToggle.checked
      ? "Стрелки и W A S D — ход, мышь — взгляд, ПКМ — прыжок, цифры 1–9 — скорость, −/= — фокус, L — ссылка на позу"
      : "Стартует с включением крыши · W A S D — ход, мышь — взгляд · −/= — фокус, L — ссылка на позу";
}

function invalidateTourMeshCaches() {
  // реестры живут со сборкой; сбрасываем только persisted walk при смене геометрии
}

function hideDoorLeaves() {
  // полотна 3.1* ставят roof+door уже после planBox — добрать разовым traverse в реестр
  if (!tourDoorLeaves.length) {
    // Не полный scene.traverse: только видимые группы вариантов.
    for (const g of visibleTopGroups()) {
      g.traverse((obj) => {
        if (obj.userData?.roof && obj.userData?.finish === "door") tourDoorLeaves.push(obj);
      });
    }
  }
  for (const obj of tourDoorLeaves) {
    if (obj) obj.visible = false;
  }
}

const tourEntryRay = new THREE.Raycaster();
const _tourEntryOrigin = new THREE.Vector3();
const _tourEntryDir = new THREE.Vector3();

/** Стены / кровля / пол — из реестра сборки. */
function tourEntryHitTargets() {
  if (tourHitTargetsLive) return tourHitTargetsLive;
  const out = [];
  for (const obj of tourHitMeshes) {
    if (!obj?.isMesh || !obj.geometry) continue;
    if (!shownNode(obj)) continue;
    if (underTourFurniture(obj)) continue;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (mat && mat.transparent && mat.opacity < 0.35) continue;
    if (obj.userData?.finish === "door") continue;
    out.push(obj);
  }
  if (ground.visible) out.push(ground);
  tourHitTargetsLive = out;
  return out;
}

function tourEntryRayHitDist(ox, oy, oz, dx, dy, dz, maxDist) {
  _tourEntryOrigin.set(ox, oy, oz);
  _tourEntryDir.set(dx, dy, dz);
  if (_tourEntryDir.lengthSq() < 1e-10) return null;
  _tourEntryDir.normalize();
  tourEntryRay.set(_tourEntryOrigin, _tourEntryDir);
  tourEntryRay.far = Math.max(0.05, maxDist);
  tourEntryRay.near = 0.02;
  const hits = tourEntryRay.intersectObjects(tourEntryHitTargets(), false);
  for (const h of hits) {
    if (!(h.distance > 0.02)) continue;
    return h.distance;
  }
  return null;
}

/** Полный режим взгляда (pointer lock + мышь). Ссылка ?tour=1 тоже сразу крутит взгляд. */
let tourLookEngaged = false;

function engageTourLook() {
  if (!tourActive || tourLookEngaged) return;
  tourLookEngaged = true;
  document.body.classList.add("tour-look-engaged");
  tryRequestTourPointerLock();
}

/** Pointer lock: только после жеста (кнопка или WASD/стрелки). */
function tryRequestTourPointerLock() {
  if (!tourActive || tourUiPause || !tourLookEngaged) return;
  if (document.pointerLockElement === renderer.domElement) return;
  try {
    renderer.domElement.requestPointerLock?.();
  } catch {
    /* ignore */
  }
}

function tourVariantReady() {
  return viewVariant === "vd1" || viewVariant === "vd3" || viewVariant === "vd4" || viewVariant === "vd6"
    || viewVariant === "v31" || viewVariant === "v31a" || viewVariant === "v31b" || viewVariant === "v31c" || viewVariant === "v31d"
    || !!tourPoseOf[viewVariant];
}

function closeTourMergeBar(job) {
  if (!job?.shown) return;
  job.shown = false;
  hideSceneBusy();
}

/** Пока идёт «Мебель…», свой бар не поднимаем — иначе два оверлея делят один счётчик. */
function sceneBusyVisible() {
  return !!(sceneBusyEl && !sceneBusyEl.hidden);
}

function cancelTourMerge() {
  const job = tourMergeJob;
  if (!job) return;
  tourMergeJob = null;
  try { tourFurnBatch.deactivate(); } catch (err) { console.warn(err); }
  closeTourMergeBar(job);
  syncTourButton();
}

function finishTourMerge() {
  const job = tourMergeJob;
  if (!job || job.phase === "warming") return;
  job.phase = "warming";
  // Влёт сразу: прогрев зеркал идёт следом и картинку не закрывает.
  startTour(job.pose, job.opts);
  tourMergeJob = null;
  closeTourMergeBar(job);
  syncTourButton();
  if (IS_LITE) return;
  (async () => {
    try {
      if (tourGirl?.ready) await tourGirl.ready;
      if (tourGirl?.root) {
        const girlWas = tourGirl.root.visible;
        tourGirl.root.visible = true;
        tourGirl.setDrawn?.(true);
        let girlCompile = null;
        try {
          if (typeof renderer.compileAsync === "function") girlCompile = renderer.compileAsync(tourGirl.root, camera);
          else renderer.compile(tourGirl.root, camera);
        } catch (err) {
          console.warn("girl shader", err);
        }
        tourGirl.setDrawn?.(false);
        tourGirl.root.visible = girlWas;
        if (girlCompile) {
          try { await girlCompile; } catch (err) { console.warn("girl shader", err); }
        }
      }
      await mirrorReflect.prewarm(() => yieldFrames(1));
      if (tourGirl?.root) {
        tourGirl.root.visible = true;
        tourGirl.setDrawn?.(true);
      }
      await prewarmDayNightShaders();
    } catch (err) {
      console.warn("mirror tour prewarm", err);
    }
  })();
}

/**
 * Кадр склейки до влёта. Бюджет чуть шире boot-jobs: пользователь ждёт бар, не ход.
 * Исходники прячутся только внутри pump, когда пачка уже в сцене.
 */
function pumpTourFurnitureMerge() {
  const job = tourMergeJob;
  if (!job || tourActive) return;
  if (job.phase === "wait") {
    if (sceneBusyVisible()) return;
    showSceneBusy("Склеиваем мебель…", 0, { block: false });
    job.shown = true;
    job.phase = "paint";
    return;
  }
  if (job.phase === "paint") {
    job.phase = "begin";
    return;
  }
  if (job.phase === "begin") {
    let queued = 0;
    try {
      queued = tourFurnBatch.begin(tourFurnitureBucket)?.queued || 0;
    } catch (err) {
      console.warn("tour batch begin", err);
    }
    job.total = queued;
    job.phase = "pump";
    updateSceneBusy(queued ? "Склеиваем мебель… 0/" + queued : "Склеиваем мебель…", queued ? 0.02 : 1);
    if (!queued) job.phase = "fly";
    return;
  }
  if (job.phase === "pump") {
    let step = { done: true, left: 0 };
    try {
      step = tourFurnBatch.pump(12);
    } catch (err) {
      console.warn("tour batch pump", err);
      try { tourFurnBatch.deactivate(); } catch { /* ignore */ }
      job.phase = "fly";
      return;
    }
    const total = job.total || 1;
    const left = step.left || 0;
    const done = Math.max(0, total - left);
    updateSceneBusy("Склеиваем мебель… " + done + "/" + total, done / total);
    if (step.done) job.phase = "fly";
    return;
  }
  if (job.phase === "warming") return;
  if (job.phase === "fly") finishTourMerge();
}

/** Кнопка и ссылка ?tour=1: сначала бар и склейка, потом влёт. */
function requestTour(poseOverride = null, opts = {}) {
  if (tourActive || tourMergeJob) return;
  if (!tourVariantReady()) return;
  tourMergeJob = { pose: poseOverride, opts: opts || {}, total: 0, phase: "wait", shown: false };
  syncTourButton();
}

function startTour(poseOverride = null, opts = {}) {
  const keepHouse = viewVariant === "vd1" || viewVariant === "vd3" || viewVariant === "vd4" || viewVariant === "vd6" || viewVariant === "v31" || viewVariant === "v31a" || viewVariant === "v31b" || viewVariant === "v31c" || viewVariant === "v31d";
  const tourReady = keepHouse || !!tourPoseOf[viewVariant];
  if (tourActive || !tourReady) return;
  clearTourBootJobs();

  // Крыша: видимость сразу; traverse+section-cut — в фоне пачками.
  if (!roofToggle.checked) {
    roofToggle.checked = true;
    setRoofMeshesVisible(true);
    enqueueTourBoot(() => enqueueSectionCutJobs(false));
    enqueueTourBoot(() => saveView());
  }

  // Старт с текущего взгляда камеры (world direction — не target−pos: у Orbit бывает сбой угла).
  const lookDir = new THREE.Vector3();
  camera.getWorldDirection(lookDir);
  if (lookDir.lengthSq() < 1e-8) lookDir.set(0, 0, -1);
  else lookDir.normalize();
  const horiz = Math.hypot(lookDir.x, lookDir.z) || 1e-6;
  const pose = poseOverride && Number.isFinite(poseOverride.east) && Number.isFinite(poseOverride.north)
    ? {
      east: poseOverride.east,
      north: poseOverride.north,
      yaw: Number.isFinite(poseOverride.yaw) ? poseOverride.yaw : Math.atan2(lookDir.x, lookDir.z),
      pitch: Number.isFinite(poseOverride.pitch) ? poseOverride.pitch : Math.atan2(lookDir.y, horiz),
      eye: Number.isFinite(poseOverride.eye) ? poseOverride.eye : camera.position.y,
    }
    : {
      east: camera.position.x,
      north: camera.position.z,
      yaw: Math.atan2(lookDir.x, lookDir.z),
      pitch: Math.atan2(lookDir.y, horiz),
      eye: camera.position.y,
    };
  savedTourView = {
    pos: camera.position.clone(),
    target: controls.target.clone(),
  };
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.enabled = false;
  tourActive = true;
  // Ссылка с позой тоже сразу крутит взгляд: иначе у зеркала нельзя повернуться.
  tourLookEngaged = true;
  document.body.classList.add("tour-active");
  document.body.classList.toggle("tour-look-engaged", tourLookEngaged);
  // near: с орбиты нельзя сразу 0.02 — polygonOffset травы/стен + огромный
  // far/near съедают depth → «пропали трава, забор, дом», камера на месте.
  // Узкий near только когда уже у пола (см. syncTourCameraNear).
  // Важно: sync ПОСЛЕ activeTour().start — иначе entryFlight ещё false.
  if (camera.userData._orbitNear == null) camera.userData._orbitNear = camera.near;
  if (camera.userData._orbitFov == null) camera.userData._orbitFov = camera.fov;
  // Не прыгать 42°→55° в первый кадр — это выглядит как «перерисовка» дома.
  // Старт с текущего орбитального FOV; −/= по-прежнему меняют.
  tourFov = Math.max(TOUR_FOV_MIN, Math.min(TOUR_FOV_MAX, camera.fov || TOUR_FOV_ORBIT));
  if (Math.abs(camera.fov - tourFov) > 0.05) applyCameraFov(tourFov);
  tourStamp = performance.now();
  resetTourStepDt();
  // Поза из ссылки: свой FOV, скорость и точное время — не орбитальные умолчания.
  if (poseOverride && Number.isFinite(poseOverride.fov)) {
    tourFov = Math.max(TOUR_FOV_MIN, Math.min(TOUR_FOV_MAX, poseOverride.fov));
    applyCameraFov(tourFov);
  }
  tourSpeed = poseOverride && Number.isFinite(poseOverride.speed) ? poseOverride.speed : 5;
  activeTour().setSpeed(tourSpeed);
  lookPtr = null;
  tourClockMin = poseOverride && Number.isFinite(poseOverride.clockMin) ? poseOverride.clockMin : minutesFromTimeInput();
  if (!Number.isFinite(tourClockMin)) tourClockMin = minutesFromTimeInput();
  tourClockMinFrozen = tourClockMin;
  // Картинку освещения/теней не трогаем: те же shadow maps, тот же DPR/солнце/заливка.
  renderer.shadowMap.autoUpdate = false;
  holdTourShadowAuto();
  _tourShadowCam.copy(camera.position);
  _tourShadowCamInit = true;
  tourShadowAge = 0;
  tourSliderAge = 0;
  tourClockUiAge = 0;
  tourSunAge = -10;
  _lastSunInfoKey = "";
  if (typeof diskWorldSide !== "undefined" && diskWorldSide === "below") {
    diskWorldSide = "above";
  }
  // Туман под диском в туре выключен жёстко (цвет как body/#d5e2ef = «всё пропало»).
  if (underDiskFog) underDiskFog.visible = false;
  underDiskFogOn = false;

  // Двери — после первого кадра (не вместе со сменой near/FOV).
  enqueueTourBoot(() => hideDoorLeaves());
  placeTourFollowCeilingLight();

    // Коллайдеры: кэш foot/furn сразу (collectWalkPolys furn тяжёлый — не на клике).
  // car — только живые видимые (не из кэша).
  let walkObstacles = [];
  {
    const id = viewVariant;
    let cached = walkCacheByVariant.get(id) || loadPersistedWalkCache(id);
    if (cached) walkCacheByVariant.set(id, cached);
    const car = collectWalkPolys("car");
    for (const p of car) if (p && !p.kind) p.kind = "car";
    walkObstacles = car.concat(keepHouse ? [] : (cached?.foot || []));
    const furn = (cached?.furn?.length ? cached.furn : null)
      || tourFurniturePlace?.collectWalkPolys?.()
      || [];
    if (furn.length) walkObstacles = walkObstacles.concat(furn);
  }
  activeTour().start(camera, controls, {
    pose,
    keepHouse,
    ground: walkGround,
    obstacles: walkObstacles,
    rayHitDist: tourEntryRayHitDist,
  });
  // После start: entryFlight/eye уже известны — держим орбитальный near на влёте.
  syncTourCameraNear(true);

  lookPtr = null;
  tourLookIgnoreUntil = performance.now() + 280;
  // Preview по ссылке — без lock; полный режим — pointer lock после пары кадров
  // (сразу на клике часто даёт скачок взгляда / пустой кадр).
  let spotVis = 0;
  scene.traverse((o) => { if (o.isSpotLight && o.visible) spotVis += 1; });
  if (tourLookEngaged) {
    showTourHudNote(`тур · near ${camera.near.toFixed(2)} · spot ${spotVis} · v1988`, 2800);
    setTimeout(() => { if (tourActive && tourLookEngaged) tryRequestTourPointerLock(); }, 320);
  } else {
    showTourHudNote("WASD / стрелки — ход и полный режим", 4200);
  }
  syncTourButton();

  // Тяжёлое после того, как движение уже идёт.
  enqueueTourBoot(() => { if (tourFurniturePlace) tourFurniturePlace.onTourStart(); });
  enqueueTourBoot(() => syncTourHud(0.016));
  // Полный nav с мебелью — applyDeferredNav в frame после посадки (не idle EDT сразу).
  // Persist кэша — позже, без setObstacles (иначе второй longtask ~0.7с).
  enqueueTourBoot(() => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => getTourWalkObstacles(keepHouse, { persist: true }), { timeout: 6000 });
    } else {
      setTimeout(() => getTourWalkObstacles(keepHouse, { persist: true }), 1500);
    }
  });
  // Freeze ПОСЛЕ sync start()/nav — иначе 1–2 с rebuild съедают окно и ×60/тени
  // успевают прыгнуть в первые кадры. Не applySun / не ×60 / не needsUpdate.
  tourLightFreezeUntil = performance.now() + 4000;
  _tourShadowCam.copy(camera.position);
  _tourShadowCamInit = true;
  tourShadowAge = 0;
}

/** Обновить коллайдеры экскурсии после догрузки/перестановки мебели. */
function refreshTourFurnitureObstacles() {
  if (!tourActive) return;
  const keepHouse = viewVariant === "vd1" || viewVariant === "vd3" || viewVariant === "vd4" || viewVariant === "vd6" || viewVariant === "v31" || viewVariant === "v31a" || viewVariant === "v31b" || viewVariant === "v31c" || viewVariant === "v31d";
  const fresh = getTourWalkObstacles(keepHouse, { persist: false });
  activeTour().setObstacles?.(fresh);
}

/**
 * Near в туре: далеко/взлёт — как орбита (~0.2–0.35); у пола — 0.02 (GAP_REVEAL).
 * Иначе polygonOffset + near=0.02 с высоты орбиты «съедает» участок.
 * Между взлётом и полом держим ≥0.08 — иначе трава/пол уходят в clear (far/near≈45000).
 */
function syncTourCameraNear(force = false) {
  if (!tourActive) return;
  const orbitNear = camera.userData._orbitNear != null ? camera.userData._orbitNear : 0.35;
  const y = camera.position.y;
  const flying = !!activeTour()?.entryFlight || y > 2.2;
  const want = flying
    ? Math.max(0.18, Math.min(0.35, orbitNear))
    : (y > 1.72 ? 0.08 : 0.02);
  if (!force && Math.abs(camera.near - want) < 0.005) return;
  camera.near = want;
  camera.updateProjectionMatrix();
  // polygonOffset×4 + near 0.02 — трава проваливается в depth; в туре у пола смягчаем.
  if (ground?.material) {
    const soft = want <= 0.09;
    ground.material.polygonOffsetFactor = soft ? 1 : 4;
    ground.material.polygonOffsetUnits = soft ? 1 : 4;
  }
}

function stopTour(restore) {
  if (!tourActive && !activeTour().active) return;
  clearTourBootJobs();
  activeTour().stop();
  tourActive = false;
  resetTourStepDt();
  tourLookEngaged = false;
  syncRoomCeilingLights();
  document.body.classList.remove("tour-active", "tour-look-engaged", "tour-pointer-locked");
  if (camera.userData._orbitNear != null && camera.userData._orbitNear >= 0.1) {
    camera.near = camera.userData._orbitNear;
  } else if (camera.near < 0.1) {
    // Тур опускает near до 0.02. Если сохранить это на орбите, подложка проигрывает полу.
    camera.near = 0.35;
  }
  delete camera.userData._orbitNear;
  if (ground?.material) {
    ground.material.polygonOffsetFactor = 4;
    ground.material.polygonOffsetUnits = 4;
  }
  if (camera.userData._orbitFov != null) {
    applyCameraFov(camera.userData._orbitFov);
    delete camera.userData._orbitFov;
  } else {
    camera.updateProjectionMatrix();
  }
  controls.enabled = true;
  controls.maxPolarAngle = Math.PI;
  if (restore && savedTourView) {
    camera.position.copy(savedTourView.pos);
    controls.target.copy(savedTourView.target);
    controls.update();
  }
  // оставить время экскурсии на слайдере (в его диапазоне)
  tourLightFreezeUntil = 0;
  tourClockMinFrozen = null;
  if (tourClockMin != null) {
    const clamped = Math.min(1440, Math.max(0, Math.round(tourClockMin / 10) * 10));
    timeInput.value = String(clamped);
  }
  tourClockMin = null;
  // Не включать autoUpdate: иначе каждый кадр осмотра снова печёт все тени.
  renderer.shadowMap.autoUpdate = false;
  // Карты теней не сбрасываем при выходе — иначе снова мигание света.
  tourHitTargetsLive = null;
  activeTour().clearMove();
  tourPointerLocked = false;
  if (document.pointerLockElement) document.exitPointerLock();
  syncTourButton();
  if (tourHud) tourHud.hidden = true;
  // Вернуть все дневные окна после пула тура.
  releaseTourShadowAuto();
  clearTourDaylightPool();
  tourNavApplyScheduled = false;
  try { tourFurnBatch.deactivate(); } catch (err) { console.warn(err); }

  // Тяжёлое после выхода: section-cut / applySun / тени / persist.
  const wantRoof = roofToggle.checked;
  setRoofMeshesVisible(wantRoof);
  enqueueTourBoot(() => enqueueSectionCutJobs(!wantRoof));
  enqueueTourBoot(() => { renderer.shadowMap.needsUpdate = true; });
  enqueueTourBoot(() => applySun(geo));
  enqueueTourBoot(() => syncTourDaylightPresence());
  enqueueTourBoot(() => { if (tourFurniturePlace) tourFurniturePlace.onTourStop(); });
  enqueueTourBoot(() => syncFurnitureOrbitLock());
  enqueueTourBoot(() => refreshInteriorSurfaces());
  if (restore) enqueueTourBoot(() => saveView());
}

let lookPtr = null;
let tourLookIgnoreUntil = 0;
window.addEventListener("mousemove", (event) => {
  if (!tourActive) {
    lookPtr = null;
    return;
  }
  // Preview по ссылке / каталог / UI-пауза: мышь не крутит взгляд.
  if (!tourLookEngaged || tourUiPause || furnitureCatalogApi?.isOpen() || characterCatalogApi?.isOpen()) {
    lookPtr = [event.clientX, event.clientY];
    return;
  }
  const locked = document.pointerLockElement === renderer.domElement;
  if (!lookPtr) lookPtr = [event.clientX, event.clientY];
  // Без захвата курсор упирается в край окна, и поворот в эту сторону пропадает.
  // movementX при захвате продолжает крутить взгляд.
  let dx = event.movementX;
  let dy = event.movementY;
  if (!locked && dx === 0 && dy === 0) {
    dx = event.clientX - lookPtr[0];
    dy = event.clientY - lookPtr[1];
  }
  lookPtr = [event.clientX, event.clientY];
  if (performance.now() < tourLookIgnoreUntil) return;
  if (!locked && dx * dx + dy * dy < 4) return;
  if (dx === 0 && dy === 0) return;
  // Отсечь только огромный скачок pointerlock, обычный быстрый поворот не глотать.
  if (locked && (Math.abs(dx) > 280 || Math.abs(dy) > 280)) return;
  noteFurnControl();
  if (Math.abs(dx) + Math.abs(dy) > 1.5) {
    tourLookBurstUntil = performance.now() + 220;
  }
  activeTour().addLook(dx, dy);
});
function tourMoveCode(code) {
  return code === "ArrowUp" || code === "KeyW"
    || code === "ArrowDown" || code === "KeyS"
    || code === "ArrowLeft" || code === "KeyA"
    || code === "ArrowRight" || code === "KeyD";
}
function tourFurnitureNested() {
  return !!(
    tourFurniturePlace
    && (tourFurniturePlace.isPlacing() || tourFurniturePlace.isDeleting() || tourFurniturePlace.isEditing())
  );
}

window.addEventListener("keydown", (event) => {
  if (furnitureCatalogApi?.isOpen() || characterCatalogApi?.isOpen()) return;
  if (event.target instanceof Element && event.target.closest("input, textarea, select")) {
    const toneCommit = event.target.closest("#furn-tone")
      && (event.code === "Enter" || event.code === "NumpadEnter" || event.key === "Escape");
    if (!toneCommit) return;
    event.target.blur();
  }

  // L в осмотре/редактировании — ссылка на эту сцену (камера, крыша, стиль, время).
  if (!tourActive && event.code === "KeyL" && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    copyViewSceneLink();
    return;
  }

  // Осмотр без крыши: C/X/стрелки/Esc, без pointer lock.
  if (!tourActive) {
    if (!canEditFurniture() || !tourFurniturePlace) return;
    if (event.code === "KeyM" && !event.ctrlKey && !event.altKey && !event.metaKey) {
      // M уже открывает каталог отдельным слушателем
      return;
    }
    if (event.key === "Escape" && tourFurnitureNested()) {
      event.preventDefault();
      tourFurniturePlace.onKey("Escape", true, event);
      syncFurnitureOrbitLock();
      return;
    }
    if (tourFurniturePlace.onKey(event.code, true, event)) {
      event.preventDefault();
      syncFurnitureOrbitLock();
    }
    return;
  }

  // M — каталог (без мыши в pointer lock)
  if (event.code === "KeyM" && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    if (tourLookEngaged) tryRequestTourPointerLock();
    furnitureCatalogApi?.setOpen(true);
    return;
  }

  // P — выбор персонажа в экскурсии
  if (event.code === "KeyP" && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    characterCatalogApi?.setOpen(true);
    return;
  }

  // L — ссылка на точную позу экскурсии (вариант, позиция, угол, FOV, дата/время, стиль).
  if (event.code === "KeyL" && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    copyTourPoseLink();
    return;
  }

  if (event.key === "Escape") {
    event.preventDefault();
    // Esc уже обработан в pointerlockchange (выход из C/X/правки) — не стопать экскурсию.
    if (performance.now() < tourEscNestUntil) return;
    if (tourFurnitureNested()) {
      tourRelockIgnore = performance.now() + 500;
      tourEscNestUntil = performance.now() + 500;
      tourFurniturePlace.onKey("Escape", true, event);
      return;
    }
    stopTour(true);
    return;
  }
  if (tourFurniturePlace && tourFurniturePlace.onKey(event.code, true, event)) {
    event.preventDefault();
    return;
  }
  if (event.key >= "1" && event.key <= "9" && event.key.length === 1) {
    event.preventDefault();
    tourSpeed = Number(event.key);
    activeTour().setSpeed(tourSpeed);
    return;
  }
  // −/= : узкий / широкий фокус (FOV). Не трогаем, если мебель в правке перехватила клавишу.
  if (event.code === "Minus" || event.code === "NumpadSubtract") {
    event.preventDefault();
    nudgeTourFov(-1); // уже
    return;
  }
  if (event.code === "Equal" || event.code === "NumpadAdd") {
    event.preventDefault();
    nudgeTourFov(1); // шире
    return;
  }
  if (tourMoveCode(event.code)) {
    event.preventDefault();
    noteFurnControl();
    // WASD / стрелки: из preview по ссылке — полный режим (курсор скрыт, lock, взгляд)
    engageTourLook();
    tryRequestTourPointerLock();
    activeTour().setMove(event.code, true);
  }
});
window.addEventListener("keyup", (event) => {
  if (tourMoveCode(event.code)) activeTour().setMove(event.code, false);
  if (tourFurniturePlace && canEditFurniture()) tourFurniturePlace.onKey(event.code, false, event);
});
window.addEventListener("blur", () => activeTour().clearMove());
let tourPointerLocked = false;
let tourRelockIgnore = 0;
let tourEscNestUntil = 0;
document.addEventListener("pointerlockchange", () => {
  const locked = document.pointerLockElement === renderer.domElement;
  if (locked) {
    tourPointerLocked = true;
    document.body.classList.add("tour-pointer-locked");
    return;
  }
  document.body.classList.remove("tour-pointer-locked");
  if (tourPointerLocked && tourActive) {
    tourPointerLocked = false;
    // Каталог (M) открыт — не стопать экскурсию.
    if (tourUiPause || furnitureCatalogApi?.isOpen() || characterCatalogApi?.isOpen()) return;
    if (performance.now() < tourRelockIgnore) {
      renderer.domElement.requestPointerLock?.();
      return;
    }
    // Esc приходит в unlock раньше keydown: сначала выходим из C/X/вставки, не из экскурсии.
    if (tourFurnitureNested()) {
      tourFurniturePlace.onKey("Escape", true, { key: "Escape", code: "Escape" });
      tourEscNestUntil = performance.now() + 500;
      tourRelockIgnore = performance.now() + 500;
      tourLookIgnoreUntil = performance.now() + 220;
      renderer.domElement.requestPointerLock?.();
      return;
    }
    stopTour(true);
  }
});
window.addEventListener("contextmenu", (event) => {
  if (tourActive) event.preventDefault();
});
// Осмотр: курсор задаёт точку вставки; клик по мебели до OrbitControls.
renderer.domElement.addEventListener("pointermove", (event) => {
  if (!tourFurniturePlace) return;
  tourFurniturePlace.onPointerMove(event);
});
renderer.domElement.addEventListener("pointerdown", (event) => {
  if (tourActive) return;
  if (!canEditFurniture() || !tourFurniturePlace) return;
  if (event.button !== 0) return;
  // true только для фиксации aim — иначе орбита должна получить тот же клик
  if (tourFurniturePlace.onPointerDown(event)) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  syncFurnitureOrbitLock();
}, true);

window.addEventListener("pointerdown", (event) => {
  if (!(event.target instanceof Element)) return;
  if (event.target.closest("#panel, #prints, #furniture-catalog, #share-dialog, #auth-dialog, button, input, select, label")) return;
  if (!tourActive) return;

  if (event.button === 2) {
    event.preventDefault();
    activeTour().jump();
    return;
  }
  if (event.button === 0 && tourFurniturePlace && tourFurniturePlace.onPointerDown(event)) {
    event.preventDefault();
    return;
  }
  if (tourLookEngaged) tryRequestTourPointerLock();
});

window.addEventListener("wheel", (event) => {
  if (event.target && event.target.closest && event.target.closest("#furn-tone")) return;
  if (!tourFurniturePlace || !canEditFurniture()) return;
  if (!tourFurniturePlace.isPlacing()) return;
  if (tourFurniturePlace.onWheel(event.deltaY)) event.preventDefault();
}, { passive: false });

tourButton.addEventListener("click", () => {
  if (tourMergeJob) cancelTourMerge();
  else if (tourActive) stopTour(true);
  else {
    // Захват курсора только из жеста. Поздний таймер браузер отклоняет,
    // и у края окна мышь перестаёт крутить взгляд.
    try { renderer.domElement.requestPointerLock?.(); } catch { /* жест уже кончился */ }
    requestTour();
  }
});

void (async () => {
  await setVariant(pendingVariant);
  // Восстановленный ракурс (в т.ч. пан ПКМ) не сбрасываем к якорю варианта.
  if (!restoredCamera && !_bootUserOrbited) placeCamera(viewVariant, "side");
  else saveView();
})();
dateInput.addEventListener("input", () => {
  updateTimeScaleMarks(true);
  applySun(geo);
  saveView();
});
timeInput.addEventListener("input", () => {
  if (tourActive) tourClockMin = minutesFromTimeInput();
  if (editTimeRunning) editClockMin = minutesFromTimeInput();
  applySun(geo);
  saveView();
});
timePlayBtn?.addEventListener("click", (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  if (tourActive) return;
  setEditTimeRunning(!editTimeRunning);
});
panel.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (!button.dataset.date && !button.dataset.min) return;
  if (button.dataset.date) dateInput.value = button.dataset.date;
  if (button.dataset.min) timeInput.value = button.dataset.min;
  if (button.dataset.date) updateTimeScaleMarks(true);
  if (tourActive) tourClockMin = minutesFromTimeInput();
  if (editTimeRunning) editClockMin = minutesFromTimeInput();
  applySun(geo);
  saveView();
});

function setView(kind) {
  if (tourActive) stopTour(false);
  placeCamera(viewVariant, kind);
}
document.getElementById("view-side").addEventListener("click", () => setView("side"));
document.getElementById("view-top").addEventListener("click", () => setView("top"));

document.getElementById("shot-btn")?.addEventListener("click", () => {
  const prevPr = renderer.getPixelRatio();
  const cssW = window.innerWidth;
  const cssH = window.innerHeight;
  // длинная сторона ≥3840 px (до 3× экрана), чтобы подписи читались
  const long = Math.max(cssW, cssH);
  const scale = Math.min(3, Math.max(2, 3840 / long));
  const shotW = Math.round(cssW * scale);
  const shotH = Math.round(cssH * scale);
  renderer.setPixelRatio(1);
  renderer.setSize(shotW, shotH, false);
  camera.aspect = cssW / cssH;
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const a = document.createElement("a");
  a.download = `house-${stamp}.jpg`;
  a.href = renderer.domElement.toDataURL("image/jpeg", 0.95);
  a.click();
  renderer.setPixelRatio(prevPr);
  renderer.setSize(cssW, cssH, true);
  camera.aspect = cssW / cssH;
  camera.updateProjectionMatrix();
});

document.getElementById("copy-url-btn")?.addEventListener("click", async () => {
  const btn = document.getElementById("copy-url-btn");
  const url = new URL(location.pathname, location.href);
  url.search = "";
  url.hash = "";
  const token = VARIANT_SHARE_TOKEN[viewVariant];
  if (token) url.searchParams.set("variants", token);
  if (!roofToggle.checked) url.searchParams.set("roof", "0");
  if (canopyToggle && !canopyToggle.checked) url.searchParams.set("canopy", "0");
  // Ракурс: позиция камеры + точка взгляда (OrbitControls target).
  url.searchParams.set("cam", camToken());
  const styleId = facadeSelect?.value;
  if (styleId && styleId !== "model") url.searchParams.set("style", styleId);
  const href = url.href;
  const done = (ok) => {
    if (!btn) return;
    const prev = btn.title;
    btn.title = ok ? "Ссылка скопирована" : "Не удалось скопировать";
    btn.setAttribute("aria-label", btn.title);
    setTimeout(() => {
      btn.title = prev;
      btn.setAttribute("aria-label", prev);
    }, 1600);
  };
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(href);
      done(true);
    } else {
      throw new Error("clipboard");
    }
  } catch {
    window.prompt("Ссылка на вариант", href);
    done(false);
  }
});

showSceneBusy("Настраиваем свет и небо…", 0.4);
applySun(geo);
restoreTimePlay();
requestAnimationFrame(() => {
  updateSceneBusy("Готово", 1);
  requestAnimationFrame(() => hideSceneBusy());
});

// Адаптивное разрешение: при просадке кадра снижаем pixelRatio ступенями,
// при запасе — возвращаем до исходного. Предметы и тени не трогаем —
// только чёткость картинки на слабых кадрах.
const PERF_PR_STEPS = IS_COARSE ? [0.75, 0.9, 1] : [0.9, 1, 1.1, 1.25, 1.5];
const PERF_PR_CAP = Math.min(window.devicePixelRatio || 1, IS_COARSE ? 1 : 1.5);
let _perfPrIdx = PERF_PR_STEPS.reduce((acc, v, i) => (v <= PERF_PR_CAP + 1e-6 ? i : acc), 0);
let _perfEmaMs = 16;
let _perfPrevNow = 0;
let _perfLastTune = 0;

/**
 * Раньше в туре резали карту солнца 2048→1024 (dispose map): тени на секунду
 * пропадали, потом появлялись слабее. Размер больше не меняем — только редкий bake.
 */
function applyTourShadowQuality(_on) {
  /* no-op: mapSize/dispose ломали дневные тени при входе в экскурсию */
}

function tuneRenderResolution(now) {
  if (_perfPrevNow) {
    const ms = now - _perfPrevNow;
    if (ms > 0 && ms < 250) _perfEmaMs = _perfEmaMs * 0.94 + ms * 0.06;
  }
  _perfPrevNow = now;
  // В туре DPR не трогаем вообще: setPixelRatio чистит canvas и на слабом GPU
  // выглядит как «пропало солнце»; hitch старта тура ещё и ронял ступень по EMA.
  if (tourActive) return;
  if (now - _perfLastTune < 2500) return;
  _perfLastTune = now;
  const cap = PERF_PR_CAP;
  let idx = _perfPrIdx;
  while (idx > 0 && PERF_PR_STEPS[idx] > cap + 1e-6) idx -= 1;
  if (_perfEmaMs > 26 && idx > 0) idx -= 1;
  else if (_perfEmaMs < 11.5 && idx < PERF_PR_STEPS.length - 1
    && PERF_PR_STEPS[idx + 1] <= cap + 1e-6) idx += 1;
  if (idx === _perfPrIdx && Math.abs(renderer.getPixelRatio() - PERF_PR_STEPS[idx]) < 1e-6) return;
  _perfPrIdx = idx;
  renderer.setPixelRatio(PERF_PR_STEPS[idx]);
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (!IS_LITE && renderer.shadowMap?.enabled) renderer.shadowMap.needsUpdate = true;
}

// Диагностика производительности (F2): FPS, время кадра, вызовы отрисовки,
// треугольники и самый долгий стопор главного потока.
const perfDiagEl = document.getElementById("perf-diag");
let _diagOn = false;
let _diagFrames = 0;
let _diagLastShow = 0;
let _diagMaxTask = 0;
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.duration > _diagMaxTask) _diagMaxTask = Math.round(e.duration);
    }
  }).observe({ type: "longtask", buffered: true });
} catch { /* нет longtask API */ }
window.addEventListener("keydown", (e) => {
  if (e.code !== "F2") return;
  e.preventDefault();
  _diagOn = !_diagOn;
  _diagFrames = 0;
  _diagLastShow = performance.now();
  _diagMaxTask = 0;
  if (perfDiagEl) perfDiagEl.hidden = !_diagOn;
});
function showPerfDiag(now) {
  if (!_diagOn || !perfDiagEl) return;
  _diagFrames += 1;
  if (now - _diagLastShow < 500) return;
  const secs = (now - _diagLastShow) / 1000 || 1;
  const fps = (_diagFrames / secs).toFixed(0);
  _diagFrames = 0;
  _diagLastShow = now;
  const info = renderer.info.render;
  perfDiagEl.textContent = `FPS ${fps} · кадр ${_perfEmaMs.toFixed(0)} мс · вызовов ${info.calls} · треуг. ${(info.triangles / 1000).toFixed(0)}k · масштаб ×${PERF_PR_STEPS[_perfPrIdx]} · стопор до ${_diagMaxTask} мс`;
}

let glOkFrames = 0;
function frame() {
  if (!glAlive) return;
  if (_holdFrameRender) {
    frameHandle = requestAnimationFrame(frame);
    return;
  }
  const heldDisplayLights = holdDisplayLightsForFrame();
  const now = performance.now();
  const rawDt = tourStamp ? Math.min(0.05, (now - tourStamp) / 1000) : 0;
  tourStamp = now;
  const dt = rawDt;
  if (tourActive) {
    // Движение — первым делом; шаг по реальному времени, иначе ход замедляется.
    if (!activeTour().step(dt)) {
      stopTour(true);
    } else {
      syncTourCameraNear(false);
      syncTourHud(dt);
      if (tourFurniturePlace) tourFurniturePlace.tick(dt);
      placeTourFollowCeilingLight();
      // После посадки: EDT с мебелью — только через schedule (не sync в rAF).
      if (!activeTour().entryFlight && activeTour().navDeferred) {
        scheduleDeferredTourNav();
      }
      pumpTourBootJobs(3.2);
      const lightFrozen = performance.now() < tourLightFreezeUntil;
      // ×60: 1 мин реального ≈ 1 час суток (полный цикл ~24 мин)
      if (tourClockMin == null) tourClockMin = minutesFromTimeInput();
      if (lightFrozen) {
        // Держим то же время/солнце/тени, что были в осмотре.
        if (tourClockMinFrozen != null) tourClockMin = tourClockMinFrozen;
        // Жёстко: чужой код (boot/resize) не должен печь тени во freeze.
        if (renderer.shadowMap) renderer.shadowMap.needsUpdate = false;
      } else {
        // Только что вышли из freeze: не печь тени из‑за дельты влёта.
        if (tourClockMinFrozen != null) {
          tourClockMinFrozen = null;
          _tourShadowCam.copy(camera.position);
          _tourShadowCamInit = true;
          tourShadowAge = 0;
          if (renderer.shadowMap) renderer.shadowMap.needsUpdate = false;
        }
        tourClockMin = (tourClockMin + dt * (TOUR_TIME_SCALE / 60)) % 1440;
        tourSunAge += dt;
        if (tourSunAge >= TOUR_SUN_PERIOD) {
          tourSunAge = 0;
          applySun(geo);
        }
        tourShadowAge += dt;
        {
          const camMoved = !_tourShadowCamInit
            || camera.position.distanceToSquared(_tourShadowCam) > 0.0225; // ~15 см
          const due = camMoved
            ? tourShadowAge >= TOUR_SHADOW_PERIOD
            : tourShadowAge >= TOUR_SHADOW_IDLE_PERIOD;
          if (due) {
            tourShadowAge = 0;
            const lookBusy = performance.now() < tourLookBurstUntil;
            if (!tourBootJobs.length && !lookBusy) {
              // В очередь, не в этот кадр: один источник снимет pumpOneTourShadow.
              enqueueTourShadowRefresh();
              _tourShadowCam.copy(camera.position);
              _tourShadowCamInit = true;
            } else {
              // Мышь/boot — отложить постановку в очередь, не ронять боковой поворот.
              tourShadowAge = TOUR_SHADOW_PERIOD - 0.08;
            }
          }
        }
      }
      tourClockUiAge += dt;
      if (!lightFrozen && tourClockUiAge >= TOUR_CLOCK_UI_PERIOD) {
        tourClockUiAge = 0;
        const dayMin = ((tourClockMin % 1440) + 1440) % 1440;
        const clockH = Math.floor(dayMin / 60) % 24;
        const clockM = Math.floor(dayMin % 60);
        clock.textContent = `${String(clockH).padStart(2, "0")}:${String(clockM).padStart(2, "0")}`;
      }
      tourSliderAge += dt;
      if (!lightFrozen && tourSliderAge >= TOUR_SLIDER_PERIOD) {
        tourSliderAge = 0;
        timeInput.value = String(Math.round(tourClockMin));
      }
    }
  } else {
    pumpTourFurnitureMerge();
    if (tourHud && !tourHud.hidden) tourHud.hidden = true;
    if (tourFurniturePlace) tourFurniturePlace.tick(dt);
    if (controls.enabled) controls.update();
    // Очередь после stopTour (тени/section-cut) — тоже с бюджетом.
    pumpTourBootJobs(3.2);
    tickEditTime(dt);
  }
  pumpInteriorLightJobs(4.5);
  // Плафоны внутри — только если камера в доме (иначе «висят за восточной стеной»).
  for (const lamp of roomCeilingLights) {
    if (lamp.userData?.fixture) syncFixtureGlow(lamp);
  }
  // Ночной watchdog: оконный Spot в проёме снова гасим.
  // Не трогать castShadow на потолке (nightSrcUuid) — иначе пропадают тени мебели.
  {
    const el = typeof sunElevation === "number" ? sunElevation : 20;
    if ((4 - el) / 8 > NIGHT_SET_K) {
      for (const spot of activeDaylightSpotLights()) {
        if (spot.castShadow && spot.userData?.nightSrcUuid) continue;
        if (spot.userData?.windowHome && (spot.intensity > 1e-3 || daylightSpotStillAtWindow(spot))) {
          parkWindowDaylightSpot(spot);
        }
      }
    }
  }
  // Не выходить за небесный купол (осмотр и экскурсия).
  {
    const [cx, cz] = clampInsideSkyDome(camera.position.x, camera.position.z, 6);
    camera.position.x = cx;
    camera.position.z = cz;
    const roofY = skyDomeHeightAt(cx, cz) - 2.5;
    if (camera.position.y > roofY) camera.position.y = roofY;
    if (!tourActive) {
      const [tx, tz] = clampInsideSkyDome(controls.target.x, controls.target.z, 10);
      controls.target.x = tx;
      controls.target.z = tz;
    }
  }
  tuneRenderResolution(now);
  syncUnderDiskFog();
  syncDiskWorldLayers();
  pumpOneTourShadow();
  if (spaceTurtleApi) spaceTurtleApi.tick(dt);
  try {
    try {
      tourGirl?.update(camera, dt, tourActive && !activeTour()?.entryFlight);
    } catch (err) { console.warn("girl", err); }
    refreshGirlShadow(now);
    try { mirrorReflect.update(); } catch (err) { console.warn("mirror", err); }
    renderer.render(scene, camera);
    if (heldDisplayLights) restoreCompileLightsAfterFrame();
    // На Android/SwiftShader getError() часто «липкий» ложный — не гасить сцену оверлеем.
    // Реальная смерть контекста — webglcontextlost.
    if (IS_LITE && glOkFrames < 3) {
      const gl = renderer.getContext();
      if (gl) {
        let ge = gl.getError();
        let n = 0;
        while (ge && n < 8) { ge = gl.getError(); n += 1; }
      }
    }
    showPerfDiag(now);
    if (glOkFrames < 8) {
      glOkFrames += 1;
      if (glOkFrames === 8) sessionStorage.removeItem(GL_RETRY_KEY);
    }
  } catch (err) {
    if (heldDisplayLights) restoreCompileLightsAfterFrame();
    glAlive = false;
    console.warn("render failed", err);
    showGlBlocked(String(err?.message || err));
    return;
  }
  frameHandle = requestAnimationFrame(frame);
}
frameHandle = requestAnimationFrame(frame);
syncTourButton();

window.__house = {
  camera,
  controls,
  scene,
  renderer,
  THREE,
  planToWorld,
  worldToPlan,
  tour: () => activeTour(),
  startTour: (pose, opts) => requestTour(pose, opts),
  stopTour: () => stopTour(true),
  getVariant: () => viewVariant,
  collectFurnWalk: () => tourFurniturePlace?.collectWalkPolys?.() || [],
  refreshTourFurnitureObstacles: () => refreshTourFurnitureObstacles(),
  tourFurnObstacleCount: () => activeTour()?.countObstacles?.("furn-wall") ?? -1,
  navPrewarmed: () => !!activeTour()?.navPrewarmed,
  scheduleTourNavPrewarm: () => scheduleTourNavPrewarm(0),
  mirrors: () => mirrorReflect.stats(),
};
furnitureCatalogApi = mountFurnitureCatalog({
  lite: IS_LITE,
  // Один WebGL-контекст на всю страницу — второй у каталога ломал телефон (context blocked).
  sharedRenderer: renderer,
  // Превью берут модели из общего воркерного кэша расстановки, а не разбирают GLB сами.
  loadModelScene: (file, itemId) => tourFurniturePlace.loadModelShared(file, itemId),
  onPick: (item) => {
    if (tourFurniturePlace) tourFurniturePlace.beginPlace(item);
  },
  onReady: (items) => {
    if (tourFurniturePlace) {
      tourFurniturePlace.setCatalog(items);
      tourFurniturePlace.loadVariant();
    }
  },
  onBlockWalkChange: (id, blockWalk) => {
    try {
      tourFurniturePlace?.setItemBlockWalk?.(id, blockWalk);
      refreshTourFurnitureObstacles();
    } catch (err) { console.warn(err); }
  },
  onOpenChange: (open) => {
    if (open && tourFurniturePlace?.warmEntireCatalog) {
      // Тихий прогрев только по открытию каталога — не по focus/idle вкладки.
      tourFurniturePlace.warmEntireCatalog({ quiet: true }).catch(() => {});
      spaceTurtleApi?.ensureLoaded?.().catch?.(() => {});
    }
    if (!tourActive) {
      syncFurnitureOrbitLock();
      if (open) {
        setTourFurnHint(
          canEditFurniture()
            ? "Каталог: клик — вставка (крыша снята) · Esc / M — закрыть"
            : "Каталог: для вставки снимите крышу (осмотр, не экскурсия) · Esc / M — закрыть",
          "idle",
        );
      } else if (tourFurniturePlace) {
        tourFurniturePlace.tick(0);
      } else {
        setTourFurnHint("", "off");
      }
      return;
    }
    if (open) {
      tourUiPause = true;
      lookPtr = null;
      if (document.pointerLockElement) document.exitPointerLock();
      setTourFurnHint(
        "Каталог: расстановка мебели — только в осмотре без крыши · Esc / M — закрыть",
        "idle",
      );
      return;
    }
    tourUiPause = false;
    tourLookIgnoreUntil = performance.now() + 200;
    lookPtr = null;
    if (tourFurniturePlace) tourFurniturePlace.tick(0);
    renderer.domElement.requestPointerLock?.();
  },
});
characterCatalogApi = mountCharacterCatalog({
  sharedRenderer: renderer,
  characters: tourGirl?.characters?.() || [],
  getSelected: () => tourGirl?.getCharacter?.() || "sophie",
  onPick: (item) => {
    if (!tourGirl?.setCharacter || !item?.id) return;
    void tourGirl.setCharacter(item.id);
  },
  onOpenChange: (open) => {
    if (!tourActive) return;
    if (open) {
      tourUiPause = true;
      lookPtr = null;
      if (document.pointerLockElement) document.exitPointerLock();
      return;
    }
    tourUiPause = false;
    tourEscNestUntil = performance.now() + 500;
    tourLookIgnoreUntil = performance.now() + 200;
    lookPtr = null;
    renderer.domElement.requestPointerLock?.();
  },
});
if (window.houseAuthor?.onChange) {
  window.houseAuthor.onChange(() => furnitureCatalogApi?.syncBlockWalkEditable?.());
}

// M вне экскурсии тоже открывает каталог (если фокус не в поле ввода)
window.addEventListener("keydown", (event) => {
  if (tourActive) return;
  if (event.code !== "KeyM" || event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.target instanceof Element && event.target.closest("input, textarea, select")) return;
  if (furnitureCatalogApi?.isOpen()) {
    event.preventDefault();
    furnitureCatalogApi.setOpen(false);
    return;
  }
  event.preventDefault();
  furnitureCatalogApi?.setOpen(true);
});

window.addEventListener("keydown", (event) => {
  if (tourActive) return;
  if (event.code !== "KeyP" || event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.target instanceof Element && event.target.closest("input, textarea, select")) return;
  if (characterCatalogApi?.isOpen()) {
    event.preventDefault();
    characterCatalogApi.setOpen(false);
    return;
  }
  event.preventDefault();
  characterCatalogApi?.setOpen(true);
});

(function mountStyleExamples() {
  const button = document.getElementById("style-examples-btn");
  if (!button) return;
  button.addEventListener("click", () => {
    saveView();
    const variants = compactVariantsQuery(new URLSearchParams(location.search).get("variants"));
    const next = new URLSearchParams();
    if (variants) next.set("variants", variants);
    // back — если каталог открыли без opener (прямая ссылка).
    next.set("back", location.pathname + (variants ? `?variants=${variants}` : ""));
    const url = new URL("style-examples.html?" + next.toString(), location.href).href;
    // Именованная вкладка через <a target> — модель не выгружается, без пауз и _gate.
    if (!window.name) window.name = "house-light-viewer";
    const link = document.createElement("a");
    link.href = url;
    link.target = "house-style-examples";
    link.rel = "opener";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
  });
})();

(function mountShareLink() {
  const button = document.getElementById("share-link-btn");
  const dialog = document.getElementById("share-dialog");
  const list = document.getElementById("share-variants");
  const preview = document.getElementById("share-preview");
  const status = document.getElementById("share-status");
  const cancel = document.getElementById("share-cancel");
  const copy = document.getElementById("share-copy");
  if (!button || !dialog || !list || !preview || !status || !cancel || !copy) return;

  const choices = [
    { id: "v2", label: "Вариант A" },
    { id: "d2", label: "Вариант A2" },
    { id: "vb", label: "Вариант Б" },
    { id: "vc", label: "Вариант В" },
    { id: "vd1", label: "Вариант Д1" },
    { id: "vd3", label: "Вариант Д3" },
    { id: "vd4", label: "Вариант Д4" },
    { id: "vd6", label: "Вариант Д6" },
    { id: "v31", label: "Вариант 3.1" },
    { id: "v31a", label: "Вариант 3.1a" },
    { id: "v31b", label: "Вариант 3.1b" },
    { id: "v31c", label: "Вариант 3.1c" },
    { id: "v31d", label: "Вариант 3.1d" },
  ];

  list.innerHTML = "";
  for (const choice of choices) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = choice.id;
    input.dataset.shareVariant = choice.id;
    label.appendChild(input);
    label.appendChild(document.createTextNode(choice.label));
    list.appendChild(label);
  }

  function selectedIds() {
    return Array.from(list.querySelectorAll("input[type='checkbox']:checked"))
      .map((node) => node.value)
      .filter((id) => VARIANT_SHARE_TOKEN[id]);
  }

  function shareUrl() {
    const tokens = selectedIds().map((id) => VARIANT_SHARE_TOKEN[id]);
    const url = new URL(location.pathname, location.href);
    url.search = "";
    url.hash = "";
    if (tokens.length) url.searchParams.set("variants", tokens.join(","));
    if (!roofToggle.checked) url.searchParams.set("roof", "0");
    if (canopyToggle && !canopyToggle.checked) url.searchParams.set("canopy", "0");
    url.searchParams.set("cam", camToken());
    const styleId = facadeSelect?.value;
    if (styleId && styleId !== "model") url.searchParams.set("style", styleId);
    return url.href;
  }

  function refreshPreview() {
    preview.textContent = shareUrl();
  }

  function openDialog() {
    const pinned = allowedVariants && allowedVariants.length ? allowedVariants : null;
    list.querySelectorAll("input[type='checkbox']").forEach((input) => {
      if (pinned) input.checked = pinned.includes(input.value);
      else input.checked = input.value === viewVariant;
    });
    status.textContent = "";
    refreshPreview();
    dialog.hidden = false;
  }

  function closeDialog() {
    dialog.hidden = true;
  }

  function syncAuthor(author) {
    button.hidden = !author;
    if (!author) closeDialog();
  }

  list.addEventListener("change", refreshPreview);
  button.addEventListener("click", () => {
    if (!window.houseAuthor || !window.houseAuthor.isAuthor) {
      if (window.houseAuthor) window.houseAuthor.openLogin();
      return;
    }
    openDialog();
  });
  cancel.addEventListener("click", closeDialog);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) closeDialog();
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dialog.hidden) {
      event.preventDefault();
      closeDialog();
    }
  });
  copy.addEventListener("click", async () => {
    if (!window.houseAuthor || !window.houseAuthor.isAuthor) {
      if (window.houseAuthor) window.houseAuthor.openLogin();
      return;
    }
    const url = shareUrl();
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        throw new Error("clipboard");
      }
      status.textContent = "Ссылка скопирована";
    } catch {
      window.prompt("Ссылка на модель", url);
      status.textContent = "Скопируйте ссылку из окна";
    }
  });
  if (window.houseAuthor) {
    syncAuthor(window.houseAuthor.isAuthor);
    window.houseAuthor.onChange(syncAuthor);
  } else {
    button.hidden = true;
  }
})();

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  // setSize чистит drawing buffer; тени — отдельные RT, но на части GPU
  // после resize карта «пустая» до bake.
  if (!IS_LITE && renderer.shadowMap?.enabled) renderer.shadowMap.needsUpdate = true;
});

/** ?makethumbs=1 — рендер миниатюр всех стилей на 3.1c с юга → style-thumbs/*.jpg */
async function makeStyleThumbs() {
  if (!window.houseAuthor?.isAuthor) {
    console.warn("makethumbs: нужен авторский режим");
    return;
  }
  const hide = [panel, document.getElementById("shot-btn"), document.getElementById("copy-url-btn"),
    document.getElementById("auth-badge"), document.getElementById("prints"),
    document.getElementById("menu-toggle")].filter(Boolean);
  const prev = hide.map((el) => el.style.visibility);
  hide.forEach((el) => { el.style.visibility = "hidden"; });
  const prevRoof = roofToggle.checked;
  roofToggle.checked = true;
  showRoofs(true);
  await setVariant("v31c");
  // Южный фасад 3.1c: камера с юга, чуть сбоку, взгляд на север к дому.
  const [te, tn] = planToWorld(5.2, 9.0);
  const [ce, cn] = planToWorld(1.5, -9.5);
  controls.target.set(te, 2.3, tn);
  camera.position.set(ce, 6.2, cn);
  controls.update();
  dateInput.value = "2026-06-21";
  timeInput.value = "790";
  applySun(geo);
  const cssW = window.innerWidth;
  const cssH = window.innerHeight;
  const shotW = 480;
  const shotH = 320;
  // Только стили без каталожного фото (нумерованные 1–30).
  const ids = FACADE_CHOICES
    .filter((c) => c.id !== "model" && !c.thumb)
    .map((c) => c.id);
  let done = 0;
  for (const id of ids) {
    facadeSelect.value = id;
    syncFacadeCards();
    applyFacadeStyle(scene, id);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    renderer.setPixelRatio(1);
    renderer.setSize(shotW, shotH, false);
    camera.aspect = shotW / shotH;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    const jpeg = renderer.domElement.toDataURL("image/jpeg", 0.88);
    const res = await fetch(`/api/thumb/${encodeURIComponent(id)}`, {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jpeg }),
    });
    if (!res.ok) console.warn("thumb fail", id, res.status);
    done += 1;
    document.title = `thumbs ${done}/${ids.length}`;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(cssW, cssH, true);
  camera.aspect = cssW / cssH;
  camera.updateProjectionMatrix();
  roofToggle.checked = prevRoof;
  showRoofs(prevRoof);
  hide.forEach((el, i) => { el.style.visibility = prev[i] || ""; });
  const url = new URL(location.href);
  url.searchParams.delete("makethumbs");
  history.replaceState(null, "", url);
  document.title = "Свет дома, Абрикосовая 22";
  console.log("makethumbs done", done);
  location.reload();
}

// Ссылка с позой (L в экскурсии): сразу в экскурсию с места/угла/времени из URL.
// Задержка — чтобы каталог мебели и ленивые коллайдеры успели подняться.
if (tourPoseFromUrl) {
  window.setTimeout(() => {
    if (!tourActive && tourPoseFromUrl) requestTour(tourPoseFromUrl);
  }, 400);
}

window.makeStyleThumbs = makeStyleThumbs;
// Флаг читаем сразу: writeViewQuery потом вычищает search.
const MAKE_STYLE_THUMBS = new URLSearchParams(location.search).get("makethumbs") === "1";
if (MAKE_STYLE_THUMBS) {
  window.setTimeout(async () => {
    const t0 = Date.now();
    while (!window.houseAuthor?.isAuthor && Date.now() - t0 < 8000) {
      await new Promise((r) => setTimeout(r, 150));
    }
    try {
      await makeStyleThumbs();
    } catch (err) {
      console.error(err);
    }
  }, 400);
}

