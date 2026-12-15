// Расстановка мебели: только осмотр со снятой крышей (не «Экскурсия»).
// Клик — выбор; Shift/Ctrl+клик — группа; E/C/X — правка/копия/удаление; Enter/Esc — фиксация/отмена.
import * as THREE from "three";
import { GLTFLoader } from "./vendor/GLTFLoader.js";
import { MeshoptDecoder } from "./vendor/meshopt_decoder.module.js";
import { selectVisibleParts, selectFootParts, isGeometricHelper } from "./furniture-visible-bounds.js?v=4";
import { prepareCarModel, isCarCatalogId } from "./car-prepare.js?v=7";
import { prepareMirrorFurniture, needsMirrorPrep } from "./furniture-mirror-prep.js?v=2";
import { prepareTvModel, isTvCatalogId, tickTvCartoon } from "./tv-cartoon.js?v=8";
import {
  prepareMonitorModel,
  isMonitorCatalogId,
  tickMonitorCartoon,
} from "./monitor-cartoon.js?v=7";
import {
  parseGlbInWorker,
  unpackGlbPayload,
  glbWorkerAvailable,
} from "./glb-parse-client.js?v=6";

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
// meshopt decode на запасном main-path — тоже в worker'ы decoder'а
try {
  if (typeof MeshoptDecoder.useWorkers === "function") {
    MeshoptDecoder.useWorkers(Math.min(2, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)));
  }
} catch {
  /* ignore */
}
const cache = new Map();
const HINT_IDLE_TOUR =
  "WASD / стрелки — ход · мышь — взгляд · −/= — узкий/широкий фокус · 1–9 — скорость · L — ссылка на позу · Esc — стоп · мебель — только в осмотре без крыши";
const HINT_IDLE_VIEW =
  "M — каталог · клик — выбор · Shift/Ctrl+клик — группа · E — правка · C — копия · X — удалить · H — равная высота · J — равная ширина · L — ссылка на сцену · Ctrl+Z";
const HINT_PLACE_TOUR =
  "←↑↓→ — двигать · Home/End — вращать · Insert — зеркалить право-лево · Delete — зеркалить перед-зад · PgUp/PgDown — поднимать/опускать · < > — масштаб · [ ] — ширина · - = — высота · Enter · Esc · Ctrl+Z";
const HINT_PLACE_AIM =
  "Мышь — точка · < > — масштаб · клик или Enter — в правку · Esc — отмена";
const HINT_PLACE_VIEW =
  "←↑↓→ — двигать · Home/End — вращать · Insert — зеркалить право-лево · Delete — зеркалить перед-зад · PgUp/PgDown — поднимать/опускать · < > — масштаб · [ ] — ширина · - = — высота · Enter — зафиксировать · Esc";
const HINT_PLACE_GROUP =
  "Группа: ←↑↓→ — двигать · Home/End — вращать · Insert — зеркалить право-лево · Delete — зеркалить перед-зад · < > — масштаб · [ ] — ширина · - = — высота · H — равная высота · J — равная ширина · Enter · Esc";
const HINT_SELECT_VIEW =
  "Выбрано · E — правка · C — копия · X — удалить · H — равная высота · J — равная ширина · клик — сменить · Shift/Ctrl+клик — группа · Esc — снять";
const HINT_DELETE_TOUR =
  "Удаление мебели — только в осмотре без крыши";
const HINT_EDIT_TOUR =
  "Правка мебели — только в осмотре без крыши";
const HINT_COPY_TOUR =
  "Копия мебели — только в осмотре без крыши";
const HINT_DELETE_VIEW = HINT_SELECT_VIEW;
const HINT_EDIT_VIEW = HINT_SELECT_VIEW;
const HINT_COPY_VIEW = HINT_SELECT_VIEW;

const STEP = 1.35; // м/с
const LIFT_STEP = 0.9; // м/с вдоль стены
const WALL_MAX_H = 2.55;

/** bump при strip/optimize/pack GLB — иначе браузер держит старый хелпер ±1 м (W08). */
const FURN_GLB_V = 18;

function fileUrl(file) {
  const u = new URL("./furniture/" + file, import.meta.url);
  u.searchParams.set("v", String(FURN_GLB_V));
  return u.href;
}

const GLB_CACHE = "house-furn-glb-v1";
const PACK_CACHE = "house-furn-pack-v1";
/** path → ArrayBuffer из HLFP-пакета (без сети). */
const packBufMap = new Map();
let packEnsure = null;

function parseGlbBufferMain(buf) {
  const basePath = new URL("./furniture/", import.meta.url).href;
  return new Promise((resolve, reject) => {
    loader.parse(buf, basePath, (gltf) => resolve(gltf.scene), reject);
  });
}

/** Prefers Web Worker parse; falls back to main-thread GLTFLoader. */
async function parseGlbBuffer(buf) {
  const basePath = new URL("./furniture/", import.meta.url).href;
  if (glbWorkerAvailable()) {
    try {
      const payload = await parseGlbInWorker(buf, basePath);
      return await unpackGlbPayload(payload, {
        chunk: 8,
        yieldFn: () => yieldToInput(),
      });
    } catch (err) {
      console.warn("glb worker parse → main", err?.message || err);
    }
  }
  return parseGlbBufferMain(buf);
}

/**
 * Разобрать HLFP v1 → packBufMap сразу.
 * Per-file Cache Storage — в фоне (не ждать 114 put на refresh).
 */
function hydrateFurnPack(buf, { mirrorToCache = true } = {}) {
  const u8 = new Uint8Array(buf);
  if (u8.byteLength < 12) throw new Error("furn-pack too small");
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  if (magic !== "HLFP") throw new Error(`furn-pack magic ${magic}`);
  const view = new DataView(buf);
  const ver = view.getUint32(4, true);
  if (ver !== 1) throw new Error(`furn-pack ver ${ver}`);
  const count = view.getUint32(8, true);
  let o = 12;
  const index = [];
  for (let i = 0; i < count; i++) {
    const pathLen = view.getUint16(o, true); o += 2;
    const pathBytes = u8.subarray(o, o + pathLen); o += pathLen;
    const file = new TextDecoder().decode(pathBytes);
    const size = view.getUint32(o, true); o += 4;
    index.push({ file, size });
  }
  for (const { file, size } of index) {
    const slice = buf.slice(o, o + size);
    o += size;
    packBufMap.set(file, slice);
  }
  if (mirrorToCache && typeof caches !== "undefined") {
    // не блокируем parse/spawn
    (async () => {
      try {
        const store = await caches.open(GLB_CACHE);
        for (const { file } of index) {
          const slice = packBufMap.get(file);
          if (!slice) continue;
          const url = fileUrl(file);
          const hit = await store.match(url);
          if (hit) continue;
          await store.put(
            url,
            new Response(slice, { headers: { "Content-Type": "model/gltf-binary" } }),
          );
        }
      } catch (err) {
        console.warn("furn pack mirror", err);
      }
    })();
  }
  return count;
}

/** Скачать pack целиком в память (с ретраями). Cache.put — только от готового буфера. */
async function fetchFurnPackBuffer(packUrl, tries = 3) {
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(packUrl.href, { cache: "no-store" });
      if (!res.ok) throw new Error(`furn-pack ${res.status}`);
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 12) throw new Error("furn-pack too small");
      const headers = new Headers(res.headers);
      if (!headers.has("Content-Type")) {
        headers.set("Content-Type", "application/octet-stream");
      }
      return { buf, headers };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
  }
  throw lastErr || new Error("furn-pack fetch failed");
}

/**
 * Один fetch furn-pack.bin → Cache Storage + packBufMap.
 * Без пакета — false, дальше per-file fetch.
 */
function ensureFurnPack() {
  if (packEnsure) return packEnsure;
  packEnsure = (async () => {
    try {
      const manUrl = new URL("./furniture/furn-pack.json", import.meta.url);
      manUrl.searchParams.set("v", String(FURN_GLB_V));
      const manRes = await fetch(manUrl.href);
      if (!manRes.ok) return false;
      const man = await manRes.json();
      const packUrl = new URL("./furniture/furn-pack.bin", import.meta.url);
      packUrl.searchParams.set("v", String(man.sha256 || man.glbV || FURN_GLB_V));
      let buf = null;
      let fromPackCache = false;
      if (typeof caches !== "undefined") {
        const pstore = await caches.open(PACK_CACHE);
        const cres = await pstore.match(packUrl.href);
        if (cres) {
          buf = await cres.arrayBuffer();
          fromPackCache = true;
        }
      }
      if (!buf || buf.byteLength < 12) {
        const got = await fetchFurnPackBuffer(packUrl, 3);
        buf = got.buf;
        if (typeof caches !== "undefined") {
          try {
            const pstore = await caches.open(PACK_CACHE);
            await pstore.put(packUrl.href, new Response(buf.slice(0), { headers: got.headers }));
            fromPackCache = true;
          } catch (err) {
            console.warn("furn pack cache put", err);
          }
        }
      }
      const n = hydrateFurnPack(buf, { mirrorToCache: true });
      console.info(`furn-pack: ${n} models ready${fromPackCache ? " (pack cache)" : ""}`);
      return true;
    } catch (err) {
      console.warn("furn pack", err);
      return false;
    }
  })();
  return packEnsure;
}

/** Разобрать GLB в cache (без clone). Parse синхронный — yield до и после. */
function ensureModelCached(file) {
  const hit = cache.get(file);
  if (hit) return hit;
  const url = fileUrl(file);
  const job = (async () => {
    await ensureFurnPack();
    const packed = packBufMap.get(file);
    const softYield = async () => {
      await yieldToInput();
      // Под blocking один macrotask хватает; иначе ещё кадр для орбиты.
      if (!sceneBusyBlocking()) await yieldFrame();
    };
    if (packed) {
      await softYield();
      const scene = await parseGlbBuffer(packed);
      if (sceneBusyBlocking()) await yieldToInput();
      else await yieldAfterHeavy(1);
      return scene;
    }
    let buf = null;
    try {
      if (typeof caches !== "undefined") {
        const store = await caches.open(GLB_CACHE);
        let res = await store.match(url);
        if (!res) {
          res = await fetch(url);
          if (res.ok) await store.put(url, res.clone());
          else throw new Error(`furn ${res.status}`);
        }
        buf = await res.arrayBuffer();
      }
    } catch (err) {
      console.warn("furn cache", file, err);
    }
    if (buf) {
      await softYield();
      const scene = await parseGlbBuffer(buf);
      if (sceneBusyBlocking()) await yieldToInput();
      else await yieldAfterHeavy(1);
      return scene;
    }
    await softYield();
    const scene = await new Promise((resolve, reject) => {
      loader.load(url, (gltf) => resolve(gltf.scene), undefined, reject);
    });
    if (sceneBusyBlocking()) await yieldToInput();
    else await yieldAfterHeavy(1);
    return scene;
  })();
  cache.set(file, job);
  return job;
}

/** Клон из уже разобранной сцены (+ prepare авто/ТВ/зеркало/мониторы). */
function clonePrepared(scene, file, itemId = null, opts = {}) {
  const clone = scene.clone(true);
  const id = itemId || "";
  if (isCarCatalogId(id) || /Y01|Y02|geely|coolray|mazda/i.test(file + id)) {
    prepareCarModel(clone, id || file);
  }
  if (isTvCatalogId(id) || /E0[123]|flat-screen-tv/i.test(file + id)) {
    prepareTvModel(clone, id || file);
  }
  if (
    isMonitorCatalogId(id) ||
    /F1[012]|laptop|monitor|27-inch|24-inch|15-6-inch/i.test(file + id)
  ) {
    prepareMonitorModel(clone, id || file, { preview: !!opts.preview });
  }
  if (needsMirrorPrep(id || file)) prepareMirrorFurniture(clone, null);
  return clone;
}

/**
 * GLB из кэша → clone.
 * opts.yieldBeforeClone — пауза перед sync clone (по умолчанию true для одиночных вставок).
 * opts.preview — каталог: мониторы на общий канал, без слотов расстановки.
 */
async function loadModel(file, itemId = null, opts = {}) {
  const scene = await ensureModelCached(file);
  if (opts.yieldBeforeClone !== false) await yieldFrame();
  return clonePrepared(scene, file, itemId, opts);
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout ${ms}ms ${label || ""}`.trim())), ms);
    promise.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

/** Вкладка скрыта или окно без фокуса — rAF стопорится/1 Гц, прогрев «замирает». */
function pageHidden() {
  return typeof document !== "undefined" && (document.hidden || !document.hasFocus());
}

/** Кадр у неактивного окна не приходит. MessageChannel не режется таймером фона. */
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

/** Blocking-оверлей закрывает сцену — rAF не нужен и только тормозит parse/spawn. */
function sceneBusyBlocking() {
  if (typeof document === "undefined") return false;
  const el = document.getElementById("scene-busy");
  return !!(el && !el.hidden && el.classList.contains("blocking"));
}

function yieldFrame() {
  if (pageHidden() || sceneBusyBlocking()) return yieldMacrotask();
  return new Promise((r) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => r());
    else setTimeout(r, 16);
  });
}

/**
 * Корень только из уже собранных мешей: compile() не должен заново
 * обходить детей и весь дом на каждый кусок.
 */
function meshesAsCompileRoot(meshes) {
  return {
    traverse(fn) {
      for (let i = 0; i < meshes.length; i++) fn(meshes[i]);
    },
  };
}

/**
 * Шейдеры мебели — короткими кусками, со светом настоящей сцены.
 * Один compile() на всё сразу держит UI, пока строятся все программы.
 * Кусок дольше ~12 мс отдаёт кадр, чтобы орбита и кнопки жили.
 * targetScene — сцена дома: иначе программы без ламп, и первый кадр
 * собирает их заново уже со всеми светильниками.
 */
async function compileObjectsSliced(renderer, camera, targetScene, root, onStep) {
  if (!renderer || typeof renderer.compile !== "function" || !camera || !targetScene || !root) return;
  const meshes = [];
  root.traverse((obj) => {
    if (obj.isMesh || obj.isPoints || obj.isLine || obj.isSprite) meshes.push(obj);
  });
  if (!meshes.length) return;
  // Вкладка скрыта или blocking-оверлей: орбита недоступна — один compileAsync, без нарезки.
  if (pageHidden() || sceneBusyBlocking()) {
    try {
      if (typeof renderer.compileAsync === "function") {
        await renderer.compileAsync(meshesAsCompileRoot(meshes), camera, targetScene);
      } else {
        renderer.compile(meshesAsCompileRoot(meshes), camera, targetScene);
      }
    } catch { /* ignore */ }
    if (typeof onStep === "function") onStep(meshes.length, meshes.length);
    return;
  }
  // scheduler.yield отдаёт ввод, но может не пустить кадр — орбита тогда стоит.
  // Кадр между кусками: controls.update и отрисовка успевают.
  const budget = 12;
  let i = 0;
  while (i < meshes.length) {
    const batch = [];
    const t0 = performance.now();
    while (i < meshes.length) {
      batch.push(meshes[i]);
      try { renderer.compile(meshesAsCompileRoot([meshes[i]]), camera, targetScene); } catch { /* битый материал не стопорит остальные */ }
      i += 1;
      if (performance.now() - t0 >= budget) break;
    }
    if (typeof onStep === "function") onStep(i, meshes.length);
    // Линковка этого куска — в фоне; poll не держит поток. Кадр — чтобы орбита шла.
    if (typeof renderer.compileAsync === "function") {
      try { await renderer.compileAsync(meshesAsCompileRoot(batch), camera, targetScene); } catch { /* ignore */ }
    }
    await yieldFrame();
  }
}

/** Залить текстуры мелкими порциями, пока мебель ещё скрыта. */
const FURN_MAP_KEYS = ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap", "bumpMap", "alphaMap"];
async function warmPlacedTextures(root, renderer, onStep) {
  if (!renderer || typeof renderer.initTexture !== "function" || !root) return;
  const textures = [];
  const seen = new Set();
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat) continue;
      for (const key of FURN_MAP_KEYS) {
        const val = mat[key];
        if (!val || !val.isTexture || seen.has(val.uuid)) continue;
        seen.add(val.uuid);
        textures.push(val);
      }
    }
  });
  if (!textures.length) {
    if (typeof onStep === "function") onStep(0, 0);
    return;
  }
  if (typeof onStep === "function") onStep(0, textures.length);
  const budget = sceneBusyBlocking() ? 28 : 10;
  let t0 = performance.now();
  for (let i = 0; i < textures.length; i++) {
    try { renderer.initTexture(textures[i]); } catch { /* одна битая карта не стопорит остальные */ }
    const last = i + 1 === textures.length;
    if (last || performance.now() - t0 >= budget) {
      if (typeof onStep === "function") onStep(i + 1, textures.length);
      if (!last) {
        await yieldFrame();
        t0 = performance.now();
      }
    }
  }
}

/** Отдать очередь вводу/рендеру (Chrome scheduler.yield), иначе кадр. */
function yieldToInput() {
  if (pageHidden() || sceneBusyBlocking()) return yieldMacrotask();
  if (typeof scheduler !== "undefined" && typeof scheduler.yield === "function") {
    return scheduler.yield();
  }
  return yieldFrame();
}

/** Два+ кадра — чтобы DOM/busy успели отрисоваться до следующего sync parse. */
async function yieldPaint(frames = 2) {
  if (pageHidden()) {
    await yieldMacrotask();
    return;
  }
  const n = Math.max(1, frames | 0);
  for (let i = 0; i < n; i++) await yieldFrame();
}

/** Ждём idle (или таймаут), чтобы прогрев не душил UI / слайдер времени. */
function yieldIdle(ms = 400) {
  if (pageHidden()) return yieldMacrotask();
  return new Promise((r) => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => r(), { timeout: ms });
    } else {
      setTimeout(r, Math.min(48, ms));
    }
  });
}

/** После тяжёлой sync-работы: ввод + 1–2 кадра. */
async function yieldAfterHeavy(extraFrames = 1) {
  await yieldToInput();
  await yieldPaint(extraFrames);
}

/**
 * Раньше ждали «тишины» управления перед parse/reveal — из‑за этого
 * «Пауза — управление…» и стоп прогрева при орбите/туре.
 * Теперь только кадр уступки; прогрев не останавливается от ввода.
 */
function noteControlActivity() {
  /* no-op: пауз прогрева при управлении больше нет */
}

async function waitControlSlot(_minQuietMs = 100, onWait = null) {
  if (onWait) onWait(false);
  await yieldFrame();
}

/**
 * Раньше ждали выхода из экскурсии перед текстурами/показом — при входе
 * в тур сразу после старта прогрев «замирал». Теперь как при редактировании:
 * куски с yieldFrame, без стопа на время тура.
 */
async function waitWhileTouring(_isTourFn, _seqStill) {
  /* no-op */
}

/**
 * Отложенный busy: короткие прогревы (< delayMs) — без оверлея;
 * длинные — бар появляется только когда уже ясно, что операция тянется.
 */
function createDeferredBusy(onBusy, delayMs = 450) {
  let shown = false;
  let timer = 0;
  let lastMsg = "";
  let lastProgress = 0;
  // Мебель: всегда passthrough — камера/экскурсия не блокируются.
  const showOpts = { block: false };
  const paint = () => {
    if (!onBusy || shown) return;
    shown = true;
    onBusy("show", lastMsg || "Готовим…", lastProgress, showOpts);
  };
  return {
    update(msg, progress = null) {
      if (!onBusy) return;
      lastMsg = msg || lastMsg;
      if (progress != null && Number.isFinite(progress)) lastProgress = progress;
      if (shown) {
        onBusy("update", lastMsg, lastProgress);
        return;
      }
      if (!timer) {
        timer = setTimeout(() => {
          timer = 0;
          paint();
        }, delayMs);
      }
    },
    /** Показать сразу (длинная фаза уже идёт — не ждать delay). */
    ensure() {
      if (!onBusy) return;
      if (timer) {
        clearTimeout(timer);
        timer = 0;
      }
      if (shown) onBusy("update", lastMsg, lastProgress);
      else paint();
    },
    hide() {
      if (timer) {
        clearTimeout(timer);
        timer = 0;
      }
      if (shown && onBusy) onBusy("hide");
      shown = false;
    },
  };
}

/**
 * Прогрев уникальных GLB в cache (без clone).
 * opts.concurrency — параллельность; opts.paceMs — пауза между задачами (фон каталога).
 */
async function warmModelFiles(files, onProgress, opts = {}) {
  await ensureFurnPack();
  const unique = [...new Set(files.filter(Boolean))];
  if (!unique.length) return;
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 4, unique.length));
  const paceMs = opts.paceMs ?? 0;
  const WARM_TIMEOUT_MS = 12000;
  let cursor = 0;
  let done = 0;
  async function worker() {
    while (cursor < unique.length) {
      const i = cursor++;
      const file = unique[i];
      const short = String(file).split("/").pop() || file;
      if (onProgress) onProgress(done, unique.length, short);
      try {
        await withTimeout(ensureModelCached(file), WARM_TIMEOUT_MS, short);
      } catch (err) {
        console.warn("furn warm skip", short, err);
        cache.delete(file);
      }
      done += 1;
      if (onProgress) onProgress(done, unique.length, short);
      if (paceMs > 0) await yieldIdle(paceMs);
      else if (done % concurrency === 0) await yieldFrame();
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}

function ghostify(root) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    if (obj.userData._furnMatBak == null) {
      obj.userData._furnMatBak = obj.material;
      obj.userData._furnCast = obj.castShadow;
      obj.userData._furnRecv = obj.receiveShadow;
    }
    const src = obj.userData._furnMatBak;
    const mats = (Array.isArray(src) ? src : [src]).map((m) => {
      const c = m.clone();
      c.side = THREE.DoubleSide;
      return c;
    });
    obj.material = mats.length === 1 ? mats[0] : mats;
    obj.castShadow = false;
    obj.receiveShadow = false;
    obj.frustumCulled = false; // negative scale ломает sphere culling
  });
}

function disposeMats(mat) {
  const list = Array.isArray(mat) ? mat : [mat];
  for (const m of list) m?.dispose?.();
}

function unghostify(root) {
  let mirrorScale = false;
  root.traverse((obj) => {
    if (obj.scale && (obj.scale.x < 0 || obj.scale.z < 0)) mirrorScale = true;
  });
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    if (obj.userData._furnMatBak == null) return;
    if (obj.material !== obj.userData._furnMatBak) disposeMats(obj.material);
    obj.material = obj.userData._furnMatBak;
    delete obj.userData._furnMatBak;
    delete obj.userData._furnCast;
    delete obj.userData._furnRecv;
    // ghostify гасил cull; без mirror — вернуть (иначе все расставленные всегда в shadow/draw)
    if (!mirrorScale) {
      if (obj.geometry && !obj.geometry.boundingSphere) obj.geometry.computeBoundingSphere();
      obj.frustumCulled = true;
    }
  });
  enableFurnitureShadows(root);
}

/** Как у стен/колонн: мебель кидает и принимает тень. */
function enableFurnitureShadows(root, on = true) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.castShadow = !!on;
    obj.receiveShadow = true;
  });
}


const toneUniforms = new WeakMap();

function clampTone(v) {
  const n = Math.round(Number(v) || 0);
  return Math.max(-100, Math.min(100, n));
}

function toneFactors(b, c) {
  const tb = clampTone(b);
  const tc = clampTone(c);
  return {
    b: tb,
    c: tc,
    bright: (tb / 100) * 0.35,
    contrast: 1 + (tc / 100) * 0.85,
  };
}

/** Свой материал на меш: общий кэш GLB не красится у соседей. */
function exclusiveToneMat(mesh, mat) {
  if (!mat) return mat;
  if (mat.userData._toneMesh === mesh.uuid) return mat;
  const copy = mat.clone();
  copy.userData._toneMesh = mesh.uuid;
  return copy;
}

/**
 * У одинаковых экземпляров GLB материал может быть общим после clone(true).
 * Перед правкой тона отвязываем материалы от соседей, чтобы одно кресло
 * не откатывалось к яркости другого после фиксации.
 */
function makeToneMaterialsExclusive(root) {
  if (!root) return;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    let swapped = false;
    const own = mats.map((m) => {
      if (!m) return m;
      const next = exclusiveToneMat(obj, m);
      if (next !== m) swapped = true;
      return next;
    });
    if (swapped) obj.material = own.length === 1 ? own[0] : own;
  });
}

function bindTone(mat) {
  const have = toneUniforms.get(mat);
  if (have && mat.userData._toneLive === mat.uuid) return have;
  const u = { uToneBright: { value: 0 }, uToneContrast: { value: 1 } };
  toneUniforms.set(mat, u);
  const prev = mat.onBeforeCompile;
  const prevIsTone = mat.userData._toneHook === 1;
  mat.userData._toneHook = 1;
  mat.userData._toneLive = mat.uuid;
  mat.onBeforeCompile = (shader, renderer) => {
    if (!prevIsTone && typeof prev === "function") prev(shader, renderer);
    shader.uniforms.uToneBright = u.uToneBright;
    shader.uniforms.uToneContrast = u.uToneContrast;
    if (!shader.fragmentShader.includes("uToneBright")) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nuniform float uToneBright;\nuniform float uToneContrast;\n",
        )
        .replace(
          "#include <color_fragment>",
          "#include <color_fragment>\ndiffuseColor.rgb = clamp((diffuseColor.rgb - vec3(0.5)) * uToneContrast + vec3(0.5) + vec3(uToneBright), 0.0, 1.0);",
        );
    }
  };
  mat.customProgramCacheKey = () => "furn-tone-v2";
  mat.needsUpdate = true;
  return u;
}

/** Яркость и контраст альбедо. 0/0 — без изменений. */
function paintTone(root, b, c) {
  if (!root) return;
  const f = toneFactors(b, c);
  const neutral = f.b === 0 && f.c === 0;
  if (!neutral) makeToneMaterialsExclusive(root);
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    let mats = Array.isArray(obj.material) ? obj.material.slice() : [obj.material];
    let swapped = false;
    mats = mats.map((m) => {
      if (!m) return m;
      if (neutral && !toneUniforms.has(m)) return m;
      const next = exclusiveToneMat(obj, m);
      if (next !== m) swapped = true;
      return next;
    });
    if (swapped) obj.material = mats.length === 1 ? mats[0] : mats;
    for (const m of mats) {
      if (!m || (neutral && !toneUniforms.has(m))) continue;
      const u = bindTone(m);
      u.uToneBright.value = f.bright;
      u.uToneContrast.value = f.contrast;
    }
  });
}

/** Отражение через scale < 0: FrontSide исчезает — DoubleSide. Иначе FrontSide. */
function ensureMirrorMaterials(root) {
  if (!root) return;
  let mirrored = false;
  root.traverse((obj) => {
    if (mirrored) return;
    if (obj.scale && (obj.scale.x < 0 || obj.scale.z < 0)) mirrored = true;
  });
  const side = mirrored ? THREE.DoubleSide : THREE.FrontSide;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (m) m.side = side;
    }
  });
}

function footprintFromCm(cm) {
  if (!cm || cm.length < 3) return { w: 0.8, d: 0.8, h: 0.8 };
  return { w: cm[0] / 100, d: cm[1] / 100, h: cm[2] / 100 };
}

/**
 * @param {object} opts
 * @param {() => string} opts.getVariant
 * @param {(x:number,y:number)=>[number,number]} opts.planToWorld
 * @param {(e:number,n:number)=>[number,number]} opts.worldToPlan
 * @param {(e:number,n:number)=>number} opts.walkGround
 * @param {() => boolean} opts.canEditFurniture — осмотр без крыши (не экскурсия)
 * @param {() => boolean} [opts.isTourActive] — для подсказок
 * @param {THREE.Camera} opts.camera
 * @param {THREE.WebGLRenderer} [opts.renderer] — compileAsync при появлении мебели
 * @param {THREE.Scene} opts.scene
 * @param {THREE.Group} opts.bucket
 * @param {HTMLElement} [opts.domElement] — для клика по мебели в осмотре
 * @param {() => THREE.Object3D[]} opts.hitTargets
 * @param {() => number[][][]} [opts.getWallObstacles] — контуры стен [e,n][] как в экскурсии
 * @param {(msg:string)=>void} [opts.setStatus]
 * @param {(msg:string, mode:string)=>void} [opts.setHint]
 * @param {(mode:string)=>void} [opts.onModeChange]
 */
export function createTourFurniturePlace(opts) {
  const {
    getVariant, planToWorld, worldToPlan, walkGround,
    canEditFurniture = opts.isTourActive || (() => false),
    isTourActive = () => false,
    camera, renderer = null, scene, bucket, domElement = null, hitTargets,
    getWallObstacles = () => [],
    waitInteriorExtras = async () => {},
    revealInteriorExtras = () => {},
    setStatus = () => {},
    setHint = () => {},
    onModeChange = () => {},
  } = opts;
  const _ndc = new THREE.Vector2();
  const lastPointerNdc = { x: 0, y: 0, ok: false };

  const raycaster = new THREE.Raycaster();
  const placed = new THREE.Group();
  placed.name = "tour-furniture-placed";
  bucket.add(placed);

  const ghostRoot = new THREE.Group();
  ghostRoot.name = "tour-furniture-ghost";
  ghostRoot.visible = false;
  scene.add(ghostRoot);

  let toneB = 0;
  let toneC = 0;
  let toneTouched = false;
  const tonePanel = document.getElementById("furn-tone");
  const toneBInput = document.getElementById("furn-tone-b");
  const toneCInput = document.getElementById("furn-tone-c");
  const toneBVal = document.getElementById("furn-tone-b-val");
  const toneCVal = document.getElementById("furn-tone-c-val");
  const toneReset = document.getElementById("furn-tone-reset");

  function toneLabel(n) {
    const v = clampTone(n);
    return v > 0 ? `+${v}` : String(v);
  }

  function toneEditing() {
    if (mode !== "place") return false;
    if (groupMembers?.length) return true;
    if (placeIntent === "edit" || placeIntent === "copy") return true;
    return placeIntent === "insert" && insertPhase === "tune";
  }

  function syncTonePanel() {
    if (!tonePanel) return;
    const show = toneEditing();
    tonePanel.hidden = !show;
    if (!show || !toneBInput) return;
    toneBInput.value = String(toneB);
    toneCInput.value = String(toneC);
    if (toneBVal) toneBVal.textContent = toneLabel(toneB);
    if (toneCVal) toneCVal.textContent = toneLabel(toneC);
  }

  function applyToneSliders() {
    paintTone(ghostRoot, toneB, toneC);
    syncTonePanel();
  }

  function takeTone(data) {
    toneB = clampTone(data?.toneB);
    toneC = clampTone(data?.toneC);
    syncTonePanel();
  }

  function writeTone(data) {
    if (toneB) data.toneB = toneB;
    else delete data.toneB;
    if (toneC) data.toneC = toneC;
    else delete data.toneC;
  }

  if (toneBInput && toneCInput) {
    const onToneInput = () => {
      toneTouched = true;
      toneB = clampTone(toneBInput.value);
      toneC = clampTone(toneCInput.value);
      applyToneSliders();
    };
    toneBInput.addEventListener("input", onToneInput);
    toneCInput.addEventListener("input", onToneInput);
    toneReset?.addEventListener("click", () => {
      toneTouched = true;
      toneB = 0;
      toneC = 0;
      applyToneSliders();
    });
    tonePanel?.addEventListener("pointerdown", (event) => event.stopPropagation());
  }

  const projMat = new THREE.MeshBasicMaterial({
    color: 0x3a6ea5, transparent: true, opacity: 0.22, depthWrite: false, depthTest: true,
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  const wallMat = new THREE.MeshBasicMaterial({
    color: 0x3a6ea5, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  /** Пятна габарита: пол и соседние стены. Размер — как жёлтая обводка. */
  const projSlots = [];
  let projCursor = 0;
  const _projDirs = Array.from({ length: 8 }, () => new THREE.Vector3());
  const _projCorners = Array.from({ length: 8 }, () => new THREE.Vector3());
  const _wallHitPool = Array.from({ length: 8 }, () => ({
    point: new THREE.Vector3(),
    normal: new THREE.Vector3(),
  }));
  const _projBasis = new THREE.Matrix4();
  const _up = new THREE.Vector3(0, 1, 0);
  const PROJ_WALL_REACH = 3.2;
  /** Каркасы габаритов членов группы (не общий AABB). */
  let groupMemberHelpers = [];
  let singleMarchHelper = null;
  const marchTime = { value: 0 };
  const _zAxis = new THREE.Vector3(0, 0, 1);

  let catalogById = new Map();
  let mode = "none"; // none | place | delete | edit | copy
  let ghost = null; // wrap group
  let ghostModel = null;
  let ghostItem = null;
  let yaw = 0;
  let sx = 1;
  let sy = 1;
  let sz = 1;
  let mirror = false; // отражение по локальной X
  let mirrorZ = false; // отражение по локальной Z (левое↔правое от взгляда, если ось Z ближе к экрану)
  let fitScale = 1;
  let baseSize = { w: 0.8, d: 0.8, h: 0.8 };
  let mount = "floor"; // floor | wall
  let wallNormal = new THREE.Vector3(0, 0, 1);
  let wallPlanePoint = new THREE.Vector3(); // точка на плоскости стены
  let wallAnchor = new THREE.Vector3(); // текущая поза у стены (ноги)
  let contactWall = null; // последняя стена вплотную (для PgUp/PgDn без T)
  let selectIndex = -1; // устар.: одиночный; основной — selectedUids
  let selectedUids = new Set();
  let selectHelpers = [];
  let editingRec = null; // одиночная правка (каталог/legacy)
  let groupMembers = null; // null | [{ rec?, wrap, model, item, data0, isCopy }]
  let placeIntent = "insert"; // insert | edit | copy
  let insertPhase = "aim"; // aim (за мышью) | tune (правка) — только для insert
  let yawFree = false; // true после Home/End/Insert — не сбрасывать yaw выравниванием к стене каждый кадр
  let loadSeq = 0; // защита от гонок loadVariant
  const records = [];
  /** Удержание WALL_BUMP_TIME с ИЛИ WALL_BUMP_TAPS нажатий → проход сквозь стену. */
  const WALL_BUMP_TIME = 0.55;
  const WALL_BUMP_TAPS = 3;
  const WALL_PASS_DIST = 1.0; // минимум; для крупной мебели удлиняется
  let wallBumpHold = 0;
  let wallBumpTaps = 0;
  let wallBumpTapArmed = true; // следующее нажатие после отпускания
  let wallPassActive = false;
  let wallPassTravel = 0;
  const _wallPassDir = new THREE.Vector3();
  const undoStack = [];
  const UNDO_MAX = 40;
  /** Последние sx/sy/sz/mirror по id каталога — повторная вставка с теми же трансформами. */
  const lastPoseById = new Map();
  /** Предрасчитанные габариты + lastPose: furniture/model-meta.json */
  let modelMeta = { v: 1, models: {} };
  let modelMetaReady = null;
  let metaSaveTimer = null;
  const META_URL = "/api/furniture-meta";
  const META_STATIC = new URL("./furniture/model-meta.json", import.meta.url).href;
  const _groupQuat = new THREE.Quaternion();
  const _groupScale = new THREE.Vector3();
  const _groupPos = new THREE.Vector3();
  const _groupEuler = new THREE.Euler();
  const _movePrev = new THREE.Vector3();
  const _moveDelta = new THREE.Vector3();
  const held = {
    ArrowUp: false, ArrowDown: false, ArrowLeft: false, ArrowRight: false,
    PageUp: false, PageDown: false,
  };
  const _fwd = new THREE.Vector3();
  const _right = new THREE.Vector3();
  const _tmp = new THREE.Vector3();
  const _n = new THREE.Vector3();
  const _tangent = new THREE.Vector3();
  const _box = new THREE.Box3();
  const _tmpBox = new THREE.Box3();
  const _size = new THREE.Vector3();
  const _center = new THREE.Vector3();
  const _corner = new THREE.Vector3();
  const _floorPlane = new THREE.Plane();
  const _floorHit = new THREE.Vector3();
  /** Зазор низа мебели над полом при посадке (всегда). */
  const FOOT_CLEAR = 0.01;
  /** Flush для настенного крепления (ТВ). */
  const WALL_EPS = 0.003;
  /**
   * Зазор до стены для мебели на полу: 1 см (пятно, упор, ниша).
   * Не путать с WALL_EPS — тот только для mount=wall.
   */
  const WALL_CLEAR = 0.01;
  /** Контур почти вплотную; целевой 1 см — WALL_CLEAR в pushOut, не здесь. */
  const FOOT_PAD = 0.002;
  const NICHE_CLEAR = WALL_CLEAR;
  /** @deprecated имя; везде FOOT_CLEAR */
  const FOOT_EPS = FOOT_CLEAR;
  const _obCorners = Array.from({ length: 8 }, () => new THREE.Vector3());
  const _localFurnBox = new THREE.Box3();
  let _localFurnBoxValid = false;
  const _centXZ = new THREE.Vector3();
  const _wallAxisA = new THREE.Vector3();
  const _wallAxisB = new THREE.Vector3();
  const _snapDir = new THREE.Vector3();
  const _scaleDir = new THREE.Vector3();
  const _scaleDirN = new THREE.Vector3();
  const _selInv = new THREE.Matrix4();
  const _selMat = new THREE.Matrix4();
  const _selBox = new THREE.Box3();
  const _viewDir = new THREE.Vector3();
  const _savedPos = new THREE.Vector3();
  const _savedQuat = new THREE.Quaternion();
  const _savedScale = new THREE.Vector3();

  function furnitureUrl(variant = getVariant()) {
    return `/api/furniture/${encodeURIComponent(variant || "v2")}`;
  }

  function status(msg) {
    setStatus(msg);
  }

  function setMode(next) {
    if (mode === next) return;
    mode = next;
    onModeChange(mode);
  }

  function publishHint() {
    if (!canEditFurniture()) {
      setHint(isTourActive() ? HINT_IDLE_TOUR : "", isTourActive() ? "idle" : "off");
      return;
    }
    if (mode === "place") {
      if (groupMembers) setHint(HINT_PLACE_GROUP, "place");
      else if (placeIntent === "insert" && insertPhase === "aim") setHint(HINT_PLACE_AIM, "place");
      else setHint(HINT_PLACE_VIEW, "place");
    } else if (selectedUids.size) setHint(HINT_SELECT_VIEW, "edit");
    else setHint(HINT_IDLE_VIEW, "idle");
    syncTonePanel();
  }

  function isSelectMode() {
    return mode !== "place" && selectedUids.size > 0;
  }

  function disposeSelectHelpers() {
    for (const h of selectHelpers) {
      if (h.parent) h.parent.remove(h);
      else scene.remove(h);
      h.geometry?.dispose?.();
      h.material?.dispose?.();
    }
    selectHelpers = [];
  }

  function clearSelectHighlight() {
    disposeSelectHelpers();
    selectIndex = -1;
    selectedUids.clear();
  }

  function selectedRecords() {
    const list = [];
    const seen = new Set();
    for (const r of records) {
      const uid = r?.data?.uid;
      if (!uid || !selectedUids.has(uid) || seen.has(uid)) continue;
      if (!r.holder?.visible) continue;
      seen.add(uid);
      list.push(r);
    }
    return list;
  }

  /**
   * Каркас по локальным габаритам holder (с учётом yaw/scale/mirror),
   * а не world-AABB BoxHelper — тот даёт «кривой» прямоугольник при повороте.
   */
  function makeOrientedSelectHelper(holder, color, data) {
    holder.updateMatrixWorld(true);
    _selInv.copy(holder.matrixWorld).invert();
    // точные вершины без junk-хелперов (±1 м у W08), не quantized boundingBox
    measureMeshBoxPrecise(holder, _box, _selInv);
    if (_box.isEmpty() && data) {
      const w = Math.max(0.05, (data.cmW || 0.8) * Math.abs(data.sx || 1));
      const d = Math.max(0.05, (data.cmD || 0.8) * Math.abs(data.sz || 1));
      const h = Math.max(0.05, (data.cmH || 0.8) * Math.abs(data.sy || 1));
      _box.min.set(-w * 0.5, 0, -d * 0.5);
      _box.max.set(w * 0.5, h, d * 0.5);
    }
    if (_box.isEmpty()) {
      const fallback = new THREE.BoxHelper(holder, color);
      fallback.userData.selectHelper = true;
      fallback.raycast = () => {}; // не перехватывать клик мультивыбора
      scene.add(fallback);
      return fallback;
    }
    _box.getSize(_size);
    _box.getCenter(_center);
    const boxGeo = new THREE.BoxGeometry(
      Math.max(_size.x, 0.02),
      Math.max(_size.y, 0.02),
      Math.max(_size.z, 0.02),
    );
    const edges = new THREE.EdgesGeometry(boxGeo);
    boxGeo.dispose();
    const mat = new THREE.LineBasicMaterial({
      color,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const lines = new THREE.LineSegments(edges, mat);
    lines.position.copy(_center);
    lines.userData.selectHelper = true;
    lines.raycast = () => {}; // каркас в holder иначе сбрасывал предыдущий выбор
    lines.renderOrder = 20;
    holder.add(lines);
    return lines;
  }

  function refreshSelectHighlight() {
    disposeSelectHelpers();
    if (mode === "place") return;
    const list = selectedRecords();
    if (!list.length) {
      publishHint();
      return;
    }
    const color = 0xd4a017;
    for (const rec of list) {
      selectHelpers.push(makeOrientedSelectHelper(rec.holder, color, rec.data));
    }
    const ids = list.map((r) => r.data.id).join(", ");
    status(`Выбрано: ${list.length} — ${ids}. E правка · C копия · X удалить`);
    publishHint();
  }

  function toggleSelectByIndex(idx) {
    if (idx < 0 || idx >= records.length) return;
    const uid = records[idx]?.data?.uid;
    if (!uid) return;
    if (selectedUids.has(uid)) selectedUids.delete(uid);
    else selectedUids.add(uid);
    selectIndex = selectedUids.has(uid) ? idx : (selectedRecords()[0] ? records.indexOf(selectedRecords()[0]) : -1);
    refreshSelectHighlight();
  }

  /** Без модификаторов — заменить выбор; Shift/Ctrl — добавить/снять. */
  function applyPointerSelection(idx, multi) {
    if (multi) {
      if (idx >= 0) toggleSelectByIndex(idx);
      return idx >= 0;
    }
    selectedUids.clear();
    selectIndex = -1;
    if (idx >= 0) {
      const uid = records[idx]?.data?.uid;
      if (uid) {
        selectedUids.add(uid);
        selectIndex = idx;
      }
    }
    refreshSelectHighlight();
    return idx >= 0;
  }

  function recordIndexFromHit(hits) {
    for (const h of hits) {
      if (h.object?.userData?.selectHelper) continue;
      let node = h.object;
      while (node && !node.userData?.tourFurn) {
        if (node.userData?.selectHelper) {
          node = null;
          break;
        }
        node = node.parent;
      }
      if (!node?.userData?.furnId) continue;
      const idx = records.findIndex((r) => r.data.uid === node.userData.furnId && r.holder.visible);
      if (idx >= 0) return idx;
    }
    return -1;
  }

  /** Выбор взглядом — больше не используется для правки (только осмотр). */
  function pickSelectByGaze() {
    /* no-op: мебель правится только мышью в осмотре */
  }

  /** Выбор кликом (осмотр): луч из курсора. */
  function pickSelectByPointer(event) {
    if (mode === "place") return -1;
    if (!records.length || !domElement) return -1;
    const rect = domElement.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return -1;
    _ndc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    _ndc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(_ndc, camera);
    raycaster.far = 250;
    const hits = raycaster.intersectObjects(placed.children, true);
    return recordIndexFromHit(hits);
  }

  function clearMoveHeld() {
    for (const k of Object.keys(held)) held[k] = false;
  }

  function resetGhostFlags() {
    ghost = null;
    ghostModel = null;
    ghostItem = null;
    groupMembers = null;
    placeIntent = "insert";
    insertPhase = "aim";
    yawFree = false;
    resetWallPassState();
    invalidateLocalFurnBox();
    ghostRoot.visible = false;
    ghostRoot.scale.set(1, 1, 1);
    ghostRoot.rotation.set(0, 0, 0);
    hideProjections();
    disposeGroupBoundsHelper();
    disposeSingleMarchHelper();
    mount = "floor";
    mirror = false;
    mirrorZ = false;
    toneB = 0;
    toneC = 0;
    toneTouched = false;
    clearMoveHeld();
    if (mode === "place") setMode("none");
    else onModeChange(mode);
    publishHint();
  }

  function disposeGhostTree(root) {
    // геометрию не трогаем — clone GLTF делит буферы с кэшем
    root.traverse((o) => {
      if (o.isMesh && o.material) disposeMats(o.material);
    });
  }

  /** Вернуть объект правки на место (отмена). */
  function restoreEditingObject() {
    const rec = editingRec;
    if (!rec?.holder) {
      editingRec = null;
      return;
    }
    const wrap = ghost;
    if (wrap && wrap.parent === ghostRoot) {
      unghostify(ghostModel || wrap);
      ghostRoot.remove(wrap);
      rec.holder.add(wrap);
      const sc = scaleFromData(rec.data);
      wrap.scale.set(sc.x, sc.y, sc.z);
    }
    rec.holder.position.copy(rec._savedPos);
    rec.holder.rotation.y = rec._savedYaw;
    rec.holder.visible = true;
    placed.add(rec.holder);
    if (!records.includes(rec)) records.push(rec);
    editingRec = null;
  }

  function restoreGroupEdit() {
    if (!groupMembers) return;
    for (const m of groupMembers) {
      if (m.isCopy) {
        if (m.wrap?.parent) m.wrap.parent.remove(m.wrap);
        if (m.wrap) disposeGhostTree(m.wrap);
        continue;
      }
      const rec = m.rec;
      if (!rec?.holder) continue;
      if (m.wrap?.parent === ghostRoot) {
        unghostify(m.model || m.wrap);
        ghostRoot.remove(m.wrap);
        rec.holder.add(m.wrap);
        m.wrap.position.set(0, 0, 0);
        m.wrap.rotation.set(0, 0, 0);
        const sc = scaleFromData(rec.data);
        m.wrap.scale.set(sc.x, sc.y, sc.z);
      }
      rec.holder.position.copy(rec._savedPos);
      rec.holder.rotation.y = rec._savedYaw != null ? rec._savedYaw : (rec.data.yaw || 0);
      rec.holder.visible = true;
      placed.add(rec.holder);
      if (!records.includes(rec)) records.push(rec);
    }
    groupMembers = null;
    editingRec = null;
  }

  function clearGhost() {
    if (groupMembers) {
      restoreGroupEdit();
      while (ghostRoot.children.length) ghostRoot.remove(ghostRoot.children[0]);
      resetGhostFlags();
      return;
    }
    if (editingRec) {
      restoreEditingObject();
      while (ghostRoot.children.length) ghostRoot.remove(ghostRoot.children[0]);
      resetGhostFlags();
      return;
    }
    while (ghostRoot.children.length) {
      const c = ghostRoot.children[0];
      ghostRoot.remove(c);
      disposeGhostTree(c);
    }
    resetGhostFlags();
  }

  /** Delete в place: правка — стереть объект; вставка/копия — отмена. */
  function deleteWhilePlacing() {
    if (groupMembers) {
      const editing = placeIntent === "edit";
      const removedItems = editing
        ? groupMembers.filter((m) => !m.isCopy && m.data0).map((m) => cloneFurnData(m.data0))
        : [];
      for (const m of groupMembers) {
        if (m.wrap?.parent) m.wrap.parent.remove(m.wrap);
        if (m.wrap) disposeGhostTree(m.wrap);
      }
      groupMembers = null;
      editingRec = null;
      while (ghostRoot.children.length) ghostRoot.remove(ghostRoot.children[0]);
      resetGhostFlags();
      if (editing) {
        if (removedItems.length) pushUndo({ type: "remove", items: removedItems });
        saveAll();
        status("Удалено");
      } else {
        status("Отмена копии группы");
      }
      return true;
    }
    if (editingRec || placeIntent === "edit") {
      const removedItems = editingRec?.data ? [cloneFurnData(editingRec._undoBefore || editingRec.data)] : [];
      const wrap = ghost;
      if (wrap && wrap.parent === ghostRoot) {
        ghostRoot.remove(wrap);
        disposeGhostTree(wrap);
      }
      editingRec = null;
      while (ghostRoot.children.length) ghostRoot.remove(ghostRoot.children[0]);
      resetGhostFlags();
      if (removedItems.length) pushUndo({ type: "remove", items: removedItems });
      saveAll();
      status("Удалено");
      return true;
    }
    clearGhost();
    status(placeIntent === "copy" ? "Отмена копии" : "Отмена расстановки");
    return true;
  }

  /** Материал реально рисуется (не invisible / opacity≈0). */
  function meshHasShadingThree(obj) {
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m) continue;
      if (m.visible === false) continue;
      if (m.transparent && m.opacity <= 0.02) continue;
      return true;
    }
    return false;
  }

  function meshAncestorVisible(obj) {
    let p = obj;
    while (p) {
      if (p.visible === false) return false;
      p = p.parent;
    }
    return true;
  }

  /**
   * Собрать части модели для selectVisibleParts (только потенциально видимые меши).
   * @returns {{ name: string, min: number[], max: number[], visible: boolean, hasShading: boolean, box: THREE.Box3 }[]}
   */
  function collectMeshBoundParts(root, toLocalInv, precise) {
    const parts = [];
    if (!root) return parts;
    root.updateMatrixWorld(true);
    root.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry || obj.userData.selectHelper) return;
      _selMat.copy(obj.matrixWorld);
      if (toLocalInv) _selMat.premultiply(toLocalInv);
      _tmpBox.makeEmpty();
      if (precise) {
        const pos = obj.geometry.attributes.position;
        if (!pos) return;
        for (let i = 0; i < pos.count; i++) {
          _corner.fromBufferAttribute(pos, i).applyMatrix4(_selMat);
          _tmpBox.expandByPoint(_corner);
        }
      } else {
        obj.geometry.computeBoundingBox();
        const bb = obj.geometry.boundingBox;
        if (!bb || bb.isEmpty()) return;
        _tmpBox.copy(bb).applyMatrix4(_selMat);
      }
      if (_tmpBox.isEmpty()) return;
      parts.push({
        name: (obj.name || obj.parent?.name || "").trim(),
        min: [_tmpBox.min.x, _tmpBox.min.y, _tmpBox.min.z],
        max: [_tmpBox.max.x, _tmpBox.max.y, _tmpBox.max.z],
        visible: meshAncestorVisible(obj),
        hasShading: meshHasShadingThree(obj),
        box: _tmpBox.clone(),
      });
    });
    return parts;
  }

  /**
   * AABB корпуса W×D×H (`selectVisibleParts`).
   * toLocalInv — бокс в этой СК (wrap/ghostRoot).
   */
  function measureMeshBox(root, out = _box, toLocalInv = null) {
    out.makeEmpty();
    const kept = selectVisibleParts(collectMeshBoundParts(root, toLocalInv, false));
    for (const p of kept) out.union(p.box);
    return out;
  }

  /** Точный AABB корпуса по вершинам (стены / каркас / рост). */
  function measureMeshBoxPrecise(root, out = _box, toLocalInv = null) {
    out.makeEmpty();
    const kept = selectVisibleParts(collectMeshBoundParts(root, toLocalInv, true));
    for (const p of kept) out.union(p.box);
    return out;
  }

  /**
   * Низ модели по всем видимым мешам (не только корпус-якорь).
   * Иначе snap/seat по hanger frame утапливает шкаф в пол.
   */
  function measureFootBoxPrecise(root, out = _box, toLocalInv = null) {
    out.makeEmpty();
    const kept = selectFootParts(collectMeshBoundParts(root, toLocalInv, true));
    for (const p of kept) out.union(p.box);
    if (out.isEmpty()) measureMeshBoxPrecise(root, out, toLocalInv);
    return out;
  }

  /**
   * Самый низкий Y по видимым мешам (не корпус-якорь — иначе вешалка утапливает).
   * Unit-хелперы ±1 (рейки после битого instance) не считаем — иначе G01 в воздухе.
   */
  function measureLowestMeshY(root) {
    let minY = Infinity;
    if (!root) return minY;
    root.updateMatrixWorld(true);
    root.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry || obj.userData.selectHelper) return;
      if (!meshAncestorVisible(obj)) return;
      if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
      const lb = obj.geometry.boundingBox;
      if (
        lb
        && isGeometricHelper({
          name: obj.name || "",
          min: [lb.min.x, lb.min.y, lb.min.z],
          max: [lb.max.x, lb.max.y, lb.max.z],
        })
      ) {
        return;
      }
      const pos = obj.geometry.attributes.position;
      if (!pos) return;
      _selMat.copy(obj.matrixWorld);
      for (let i = 0; i < pos.count; i++) {
        _corner.fromBufferAttribute(pos, i).applyMatrix4(_selMat);
        if (_corner.y < minY) minY = _corner.y;
      }
    });
    return minY;
  }

  /**
   * Масштаб + ноги в локальный y=0 по самому низкому мешу (все вершины).
   * Вызывать только пока предок в начале координат (иначе world≠local).
   */
  function seatModelFeet(model, scaleX, scaleY, scaleZ) {
    model.position.set(0, 0, 0);
    model.rotation.set(0, 0, 0);
    model.scale.set(1, 1, 1);
    model.updateMatrixWorld(true);
    model.scale.set(scaleX, scaleY, scaleZ);
    model.updateMatrixWorld(true);
    // XZ-центр по корпусу
    measureMeshBoxPrecise(model, _tmpBox);
    if (!_tmpBox.isEmpty()) {
      _tmpBox.getCenter(_center);
      model.position.x -= _center.x;
      model.position.z -= _center.z;
      model.updateMatrixWorld(true);
    }
    let minY = measureLowestMeshY(model);
    if (!Number.isFinite(minY)) {
      measureFootBoxPrecise(model, _box);
      if (_box.isEmpty()) return;
      minY = _box.min.y;
    }
    model.position.y -= minY;
    model.updateMatrixWorld(true);
    minY = measureLowestMeshY(model);
    if (Number.isFinite(minY) && Math.abs(minY) > 1e-4) {
      model.position.y -= minY;
      model.updateMatrixWorld(true);
    }
  }

  /**
   * baseSize = габарит модели после fit, БЕЗ sx/sy/sz wrap и scale ghostRoot.
   * Иначе после правки cm «впекают» масштаб и при загрузке он применяется дважды —
   * визуально объект проседает/ломает ноги относительно пола.
   */
  function syncBaseSizeFromModel(model) {
    if (!model) return;
    const scaleSaved = [];
    for (let p = model.parent; p; p = p.parent) {
      if (p === scene || p === bucket || p === placed) break;
      scaleSaved.push([p, p.scale.x, p.scale.y, p.scale.z]);
      p.scale.set(1, 1, 1);
    }
    model.updateMatrixWorld(true);
    measureMeshBox(model, _box);
    for (let i = scaleSaved.length - 1; i >= 0; i--) {
      const [p, x, y, z] = scaleSaved[i];
      p.scale.set(x, y, z);
    }
    if (scaleSaved.length) model.updateMatrixWorld(true);
    if (_box.isEmpty()) return;
    _box.getSize(_size);
    baseSize = {
      w: Math.max(0.02, _size.x),
      d: Math.max(0.02, _size.z),
      h: Math.max(0.02, _size.y),
    };
    invalidateLocalFurnBox();
  }

  function measureGhostBox() {
    ghostRoot.updateMatrixWorld(true);
    measureMeshBox(ghostRoot, _box);
    if (_box.isEmpty()) {
      // fallback только если мешей нет; precise=true — по вершинам
      _box.setFromObject(ghostRoot, true);
    }
    _box.getSize(_size);
    _box.getCenter(_center);
    return _box;
  }

  /**
   * Низ mesh относительно пола.
   * stickToFloor: прижать к плите (и вверх и вниз).
   * Иначе только не дать провалиться — сохранённую/поднятую высоту не сбрасывать.
   */
  function snapRootFeetToFloor(root, opts = {}) {
    if (!root) return;
    const stick = !!opts.stickToFloor;
    const tabletop = !!opts.tabletop;
    root.updateMatrixWorld(true);
    const minY = measureLowestMeshY(root);
    const supportAt = () => {
      const floorY = sampleFloorY(_center.x, _center.z);
      if (!tabletop) return floorY;
      const top = tableTopYAt(_center.x, _center.z);
      if (top != null && top > floorY + 0.04) return top;
      return floorY;
    };
    if (!Number.isFinite(minY)) {
      measureFootBoxPrecise(root, _box);
      if (_box.isEmpty()) return;
      _box.getCenter(_center);
      const dy = supportAt() + FOOT_CLEAR - _box.min.y;
      if (dy > 0 || stick || tabletop) root.position.y += dy;
      return;
    }
    // центр для sampleFloor — по корпусу, иначе рубашки/двери сдвигают луч
    measureMeshBoxPrecise(root, _box);
    if (!_box.isEmpty()) _box.getCenter(_center);
    else _center.set(root.position.x, 0, root.position.z);
    const dy = supportAt() + FOOT_CLEAR - minY;
    // без stick — только не проваливаться; stick — ровно пол+1см
    // настольные: столешница под центром, иначе пол
    if (dy > 0 || stick || tabletop) root.position.y += dy;
  }

  function underFurnitureRoot(obj) {
    for (let p = obj; p; p = p.parent) {
      if (p === ghostRoot || p === placed || p.userData?.tourFurn) return true;
      if (p.name === "tour-furniture-ghost" || p.name === "tour-furniture-placed") return true;
    }
    return false;
  }

  /**
   * Верх пола: walkGround + луч вниз.
   * Плиты дома (floorSlab) часто с перевёрнутой нормалью верха — для них берём |n.y|.
   * Иначе мебель остаётся на цоколе ~0.45 при полу 0.57 и тонет в плите (G03).
   */
  function sampleFloorY(x, z) {
    let y = walkGround(x, z);
    raycaster.set(_tmp.set(x, 10, z), _n.set(0, -1, 0));
    raycaster.far = 14;
    const hits = raycaster.intersectObjects(meshTargets(), true);
    for (const h of hits) {
      if (!h.face || underFurnitureRoot(h.object)) continue;
      const ud = h.object.userData || {};
      if (ud.finish === "wall" || ud.finish === "frame" || ud.finish === "door") continue;
      if (ud.foot && ud.finish !== "floor" && !ud.floorSlab && ud.walkTop == null) continue;
      if (ud.roof && ud.walkTop == null) continue;
      const n = h.face.normal.clone().transformDirection(h.object.matrixWorld).normalize();
      const floorLike = !!(ud.floorSlab || ud.walkTop != null || ud.finish === "floor");
      if (floorLike) {
        if (Math.abs(n.y) < 0.55) continue;
      } else if (n.y < 0.55) {
        continue;
      }
      // потолок: не выше разумного пола комнаты над текущим кандидатом
      if (h.point.y > y + 0.85) continue;
      if (h.point.y > y) y = h.point.y;
    }
    return y;
  }

  const TABLE_GROUPS = new Set(["S", "P", "J"]);

  function isTabletopActive() {
    if (ghostItem?.seat === "table") return true;
    const id = editingRec?.data?.id;
    return !!(id && catalogById.get(id)?.seat === "table");
  }

  function isTableCatalogItem(item) {
    if (!item) return false;
    if (TABLE_GROUPS.has(item.group)) return true;
    if (/стол|столешниц/i.test(item.name || "")) return true;
    // кухонные напольные шкафы, тумбы, острова и полуострова — по сути столешница
    if (item.group === "H" && /(напольный|тумба|остров|комод|рольставн)/i.test(item.name || "")) return true;
    return false;
  }

  function furnHolderFromObject(obj) {
    for (let p = obj; p; p = p.parent) {
      if (p.userData?.tourFurn) return p;
    }
    return null;
  }

  function isTableHolder(holder) {
    let rec = null;
    for (const r of records) {
      if (r.holder === holder) {
        rec = r;
        break;
      }
    }
    if (!rec) return false;
    return isTableCatalogItem(catalogById.get(rec.data?.id || rec.itemId));
  }

  /** Верх столешницы под точкой, или null. */
  function tableTopYAt(x, z) {
    let best = null;
    if (placed?.children?.length) {
      raycaster.set(_tmp.set(x, 12, z), _n.set(0, -1, 0));
      raycaster.far = 16;
      const hits = raycaster.intersectObjects(placed.children, true);
      for (const h of hits) {
        if (!h.face) continue;
        const holder = furnHolderFromObject(h.object);
        if (!holder || !isTableHolder(holder)) continue;
        const n = h.face.normal.clone().transformDirection(h.object.matrixWorld);
        if (n.y < 0.65) continue;
        if (best == null || h.point.y > best) best = h.point.y;
      }
    }
    if (best != null) return best;
    // Центр у края столешницы — луч мимо меша, но точка в пятне стола.
    const pad = 0.12;
    for (const rec of records) {
      const holder = rec?.holder;
      if (!holder || !isTableHolder(holder)) continue;
      holder.updateMatrixWorld(true);
      _tmpBox.setFromObject(holder);
      if (_tmpBox.isEmpty()) continue;
      if (x < _tmpBox.min.x - pad || x > _tmpBox.max.x + pad) continue;
      if (z < _tmpBox.min.z - pad || z > _tmpBox.max.z + pad) continue;
      if (best == null || _tmpBox.max.y > best) best = _tmpBox.max.y;
    }
    return best;
  }

  /** seat=table: низ на столешницу под центром. Без стола высоту не трогаем. */
  function seatAllTabletopItems() {
    for (const rec of records) {
      const data = rec?.data;
      const holder = rec?.holder;
      if (!data || !holder || data.wall) continue;
      if (catalogById.get(data.id)?.seat !== "table") continue;
      holder.updateMatrixWorld(true);
      measureMeshBoxPrecise(holder, _box);
      if (_box.isEmpty()) _center.copy(holder.position);
      else _box.getCenter(_center);
      const top = tableTopYAt(_center.x, _center.z);
      if (top == null) continue;
      snapRootFeetToFloor(holder, { stickToFloor: true, tabletop: true });
      data.z = Math.round(holder.position.y * 1000) / 1000;
    }
  }

  /**
   * @param {boolean|{stick?: boolean}} [opts]
   *   stick — прижать низ к полу; без stick только подъём из пола (PgUp/сохранённый z живы).
   *   Настольные (seat=table) всегда садятся на столешницу под центром, иначе на пол.
   */
  function snapFeet(opts = {}) {
    const stick = opts === true || !!opts?.stick;
    ghostRoot.updateMatrixWorld(true);
    const minY = measureLowestMeshY(ghostRoot);
    measureMeshBoxPrecise(ghostRoot, _box);
    if (!_box.isEmpty()) {
      _box.getSize(_size);
      _box.getCenter(_center);
    } else {
      measureGhostBox();
    }
    const floorY = sampleFloorY(_center.x, _center.z);
    const footY = Number.isFinite(minY) ? minY : _box.min.y;
    const tabletop = isTabletopActive();
    let support = floorY;
    if (tabletop) {
      const top = tableTopYAt(_center.x, _center.z);
      if (top != null && top > floorY + 0.04) support = top;
    }
    const dy = support + FOOT_CLEAR - footY;
    // в проходе сквозь стену — только не проваливаться
    if (wallPassActive) {
      if (dy > 0) ghostRoot.position.y += dy;
      return;
    }
    if (dy > 0 || stick || tabletop) ghostRoot.position.y += dy;
  }

  /** Не проваливаться в пол; при необходимости — потолок. По низу/верху меша, не по pivot. */
  function clampGhostToFloorAndCeiling() {
    ghostRoot.updateMatrixWorld(true);
    // Низ — по вершинам корпуса. World-AABB группы берёт unit-хелпер ±1 уже
    // после sy (столы кабинета sy~3.7): низ «уходит» на метры и пара взлетает.
    const footOf = () => {
      const y = measureLowestMeshY(ghostRoot);
      return Number.isFinite(y) ? y : null;
    };
    measureMeshBoxPrecise(ghostRoot, _box);
    if (_box.isEmpty()) measureGhostBox();
    if (!_box.isEmpty()) _box.getCenter(_center);
    else _center.set(ghostRoot.position.x, 0, ghostRoot.position.z);
    const floorY = sampleFloorY(_center.x, _center.z);
    let footY = footOf();
    if (footY == null && !_box.isEmpty()) footY = _box.min.y;
    if (footY != null) {
      const lift = (floorY + FOOT_EPS) - footY;
      if (lift > 0) ghostRoot.position.y += lift;
    }
    measureMeshBoxPrecise(ghostRoot, _tmpBox);
    const topBox = _tmpBox.isEmpty() ? _box : _tmpBox;
    const maxTop = floorY + WALL_MAX_H;
    if (!topBox.isEmpty() && topBox.max.y > maxTop) {
      ghostRoot.position.y -= topBox.max.y - maxTop;
      const againFoot = footOf();
      const again = (floorY + FOOT_EPS) - (againFoot == null ? topBox.min.y : againFoot);
      if (again > 0) ghostRoot.position.y += again;
    }
  }

  /** Держать OBB в касании со стеной (XZ); Y не трогаем. */
  function keepFlushToWall() {
    if (wallNormal.lengthSq() < 1e-8) return;
    const keepY = ghostRoot.position.y;
    pushOutOfPlane(wallPlanePoint, wallNormal);
    pullFlushToWall(wallPlanePoint, wallNormal, 0.5);
    ghostRoot.position.y = keepY;
  }

  function invalidateLocalFurnBox() {
    _localFurnBoxValid = false;
  }

  /** Корни мебели под ghostRoot (один wrap или вся группа). */
  function furnitureWrapRoots() {
    if (groupMembers?.length) return groupMembers.map((m) => m.wrap).filter(Boolean);
    return ghost ? [ghost] : [];
  }

  /**
   * AABB содержимого в СК ghostRoot по фактическим вершинам (не quantized boundingBox —
   * иначе шкаф «упирается» за ~40 см до стены).
   * Scale root сбрасываем на время замера — иначе он попадёт и в AABB, и в matrixWorld.
   */
  function ensureLocalFurnBox() {
    if (_localFurnBoxValid) return;
    const wraps = furnitureWrapRoots();
    if (!wraps.length) return;
    _savedPos.copy(ghostRoot.position);
    _savedQuat.copy(ghostRoot.quaternion);
    _savedScale.copy(ghostRoot.scale);
    ghostRoot.position.set(0, 0, 0);
    ghostRoot.quaternion.identity();
    ghostRoot.scale.set(1, 1, 1);
    ghostRoot.updateMatrixWorld(true);
    _selInv.copy(ghostRoot.matrixWorld).invert();
    _localFurnBox.makeEmpty();
    for (const wrap of wraps) {
      if (!wrap) continue;
      measureMeshBoxPrecise(wrap, _box, _selInv);
      if (!_box.isEmpty()) _localFurnBox.union(_box);
    }
    ghostRoot.position.copy(_savedPos);
    ghostRoot.quaternion.copy(_savedQuat);
    ghostRoot.scale.copy(_savedScale);
    ghostRoot.updateMatrixWorld(true);
    if (_localFurnBox.isEmpty()) {
      const hw = Math.max(0.05, (baseSize.w * Math.abs(sx || 1)) * 0.5);
      const hd = Math.max(0.05, (baseSize.d * Math.abs(sz || 1)) * 0.5);
      const hh = Math.max(0.05, baseSize.h * Math.abs(sy || 1));
      _localFurnBox.min.set(-hw, 0, -hd);
      _localFurnBox.max.set(hw, hh, hd);
    }
    _localFurnBoxValid = true;
  }

  /** 8 углов мебели в мире дома (OBB): локальный AABB × matrixWorld ghostRoot. */
  function furnitureWorldCorners() {
    const wraps = furnitureWrapRoots();
    if (!wraps.length) return null;
    ensureLocalFurnBox();
    ghostRoot.updateMatrixWorld(true);
    let i = 0;
    for (let ix = 0; ix < 2; ix++) {
      for (let iy = 0; iy < 2; iy++) {
        for (let iz = 0; iz < 2; iz++) {
          _obCorners[i++]
            .set(
              ix ? _localFurnBox.max.x : _localFurnBox.min.x,
              iy ? _localFurnBox.max.y : _localFurnBox.min.y,
              iz ? _localFurnBox.max.z : _localFurnBox.min.z,
            )
            .applyMatrix4(ghostRoot.matrixWorld);
        }
      }
    }
    return _obCorners;
  }

  function worldObbCorners() {
    return furnitureWorldCorners();
  }

  /** Центр XZ по реальным углам. */
  function furnitureCenterXZ(out = _centXZ) {
    const corners = furnitureWorldCorners();
    if (!corners) {
      out.set(ghostRoot.position.x, 0, ghostRoot.position.z);
      return out;
    }
    out.set(0, 0, 0);
    for (let c = 0; c < 8; c++) {
      out.x += corners[c].x;
      out.z += corners[c].z;
    }
    out.x /= 8;
    out.z /= 8;
    return out;
  }

  /** Вылет габарита от центра вдоль dir (горизонталь) — по углам в мире. */
  function extentAlongDir(dir) {
    const dx = dir.x;
    const dz = dir.z;
    let maxT = 0;
    const ox = ghostRoot.position.x;
    const oz = ghostRoot.position.z;
    if (groupMembers?.length) {
      forEachFootCornerAt(ox, oz, (px, pz) => {
        const t = (px - ox) * dx + (pz - oz) * dz;
        if (t > maxT) maxT = t;
      });
      return Math.max(maxT, 0.05);
    }
    const corners = furnitureWorldCorners();
    if (!corners) return 0.2;
    const c = furnitureCenterXZ();
    for (let i = 0; i < 8; i++) {
      const t = (corners[i].x - c.x) * dx + (corners[i].z - c.z) * dz;
      if (t > maxT) maxT = t;
    }
    return Math.max(maxT, 0.05);
  }

  /** Полуразмер «тарелки» по XZ из углов (для nearLimit). */
  function furnitureRadiusXZ() {
    const corners = furnitureWorldCorners();
    if (!corners) return 0.4;
    const c = furnitureCenterXZ();
    let r = 0;
    for (let i = 0; i < 8; i++) {
      const dx = corners[i].x - c.x;
      const dz = corners[i].z - c.z;
      const d = Math.hypot(dx, dz);
      if (d > r) r = d;
    }
    return Math.max(r, 0.05);
  }

  function pushOutOfPlane(planePoint, planeNormal) {
    const corners = worldObbCorners();
    if (!corners) return;
    const planeD = planeNormal.dot(planePoint);
    let minSide = Infinity;
    for (let c = 0; c < 8; c++) {
      minSide = Math.min(minSide, planeNormal.dot(corners[c]) - planeD);
    }
    if (minSide < WALL_EPS) {
      ghostRoot.position.addScaledVector(planeNormal, WALL_EPS - minSide);
    }
  }

  /** Дожать к стене с стороны взгляда/движения — пока OBB не коснётся. */
  function pullFlushToWall(planePoint, planeNormal, maxPull = 1.2) {
    const corners = worldObbCorners();
    if (!corners) return;
    const planeD = planeNormal.dot(planePoint);
    let minSide = Infinity;
    for (let c = 0; c < 8; c++) {
      minSide = Math.min(minSide, planeNormal.dot(corners[c]) - planeD);
    }
    // Слишком далеко от стены — не притягиваем через комнату.
    if (minSide > maxPull) return;
    if (minSide > WALL_EPS) {
      ghostRoot.position.addScaledVector(planeNormal, WALL_EPS - minSide);
    } else if (minSide < WALL_EPS) {
      ghostRoot.position.addScaledVector(planeNormal, WALL_EPS - minSide);
    }
  }

  function resetWallPassState() {
    wallBumpHold = 0;
    wallBumpTaps = 0;
    wallBumpTapArmed = true;
    wallPassActive = false;
    wallPassTravel = 0;
    _wallPassDir.set(0, 0, 0);
  }

  /** Пока активен проход — стены не блокируют. Иначе всегда упор. */
  function wallAllowsPass(_hit, _moveDir = null) {
    return wallPassActive;
  }

  function closeWallPass(reason) {
    if (!wallPassActive) return;
    wallPassActive = false;
    wallPassTravel = 0;
    wallBumpHold = 0;
    wallBumpTaps = 0;
    wallBumpTapArmed = true;
    _wallPassDir.set(0, 0, 0);
    // без телепорта: если ещё в стене — проход держим до выхода (см. noteWallPassTravel)
    status(reason || "Проход стен: выкл — снова упор");
  }

  function wallPassNeedDist(dir = null) {
    // крупный стол: нужно пройти толщину стены + свой полуразмер, иначе упор в «хвосте»
    return Math.max(WALL_PASS_DIST, furnClearance(dir) * 2.4 + 0.55);
  }

  function openWallPass(dir) {
    wallPassActive = true;
    wallPassTravel = 0;
    wallBumpHold = 0;
    wallBumpTaps = 0;
    wallBumpTapArmed = true;
    if (dir && dir.lengthSq() > 1e-8) _wallPassDir.copy(dir).normalize();
    else _wallPassDir.set(0, 0, 0);
    status(`Проход стены: плавно сквозь · ещё ~${wallPassNeedDist(dir).toFixed(1)} м`);
  }

  /** Тело стены (не полный clearance мебели) — для закрытия прохода у крупных предметов. */
  function furnitureInWallBody(px, pz, pad = 0.08) {
    const polys = getWallObstacles();
    for (const poly of polys) {
      if (!poly?.length || skipFootPoly(poly)) continue;
      if (pointInFootPoly(px, pz, poly)) return true;
      if (closestFootEdge(px, pz, poly).d < pad) return true;
    }
    return false;
  }

  /** Пока в проходе — не выталкивать; закрыть только когда уже вне тела стены. */
  function noteWallPassTravel(moved, dir) {
    if (!wallPassActive) return;
    const inBody = furnitureInWallBody(ghostRoot.position.x, ghostRoot.position.z);
    if (dir && _wallPassDir.lengthSq() > 1e-8 && dir.lengthSq() > 1e-8) {
      if (dir.dot(_wallPassDir) < 0.25) {
        if (!inBody) {
          closeWallPass("Проход стен: смена направления — упор");
          return;
        }
        _wallPassDir.copy(dir).normalize();
      }
    }
    if (moved > 1e-8) wallPassTravel += moved;
    const need = wallPassNeedDist(dir || _wallPassDir);
    if (wallPassTravel >= need && !inBody) {
      closeWallPass("Проход стен: выкл — снова упор");
    }
  }

  function noteWallBumpProgress(dt, isNewPress) {
    if (isNewPress && wallBumpTapArmed) {
      wallBumpTaps += 1;
      wallBumpTapArmed = false;
      status(`Стена: нажатие ${wallBumpTaps}/${WALL_BUMP_TAPS}`);
      if (wallBumpTaps >= WALL_BUMP_TAPS) return true;
    }
    wallBumpHold += dt;
    if (wallBumpHold >= WALL_BUMP_TIME) return true;
    if (!isNewPress && wallBumpTaps < WALL_BUMP_TAPS) {
      const pct = Math.min(99, Math.floor((wallBumpHold / WALL_BUMP_TIME) * 100));
      status(`Стена: удержание ${pct}% · нажатий ${wallBumpTaps}/${WALL_BUMP_TAPS}`);
    }
    return false;
  }

  function ghostProbeOrigin() {
    const c = furnitureCenterXZ();
    const corners = furnitureWorldCorners();
    let y = ghostRoot.position.y + 0.35;
    if (corners) {
      let yMin = Infinity;
      let yMax = -Infinity;
      for (let i = 0; i < 8; i++) {
        yMin = Math.min(yMin, corners[i].y);
        yMax = Math.max(yMax, corners[i].y);
      }
      y = yMin * 0.35 + yMax * 0.65;
    }
    return _tmp.set(c.x, y, c.z);
  }

  /** Только вертикальные стены дома — не пол/плиты/рамы (рамы давали упор далеко от стены). */
  function wallMeshTargets() {
    return hitTargets().filter((m) => {
      if (!m || !m.visible || !m.isMesh) return false;
      // не лучь по самому призраку / размещаемой мебели
      for (let p = m; p; p = p.parent) {
        if (p === ghostRoot || p === placed || p.name === "tour-furniture-ghost") return false;
        if (p.userData?.tourFurn) return false;
      }
      const ud = m.userData || {};
      if (ud.floorSlab || ud.walkTop || ud.roof || ud.ceiling) return false;
      if (ud.finish === "door" || ud.finish === "frame") return false;
      if (ud.finish === "wall") return true;
      if (ud.foot && ud.finish !== "floor") return true;
      return false;
    });
  }

  function findWallHit(origin, direction, maxDist = 4.5) {
    const dir = direction.clone().normalize();
    raycaster.set(origin, dir);
    raycaster.far = maxDist;
    const targets = wallMeshTargets();
    if (!targets.length) return null;
    const hits = raycaster.intersectObjects(targets, true);
    for (const h of hits) {
      if (!h.face) continue;
      _n.copy(h.face.normal).transformDirection(h.object.matrixWorld).normalize();
      if (Math.abs(_n.y) > 0.25) continue; // только почти вертикаль
      // нормаль против луча (к источнику)
      if (_n.dot(dir) > 0) _n.negate();
      return { point: h.point.clone(), normal: _n.clone() };
    }
    return null;
  }

  function findNearbyWallHit(reach, extraDir = null) {
    const origin = ghostProbeOrigin().clone();
    const radius = furnitureRadiusXZ();
    // reach — желаемая дальность; не режем слишком коротко (копии/группы)
    const nearLimit = Math.max(radius + 0.45, Math.min(Math.max(reach, 0.6), radius + 1.8));
    cameraFlatAxes();
    const dirs = [
      _fwd.clone(),
      _fwd.clone().negate(),
      _right.clone(),
      _right.clone().negate(),
      new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)),
      new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)),
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(-1, 0, 0),
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(0, 0, -1),
    ];
    if (extraDir && extraDir.lengthSq() > 1e-8) {
      dirs.unshift(extraDir.clone().normalize());
      dirs.unshift(extraDir.clone().normalize().negate());
    }
    let bestGap = Infinity;
    let bestHit = null;
    let bestDist = Infinity;
    for (const dir of dirs) {
      if (!dir || dir.lengthSq() < 1e-8) continue;
      const hit = findWallHit(origin, dir, nearLimit + 0.35);
      if (!hit) continue;
      const hitDist = origin.distanceTo(hit.point);
      if (hitDist > nearLimit) continue;
      _n.copy(origin).sub(hit.point);
      _n.y = 0;
      if (_n.lengthSq() > 1e-8 && hit.normal.dot(_n) < 0) hit.normal.negate();
      const gap = gapToWallPlane(hit.point, hit.normal);
      if (gap < bestGap - 1e-4 || (Math.abs(gap - bestGap) < 1e-4 && hitDist < bestDist)) {
        bestGap = gap;
        bestHit = hit;
        bestDist = hitDist;
      }
    }
    return bestHit ? { hit: bestHit, gap: bestGap, origin, dist: bestDist } : null;
  }

  /** Выровнять мебель параллельно осям плана (основные стены). */
  function snapYawToPlanAxes() {
    if (yawFree || groupMembers) return;
    planWallAxes();
    const ax = _wallAxisA.x;
    const az = _wallAxisA.z;
    const bx = _wallAxisB.x;
    const bz = _wallAxisB.z;
    const next = nearestAngle(yaw, [
      Math.atan2(ax, az),
      Math.atan2(-ax, -az),
      Math.atan2(bx, bz),
      Math.atan2(-bx, -bz),
    ]);
    const diff = Math.abs(Math.atan2(Math.sin(yaw - next), Math.cos(yaw - next)));
    if (diff < 1e-3) return;
    yaw = next;
    ghostRoot.rotation.set(0, yaw, 0);
    invalidateLocalFurnBox();
  }

  /**
   * При упоре в стену: минимальный доворот параллельно стене (ещё до прохода).
   * Игнорирует yawFree — столкновение = сигнал выровнять «слегка повёрнутое».
   * @returns {boolean} курс изменился
   */
  function snapYawParallelToWall(hit) {
    if (!hit?.normal) return false;
    let nx = hit.normal.x;
    let nz = hit.normal.z;
    const nLen = Math.hypot(nx, nz);
    if (nLen < 1e-8) {
      if (!groupMembers) snapYawToPlanAxes();
      return false;
    }
    nx /= nLen;
    nz /= nLen;
    const curYaw = groupMembers ? ghostRoot.rotation.y : yaw;
    // лицом к стене / от стены / вдоль — ближайший к текущему yaw
    const next = nearestAngle(curYaw, [
      Math.atan2(nx, nz),
      Math.atan2(-nx, -nz),
      Math.atan2(-nz, nx),
      Math.atan2(nz, -nx),
    ]);
    const diff = Math.abs(Math.atan2(Math.sin(curYaw - next), Math.cos(curYaw - next)));
    if (diff < 0.015) return false; // уже параллельно (~0.9°)
    if (groupMembers) {
      ghostRoot.rotation.y = next;
    } else {
      yaw = next;
      ghostRoot.rotation.set(0, yaw, 0);
    }
    invalidateLocalFurnBox();
    ghostRoot.updateMatrixWorld(true);
    return true;
  }

  function snapYawToWallHit(hit) {
    snapYawParallelToWall(hit);
  }

  /**
   * После движения: пересечение только с близкой стеной — вытолкнуть.
   */
  function alignFloorToNearbyWall(moveDir = null) {
    if (wallPassActive) return;
    const near = nearestBlockingFoot(ghostRoot.position.x, ghostRoot.position.z);
    contactWall = null;
    if (!near) return;
    contactWall = { point: near.hit.point.clone(), normal: near.hit.normal.clone() };
    if (near.gap >= WALL_EPS) return;
    if (wallAllowsPass(near.hit, moveDir)) return;
    pushOutOfFootWalls();
  }

  /** Луч из передних углов мебели (по dir) — ближайшая стена. */
  function findWallHitFromCorners(dir, maxDist) {
    const corners = furnitureWorldCorners();
    if (!corners) return null;
    const c = furnitureCenterXZ();
    let best = null;
    let bestAlong = Infinity;
    for (let i = 0; i < 8; i++) {
      const lead = (corners[i].x - c.x) * dir.x + (corners[i].z - c.z) * dir.z;
      if (lead < -0.02) continue; // задние углы не стреляем
      const ox = corners[i].x;
      const oy = Math.max(corners[i].y, ghostRoot.position.y + 0.12);
      const oz = corners[i].z;
      const hit = findWallHit(_corner.set(ox, oy, oz), dir, maxDist);
      if (!hit) continue;
      const along = (hit.point.x - ox) * dir.x + (hit.point.z - oz) * dir.z;
      if (along >= 0 && along < bestAlong) {
        bestAlong = along;
        best = hit;
        _n.copy(_corner).sub(hit.point);
        _n.y = 0;
        if (_n.lengthSq() > 1e-8 && best.normal.dot(_n) < 0) best.normal.negate();
      }
    }
    return best ? { hit: best, along: bestAlong } : null;
  }

  /** Контуры стен в мире (как экскурсия) — надёжнее 3D-лучей. */
  function measureFootPoly(poly) {
    if (poly.maxEdge != null) return;
    let minEdge = Infinity;
    let maxEdge = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < minEdge) minEdge = len;
      if (len > maxEdge) maxEdge = len;
    }
    poly.minEdge = minEdge;
    poly.maxEdge = maxEdge;
  }

  function skipFootPoly(poly) {
    measureFootPoly(poly);
    return poly.minEdge < 0.12 && poly.maxEdge < 0.5;
  }

  function pointInFootPoly(px, pz, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0];
      const yi = poly[i][1];
      const xj = poly[j][0];
      const yj = poly[j][1];
      if ((yi > pz) !== (yj > pz) && px < ((xj - xi) * (pz - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function closestFootEdge(px, pz, poly) {
    let best = Infinity;
    let qx = px;
    let qy = pz;
    let tx = 1;
    let ty = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      const raw = len2 ? ((px - a[0]) * dx + (pz - a[1]) * dy) / len2 : 0;
      const t = Math.max(0, Math.min(1, raw));
      const cx = a[0] + t * dx;
      const cy = a[1] + t * dy;
      const d = Math.hypot(px - cx, pz - cy);
      if (d < best) {
        best = d;
        qx = cx;
        qy = cy;
        tx = dx;
        ty = dy;
      }
    }
    return { d: best, qx, qy, tx, ty };
  }

  function hitFromFootEdge(px, pz, edge) {
    let nx = px - edge.qx;
    let nz = pz - edge.qy;
    const len = Math.hypot(nx, nz);
    if (len < 1e-8) {
      // наружу от касательной
      nx = -edge.ty;
      nz = edge.tx;
      const nlen = Math.hypot(nx, nz) || 1;
      nx /= nlen;
      nz /= nlen;
    } else {
      nx /= len;
      nz /= len;
    }
    return {
      point: new THREE.Vector3(edge.qx, ghostRoot.position.y + 0.5, edge.qy),
      normal: new THREE.Vector3(nx, 0, nz),
    };
  }

  /** Полуразмер к стене: вдоль dir, иначе к нормали контакта / мин. сторона — не диагональ. */
  function furnClearance(dir = null) {
    if (dir && dir.lengthSq() > 1e-8) {
      return Math.max(extentAlongDir(dir), 0.05) + 0.015;
    }
    if (contactWall?.normal) {
      _n.copy(contactWall.normal).negate();
      return Math.max(extentAlongDir(_n), 0.05) + 0.015;
    }
    planWallAxes();
    const ex = extentAlongDir(_wallAxisA);
    const ez = extentAlongDir(_wallAxisB);
    return Math.max(0.05, Math.min(ex, ez)) + 0.015;
  }

  /** Локальный AABB содержимого wrap в СК wrap (для OBB-углов члена группы). */
  function measureWrapLocalBox(wrap, out) {
    if (!wrap) {
      out.makeEmpty();
      return out;
    }
    wrap.updateMatrixWorld(true);
    _selInv.copy(wrap.matrixWorld).invert();
    return measureMeshBoxPrecise(wrap, out, _selInv);
  }

  /**
   * Углы пятна в мире при положении ghostRoot → (rootX, rootZ).
   * Группа: OBB каждого объекта отдельно — не world-AABB и не общий бокс группы.
   */
  function forEachFootCornerAt(rootX, rootZ, fn) {
    const dx = rootX - ghostRoot.position.x;
    const dz = rootZ - ghostRoot.position.z;
    const seen = [];
    const emit = (px, pz) => {
      for (let s = 0; s < seen.length; s += 2) {
        if (Math.abs(seen[s] - px) < 1e-4 && Math.abs(seen[s + 1] - pz) < 1e-4) return;
      }
      seen.push(px, pz);
      fn(px, pz);
    };

    if (groupMembers?.length) {
      ghostRoot.updateMatrixWorld(true);
      for (const m of groupMembers) {
        const wrap = m.wrap;
        if (!wrap) continue;
        measureWrapLocalBox(wrap, _selBox);
        if (_selBox.isEmpty()) continue;
        wrap.updateMatrixWorld(true);
        for (let ix = 0; ix < 2; ix++) {
          for (let iy = 0; iy < 2; iy++) {
            for (let iz = 0; iz < 2; iz++) {
              _corner
                .set(
                  ix ? _selBox.max.x : _selBox.min.x,
                  iy ? _selBox.max.y : _selBox.min.y,
                  iz ? _selBox.max.z : _selBox.min.z,
                )
                .applyMatrix4(wrap.matrixWorld);
              emit(_corner.x + dx, _corner.z + dz);
            }
          }
        }
      }
      if (!seen.length) emit(rootX, rootZ);
      return;
    }

    const corners = furnitureWorldCorners();
    if (!corners) {
      emit(rootX, rootZ);
      return;
    }
    for (let i = 0; i < 8; i++) {
      emit(corners[i].x + dx, corners[i].z + dz);
    }
  }

  function disposeGroupBoundsHelper() {
    for (const h of groupMemberHelpers) {
      if (h.parent) h.parent.remove(h);
      h.geometry?.dispose?.();
      h.material?.dispose?.();
    }
    groupMemberHelpers = [];
  }

  function disposeSingleMarchHelper() {
    const h = singleMarchHelper;
    if (!h) return;
    if (h.parent) h.parent.remove(h);
    h.geometry?.dispose?.();
    h.material?.dispose?.();
    singleMarchHelper = null;
  }

  function marchingLineMaterial() {
    return new THREE.ShaderMaterial({
      uniforms: { uTime: marchTime },
      depthTest: false,
      toneMapped: false,
      vertexShader: `
        attribute float aLen;
        varying float vLen;
        void main() {
          vLen = aLen;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying float vLen;
        uniform float uTime;
        void main() {
          float x = fract(vLen - uTime);
          vec3 col = x < 0.25 ? vec3(0.12, 0.82, 0.22)
            : x < 0.50 ? vec3(1.0, 0.88, 0.08)
            : x < 0.75 ? vec3(0.94, 0.16, 0.10)
            : vec3(1.0, 1.0, 1.0);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
  }

  /** Рёбра бокса: aLen 0→1 вдоль каждого ребра, цвет бежит по всей грани. */
  function marchingEdges(box) {
    box.getSize(_size);
    box.getCenter(_center);
    const boxGeo = new THREE.BoxGeometry(
      Math.max(_size.x, 0.02),
      Math.max(_size.y, 0.02),
      Math.max(_size.z, 0.02),
    );
    const edges = new THREE.EdgesGeometry(boxGeo);
    boxGeo.dispose();
    const pos = edges.getAttribute("position");
    const len = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i += 2) len[i + 1] = 1;
    edges.setAttribute("aLen", new THREE.BufferAttribute(len, 1));
    const lines = new THREE.LineSegments(edges, marchingLineMaterial());
    lines.position.copy(_center);
    lines.userData.selectHelper = true;
    lines.raycast = () => {};
    lines.renderOrder = 22;
    return lines;
  }

  /** Подсветка правки: бегущий каркас по габариту каждого члена группы. */
  function ensureGroupMemberHelpers() {
    if (!groupMembers?.length) {
      disposeGroupBoundsHelper();
      disposeSingleMarchHelper();
      return;
    }
    if (groupMemberHelpers.length === groupMembers.length) return;
    disposeGroupBoundsHelper();
    disposeSingleMarchHelper();
    for (const m of groupMembers) {
      const wrap = m.wrap;
      if (!wrap) continue;
      measureWrapLocalBox(wrap, _selBox);
      if (_selBox.isEmpty() && m.data0) {
        const w = Math.max(0.05, (m.data0.cmW || 0.8) * Math.abs(m.data0.sx || 1));
        const d = Math.max(0.05, (m.data0.cmD || 0.8) * Math.abs(m.data0.sz || 1));
        const h = Math.max(0.05, (m.data0.cmH || 0.8) * Math.abs(m.data0.sy || 1));
        _selBox.min.set(-w * 0.5, 0, -d * 0.5);
        _selBox.max.set(w * 0.5, h, d * 0.5);
      }
      if (_selBox.isEmpty()) continue;
      const lines = marchingEdges(_selBox);
      wrap.add(lines);
      groupMemberHelpers.push(lines);
    }
  }

  function ensureSingleMarchHelper() {
    if (!ghost) {
      disposeSingleMarchHelper();
      return;
    }
    if (singleMarchHelper && singleMarchHelper.parent === ghost) return;
    disposeSingleMarchHelper();
    measureWrapLocalBox(ghost, _selBox);
    if (_selBox.isEmpty()) {
      const w = Math.max(0.05, baseSize?.w || 0.8);
      const d = Math.max(0.05, baseSize?.d || 0.8);
      const h = Math.max(0.05, baseSize?.h || 0.8);
      _selBox.min.set(-w * 0.5, 0, -d * 0.5);
      _selBox.max.set(w * 0.5, h, d * 0.5);
    }
    singleMarchHelper = marchingEdges(_selBox);
    ghost.add(singleMarchHelper);
  }

  function furnitureBlockedAt(px, pz, _clearanceIgnored) {
    const polys = getWallObstacles();
    let hit = false;
    forEachFootCornerAt(px, pz, (cx, cz) => {
      if (hit) return;
      for (const poly of polys) {
        if (!poly?.length || skipFootPoly(poly)) continue;
        if (pointInFootPoly(cx, cz, poly)) {
          hit = true;
          return;
        }
        if (closestFootEdge(cx, cz, poly).d < FOOT_PAD) {
          hit = true;
          return;
        }
      }
    });
    return hit;
  }

  /** Центр уже в теле стены — выталкивать нельзя, только плавный выход движением. */
  function furnitureInsideAnyWall(px, pz) {
    const polys = getWallObstacles();
    let inside = false;
    forEachFootCornerAt(px, pz, (cx, cz) => {
      if (inside) return;
      for (const poly of polys) {
        if (!poly?.length || skipFootPoly(poly)) continue;
        if (pointInFootPoly(cx, cz, poly)) {
          inside = true;
          return;
        }
      }
    });
    return inside;
  }

  /** Ближайший упор по углам пятна при корне (px,pz). gap < 0 — пересечение. */
  function nearestBlockingFoot(px, pz, _clearanceIgnored) {
    const polys = getWallObstacles();
    let best = null;
    let bestGap = Infinity;
    forEachFootCornerAt(px, pz, (cx, cz) => {
      for (const poly of polys) {
        if (!poly?.length || skipFootPoly(poly)) continue;
        const inside = pointInFootPoly(cx, cz, poly);
        const edge = closestFootEdge(cx, cz, poly);
        const gap = inside ? -edge.d - FOOT_PAD : edge.d - FOOT_PAD;
        if (gap < bestGap) {
          bestGap = gap;
          best = {
            edge,
            gap,
            inside,
            hit: hitFromFootEdge(cx, cz, edge),
          };
        }
      }
    });
    return best;
  }

  function floorWallClearance() {
    return mount === "wall" ? WALL_EPS : WALL_CLEAR;
  }

  function pushOutOfFootWalls(_clearanceIgnored) {
    if (wallPassActive) return;
    const clear = floorWallClearance();
    let px = ghostRoot.position.x;
    let pz = ghostRoot.position.z;
    for (let pass = 0; pass < 12; pass++) {
      const near = nearestBlockingFoot(px, pz);
      if (!near || near.gap >= clear) break;
      if (wallAllowsPass(near.hit)) break;
      let nx = near.hit.normal.x;
      let nz = near.hit.normal.z;
      const toX = px - near.hit.point.x;
      const toZ = pz - near.hit.point.z;
      if (nx * toX + nz * toZ < 0) {
        nx = -nx;
        nz = -nz;
      }
      const push = Math.max(clear, -near.gap + clear);
      px += nx * push;
      pz += nz * push;
      ghostRoot.position.x = px;
      ghostRoot.position.z = pz;
      ghostRoot.updateMatrixWorld(true);
      contactWall = {
        point: near.hit.point.clone(),
        normal: new THREE.Vector3(nx, 0, nz),
      };
    }
    ghostRoot.position.x = px;
    ghostRoot.position.z = pz;
  }

  /**
   * После spawn/load: низ ≥ FOOT_CLEAR над полом.
   * Стены здесь НЕ двигаем — AABB повёрнутого шкафа раздувается на десятки см.
   * Зазор 1 см до стены — при росте/движении (`WALL_CLEAR` / `NICHE_CLEAR`).
   */
  function ensurePlacedClearances(holder, data = null) {
    if (!holder) return;
    // настенные — не прижимать к полу (ТВ)
    if (data?.wall) return;
    holder.updateMatrixWorld(true);
    // stick: низ на столешницу, если предмет настольный и стол под ним, иначе на пол
    const tabletop = catalogById.get(data?.id)?.seat === "table";
    snapRootFeetToFloor(holder, { stickToFloor: true, tabletop });
  }

  /** Доля шага к want без входа в стену (группа / крупная мебель). */
  function maxFreeMoveFrac(wantX, wantZ) {
    if (!furnitureBlockedAt(wantX, wantZ) && !furnitureInsideAnyWall(wantX, wantZ)) return 1;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) * 0.5;
      const mx = _movePrev.x + (wantX - _movePrev.x) * mid;
      const mz = _movePrev.z + (wantZ - _movePrev.z) * mid;
      if (furnitureBlockedAt(mx, mz) || furnitureInsideAnyWall(mx, mz)) hi = mid;
      else lo = mid;
    }
    return lo;
  }

  /**
   * Стрелки: упор по контурам стен (foot) — и для группы.
   * Удержание или 3 нажатия → проход. «Уже внутри» сам проход не открывает.
   */
  function resolveMoveAgainstWalls(move, dt) {
    _movePrev.copy(ghostRoot.position);
    _moveDelta.copy(move).multiplyScalar(STEP * dt);
    const dist = _moveDelta.length();
    if (dist < 1e-8) {
      wallBumpTapArmed = true;
      wallBumpHold = 0;
      return false;
    }
    contactWall = null;

    const dir = _moveDelta.clone().normalize();
    ghostRoot.position.copy(_movePrev);
    ghostRoot.updateMatrixWorld(true);
    const clearance = furnClearance(dir);
    const wantX = _movePrev.x + _moveDelta.x;
    const wantZ = _movePrev.z + _moveDelta.z;

    if (wallPassActive) {
      ghostRoot.position.x = wantX;
      ghostRoot.position.z = wantZ;
      ghostRoot.updateMatrixWorld(true);
      noteWallPassTravel(dist, dir);
      return false;
    }

    // внутри стены без режима прохода — вытолкнуть, не ехать сквозь
    if (furnitureInsideAnyWall(_movePrev.x, _movePrev.z)) {
      pushOutOfFootWalls();
      if (furnitureInsideAnyWall(ghostRoot.position.x, ghostRoot.position.z)) {
        ghostRoot.position.copy(_movePrev);
        ghostRoot.updateMatrixWorld(true);
      }
    }

    const nearAt = nearestBlockingFoot(ghostRoot.position.x, ghostRoot.position.z)
      || nearestBlockingFoot(wantX, wantZ);
    const blockHit = nearAt?.hit || null;
    const wantBlocked = furnitureBlockedAt(wantX, wantZ)
      || furnitureInsideAnyWall(wantX, wantZ);
    // Только у самого контакта (не 25 см) — иначе унитаз/шкаф «упираются» за полметра до стены.
    const CONTACT_APPROACH = 0.04;
    const pressingIntoWall = !!(
      blockHit
      && nearAt.gap < CONTACT_APPROACH
      && dir.dot(blockHit.normal) < -0.12
    );

    if (!wantBlocked && !pressingIntoWall) {
      ghostRoot.position.x = wantX;
      ghostRoot.position.z = wantZ;
      ghostRoot.updateMatrixWorld(true);
      pushOutOfFootWalls(clearance);
      wallBumpHold = 0;
      wallBumpTaps = 0;
      wallBumpTapArmed = true;
      return false;
    }

    if (wantBlocked) {
      const frac = maxFreeMoveFrac(wantX, wantZ);
      ghostRoot.position.x = _movePrev.x + (wantX - _movePrev.x) * frac;
      ghostRoot.position.z = _movePrev.z + (wantZ - _movePrev.z) * frac;
      ghostRoot.updateMatrixWorld(true);
      pushOutOfFootWalls(clearance);
      if (frac < 0.08 && blockHit) {
        const tx = -blockHit.normal.z;
        const tz = blockHit.normal.x;
        const along = _moveDelta.x * tx + _moveDelta.z * tz;
        if (Math.abs(along) > 1e-6) {
          const sx = _movePrev.x + tx * along;
          const sz = _movePrev.z + tz * along;
          if (!furnitureBlockedAt(sx, sz) && !furnitureInsideAnyWall(sx, sz)) {
            ghostRoot.position.x = sx;
            ghostRoot.position.z = sz;
            ghostRoot.updateMatrixWorld(true);
            pushOutOfFootWalls(clearance);
          }
        }
      }
    } else {
      // Уже почти вплотную и жмём в стену — шаг разрешаем, вытолкнет pushOut (не стопорить за 25 см).
      ghostRoot.position.x = wantX;
      ghostRoot.position.z = wantZ;
      ghostRoot.updateMatrixWorld(true);
      pushOutOfFootWalls(clearance);
    }

    const hitNow = nearestBlockingFoot(ghostRoot.position.x, ghostRoot.position.z)?.hit || blockHit;
    if (hitNow && !wallPassActive) {
      contactWall = { point: hitNow.point.clone(), normal: hitNow.normal.clone() };
      if (snapYawParallelToWall(hitNow)) {
        pushOutOfFootWalls();
      }
    }

    const open = noteWallBumpProgress(dt, wallBumpTapArmed);
    if (open) {
      openWallPass(dir);
      const stepIn = Math.max(dist, Math.min(0.45, clearance * 0.55 + 0.1));
      ghostRoot.position.x = _movePrev.x + dir.x * stepIn;
      ghostRoot.position.z = _movePrev.z + dir.z * stepIn;
      ghostRoot.updateMatrixWorld(true);
      noteWallPassTravel(stepIn, dir);
      return false;
    }
    return true;
  }

  function pushOutOfNearbyWalls() {
    if (wallPassActive) return;
    const clear = floorWallClearance();
    const near = nearestBlockingFoot(ghostRoot.position.x, ghostRoot.position.z);
    contactWall = null;
    if (!near || near.gap >= clear) return;
    if (wallAllowsPass(near.hit)) return;
    pushOutOfFootWalls();
  }

  /** Зазор ближайшей точки OBB до плоскости стены (в комнату > 0). */
  function gapToWallPlane(planePoint, planeNormal) {
    const corners = worldObbCorners();
    if (!corners) return Infinity;
    const planeD = planeNormal.dot(planePoint);
    let minSide = Infinity;
    for (let c = 0; c < 8; c++) {
      minSide = Math.min(minSide, planeNormal.dot(corners[c]) - planeD);
    }
    return minSide;
  }

  /**
   * Прижим к стене для PgUp/PgDn: без телепорта на hit.point (из‑за него ТВ «исчезал»).
   * Берём текущую позу и проецируем на плоскость стены.
   */
  /** Обновить плоскость стены только если нормаль не «перепрыгнула» на другую грань. */
  function adoptWallHit(hit) {
    if (!hit?.normal) return false;
    _n.copy(hit.normal);
    _n.y = 0;
    if (_n.lengthSq() < 1e-8) return false;
    _n.normalize();
    if (wallNormal.lengthSq() > 1e-8) {
      if (_n.dot(wallNormal) < 0) _n.negate();
      if (_n.dot(wallNormal) < 0.72) return false;
    }
    wallNormal.copy(_n);
    wallPlanePoint.copy(hit.point);
    return true;
  }

  function ensureWallMountForLift() {
    if (mount === "wall") return true;
    applySurface(); // обновить contactWall
    let hit = contactWall;
    if (!hit) {
      // короткий поиск только рядом
      measureGhostBox();
      const origin = _tmp.set(_center.x, Math.max(_center.y, _box.min.y + 0.25), _center.z);
      cameraFlatAxes();
      let best = null;
      let bestGap = Infinity;
      for (const dir of [_fwd, _fwd.clone().negate(), _right, _right.clone().negate()]) {
        const h = findWallHit(origin, dir, 0.85);
        if (!h) continue;
        const g = Math.abs(gapToWallPlane(h.point, h.normal));
        if (g < bestGap) {
          bestGap = g;
          best = h;
        }
      }
      hit = best;
    }
    if (!hit) {
      status("PgUp/PgDown: нет стены рядом — придвиньте стрелками или T");
      return false;
    }
    const gap = gapToWallPlane(hit.point, hit.normal);
    // слишком далеко — не приклеивать (иначе прыжок сквозь дом)
    if (gap > 0.45 && gap < 1e6) {
      status("PgUp/PgDown: сначала вплотную к стене");
      return false;
    }
    mount = "wall";
    wallNormal.copy(hit.normal);
    wallNormal.y = 0;
    if (wallNormal.lengthSq() > 1e-8) wallNormal.normalize();
    wallPlanePoint.copy(hit.point);
    // якорь = текущая поза как есть (край у стены). Не проецировать на плоскость —
    // иначе центр «прыгает» внутрь стены.
    wallAnchor.copy(ghostRoot.position);
    yawFree = true;
    applySurface();
    return true;
  }

  function hideProjections() {
    projCursor = 0;
    for (const slot of projSlots) slot.mesh.visible = false;
  }

  function allocProj(kind) {
    let slot = projSlots[projCursor];
    if (!slot) {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), kind === "floor" ? projMat : wallMat);
      mesh.rotation.order = "YXZ";
      mesh.frustumCulled = false;
      mesh.renderOrder = 2;
      mesh.raycast = () => {};
      mesh.visible = false;
      scene.add(mesh);
      slot = { mesh, kind };
      projSlots.push(slot);
    } else if (slot.kind !== kind) {
      slot.mesh.material = kind === "floor" ? projMat : wallMat;
      slot.kind = kind;
    }
    slot.mesh.visible = true;
    projCursor += 1;
    return slot.mesh;
  }

  /** 8 углов локального AABB в мире. Индекс 4 = +X от 0, индекс 1 = +Z от 0. */
  function fillWrapCorners(box, matrixWorld, out) {
    let i = 0;
    for (let ix = 0; ix < 2; ix++) {
      for (let iy = 0; iy < 2; iy++) {
        for (let iz = 0; iz < 2; iz++) {
          out[i].set(
            ix ? box.max.x : box.min.x,
            iy ? box.max.y : box.min.y,
            iz ? box.max.z : box.min.z,
          ).applyMatrix4(matrixWorld);
          i += 1;
        }
      }
    }
  }

  /** Локальный бокс как у жёлтой обводки (видимый корпус, без каталожного cm). */
  function outlineLocalBox(wrap, out) {
    measureWrapLocalBox(wrap, out);
    if (!out.isEmpty()) return out;
    const w = Math.max(0.05, baseSize.w);
    const d = Math.max(0.05, baseSize.d);
    const h = Math.max(0.05, baseSize.h);
    out.min.set(-w * 0.5, 0, -d * 0.5);
    out.max.set(w * 0.5, h, d * 0.5);
    return out;
  }

  function placeFloorOutline(corners) {
    const w = Math.max(0.02, corners[0].distanceTo(corners[4]));
    const d = Math.max(0.02, corners[0].distanceTo(corners[1]));
    _center.set(0, 0, 0);
    for (let i = 0; i < 8; i++) _center.add(corners[i]);
    _center.multiplyScalar(0.125);
    _tmp.copy(corners[4]).sub(corners[0]);
    const yaw = Math.atan2(-_tmp.z, _tmp.x);
    const mesh = allocProj("floor");
    mesh.scale.set(w, d, 1);
    mesh.position.set(_center.x, sampleFloorY(_center.x, _center.z) + 0.012, _center.z);
    mesh.rotation.set(-Math.PI / 2, yaw, 0);
  }

  function collectNearbyWalls(corners, hits) {
    hits.length = 0;
    _center.set(0, 0, 0);
    for (let i = 0; i < 8; i++) _center.add(corners[i]);
    _center.multiplyScalar(0.125);
    _tmp.copy(corners[4]).sub(corners[0]);
    _tmp.y = 0;
    if (_tmp.lengthSq() > 1e-8) {
      _tmp.normalize();
      _projDirs[0].copy(_tmp);
      _projDirs[1].copy(_tmp).negate();
    } else {
      _projDirs[0].set(0, 0, 0);
      _projDirs[1].set(0, 0, 0);
    }
    _tmp.copy(corners[1]).sub(corners[0]);
    _tmp.y = 0;
    if (_tmp.lengthSq() > 1e-8) {
      _tmp.normalize();
      _projDirs[2].copy(_tmp);
      _projDirs[3].copy(_tmp).negate();
    } else {
      _projDirs[2].set(0, 0, 0);
      _projDirs[3].set(0, 0, 0);
    }
    _projDirs[4].set(1, 0, 0);
    _projDirs[5].set(-1, 0, 0);
    _projDirs[6].set(0, 0, 1);
    _projDirs[7].set(0, 0, -1);
    for (let di = 0; di < 8; di++) {
      const dir = _projDirs[di];
      if (dir.lengthSq() < 1e-8) continue;
      const hit = findWallHit(_center, dir, PROJ_WALL_REACH + 1.2);
      if (!hit) continue;
      _n.copy(hit.normal);
      _n.y = 0;
      if (_n.lengthSq() < 1e-8) continue;
      _n.normalize();
      if (_n.dot(_tmp.copy(_center).sub(hit.point)) < 0) _n.negate();
      let gap = Infinity;
      for (let i = 0; i < 8; i++) {
        const dist = _n.dot(_tmp.copy(corners[i]).sub(hit.point));
        if (dist < gap) gap = dist;
      }
      if (gap > PROJ_WALL_REACH || gap < -0.25) continue;
      const planeC = _n.dot(hit.point);
      let dup = false;
      for (let h = 0; h < hits.length; h++) {
        const prev = hits[h];
        if (prev.normal.dot(_n) > 0.9 && Math.abs(prev.normal.dot(prev.point) - planeC) < 0.2) {
          dup = true;
          break;
        }
      }
      if (dup || hits.length >= _wallHitPool.length) continue;
      const slot = _wallHitPool[hits.length];
      slot.point.copy(hit.point);
      slot.normal.copy(_n);
      hits.push(slot);
    }
    return hits;
  }

  function placeWallOutline(corners, hit) {
    _n.copy(hit.normal);
    if (_n.lengthSq() < 1e-8) return;
    _n.normalize();
    _tangent.set(_n.z, 0, -_n.x);
    if (_tangent.lengthSq() < 1e-8) return;
    _tangent.normalize();
    const px = hit.point.x;
    const py = hit.point.y;
    const pz = hit.point.z;
    let uMin = Infinity;
    let uMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    for (let i = 0; i < 8; i++) {
      const c = corners[i];
      const dx = c.x - px;
      const dy = c.y - py;
      const dz = c.z - pz;
      const pd = dx * _n.x + dz * _n.z;
      const qx = dx - _n.x * pd;
      const qy = dy;
      const qz = dz - _n.z * pd;
      const u = qx * _tangent.x + qz * _tangent.z;
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (qy < vMin) vMin = qy;
      if (qy > vMax) vMax = qy;
    }
    const uc = (uMin + uMax) * 0.5;
    const vc = (vMin + vMax) * 0.5;
    const mesh = allocProj("wall");
    mesh.scale.set(Math.max(0.02, uMax - uMin), Math.max(0.02, vMax - vMin), 1);
    mesh.position.set(
      px + _tangent.x * uc + _n.x * 0.015,
      py + vc,
      pz + _tangent.z * uc + _n.z * 0.015,
    );
    _projBasis.makeBasis(_tangent, _up, _n);
    mesh.quaternion.setFromRotationMatrix(_projBasis);
  }

  const _nearbyWalls = [];

  function projectOutline(wrap) {
    if (!wrap) return;
    outlineLocalBox(wrap, _selBox);
    wrap.updateMatrixWorld(true);
    fillWrapCorners(_selBox, wrap.matrixWorld, _projCorners);
    placeFloorOutline(_projCorners);
    collectNearbyWalls(_projCorners, _nearbyWalls);
    for (let i = 0; i < _nearbyWalls.length; i++) placeWallOutline(_projCorners, _nearbyWalls[i]);
  }

  function updateProjections() {
    beginProjections();
    if (groupMembers?.length) {
      ensureGroupMemberHelpers();
      for (const m of groupMembers) projectOutline(m.wrap);
    } else if (ghost) {
      disposeGroupBoundsHelper();
      ensureSingleMarchHelper();
      projectOutline(ghost);
    }
    endProjections();
  }

  function beginProjections() {
    projCursor = 0;
  }

  function endProjections() {
    for (let i = projCursor; i < projSlots.length; i++) projSlots[i].mesh.visible = false;
  }

  function exitSelectMode() {
    clearSelectHighlight();
    if (mode === "delete" || mode === "edit" || mode === "copy") setMode("none");
    publishHint();
  }

  function cycleSelect(delta) {
    if (mode === "place" || !records.length) return;
    const idx = (selectIndex + delta + records.length) % records.length;
    applyPointerSelection(idx, false);
  }

  /** E — правка выделенного. */
  function editSelection() {
    if (!canEditFurniture()) return;
    if (mode === "place") {
      status("Сначала Enter или Esc");
      return;
    }
    const list = selectedRecords();
    if (!list.length) {
      status("Сначала выберите мебель кликом");
      return;
    }
    if (list.length === 1) beginSingleEdit(list[0]);
    else beginGroupEdit(list);
  }

  /** C — копия выделенного. */
  function copySelection() {
    if (!canEditFurniture()) return;
    if (mode === "place") {
      status("Сначала Enter или Esc");
      return;
    }
    const list = selectedRecords();
    if (!list.length) {
      status("Сначала выберите мебель кликом");
      return;
    }
    if (list.length === 1) beginSingleCopy(list[0]);
    else beginGroupCopy(list);
  }

  /** X — удалить выделенное (Delete не удаляет). */
  function deleteSelection() {
    if (!canEditFurniture()) return;
    if (mode === "place") {
      status("Сначала Enter или Esc");
      return;
    }
    const list = selectedRecords();
    if (!list.length) {
      status("Сначала выберите мебель кликом");
      return;
    }
    deleteSelectedGroup(list);
  }

  function applyRecordPoseToGhost(data, worldPos) {
    baseSize = {
      w: data.cmW || footprintFromCm(ghostItem?.cm).w,
      d: data.cmD || footprintFromCm(ghostItem?.cm).d,
      h: data.cmH || footprintFromCm(ghostItem?.cm).h,
    };
    sx = Math.max(0.05, Math.abs(data.sx || 1));
    sy = Math.max(0.05, Math.abs(data.sy || 1));
    sz = Math.max(0.05, Math.abs(data.sz || 1));
    mirror = !!data.mirror;
    mirrorZ = !!data.mirrorZ;
    yaw = data.yaw || 0;
    yawFree = false;
    mount = data.wall ? "wall" : "floor";
    ghostRoot.position.copy(worldPos);
    ghostRoot.rotation.set(0, yaw, 0);
    ghostRoot.scale.set(1, 1, 1);
    wallAnchor.copy(ghostRoot.position);
    if (mount === "wall") {
      wallNormal.set(Math.sin(yaw), 0, Math.cos(yaw));
      wallPlanePoint.copy(ghostRoot.position);
    }
    applyGhostScale();
    invalidateLocalFurnBox();
    resetWallPassState();
  }

  /** Одна правка: как обычный place (стрелки + упор в стены). */
  function beginSingleEdit(rec) {
    if (!rec?.holder) {
      status("Сначала выберите мебель");
      return;
    }
    clearSelectHighlight();
    clearGhost();
    const holder = rec.holder;
    const wrap = holder.children[0];
    const model = wrap?.children?.[0];
    if (!wrap || !model) {
      status("Некорректный объект мебели");
      return;
    }
    const item = catalogById.get(rec.data.id) || {
      id: rec.data.id,
      file: rec.data.file,
      cm: [(rec.data.cmW || 0.8) * 100, (rec.data.cmD || 0.8) * 100, (rec.data.cmH || 0.8) * 100],
    };
    const uid = rec.data.uid;
    for (let i = records.length - 1; i >= 0; i--) {
      if (records[i].data.uid === uid) {
        const h = records[i].holder;
        if (h && h !== holder) placed.remove(h);
        records.splice(i, 1);
      }
    }
    placed.remove(holder);
    rec._savedPos = holder.position.clone();
    rec._savedYaw = holder.rotation.y;
    holder.remove(wrap);
    ghostify(model);
    wrap.position.set(0, 0, 0);
    wrap.rotation.set(0, 0, 0);
    ghostRoot.add(wrap);
    ghost = wrap;
    ghostModel = model;
    ghostItem = item;
    editingRec = rec;
    groupMembers = null;
    placeIntent = "edit";
    insertPhase = "tune";
    ghostRoot.visible = true;
    rec._undoBefore = cloneFurnData(rec.data);
    applyRecordPoseToGhost(rec.data, holder.position);
    syncBaseSizeFromModel(model);
    takeTone(rec.data);
    paintTone(model, toneB, toneC);
    setMode("place");
    applySurface({ throughWalls: true });
    status(`Правка ${item.id}: ←↑↓→ — двигать · Home/End — вращать · Insert/Delete — зеркало · - = — высота · Enter · Esc`);
    publishHint();
  }

  /** Одна копия: сразу в tune со стенами (не groupMembers). */
  async function beginSingleCopy(rec) {
    if (!rec?.holder) {
      status("Сначала выберите мебель");
      return;
    }
    clearSelectHighlight();
    editingRec = null;
    placeIntent = "copy";
    clearGhost();
    const item = catalogById.get(rec.data.id) || {
      id: rec.data.id,
      file: rec.data.file,
      cm: [(rec.data.cmW || 0.8) * 100, (rec.data.cmD || 0.8) * 100, (rec.data.cmH || 0.8) * 100],
    };
    if (!item.file) {
      status("Не удалось копировать");
      return;
    }
    try {
      const model = await loadModel(item.file, item.id);
      ghostify(model);
      model.position.set(0, 0, 0);
      model.scale.set(1, 1, 1);
      model.updateMatrixWorld(true);
      const cmW = rec.data.cmW || footprintFromCm(item.cm).w;
      const cmD = rec.data.cmD || footprintFromCm(item.cm).d;
      const cmH = rec.data.cmH || footprintFromCm(item.cm).h;
      fitAndSeatModel(model, item.id, { w: cmW, d: cmD, h: cmH });
      syncBaseSizeFromModel(model);
      const wrap = new THREE.Group();
      wrap.add(model);
      ghostModel = model;
      ghost = wrap;
      ghostItem = item;
      ghostRoot.add(wrap);
      groupMembers = null;
      insertPhase = "tune";
      ghostRoot.visible = true;
      takeTone(rec.data);
      paintTone(model, toneB, toneC);
      applyRecordPoseToGhost(
        { ...rec.data, cmW, cmD, cmH },
        rec.holder.position.clone(),
      );
      setMode("place");
      applySurface({ throughWalls: true });
      status(`Копия ${item.id}: ←↑↓→ — двигать · Insert/Delete — зеркало · - = — высота · Enter · Esc`);
      publishHint();
    } catch (err) {
      console.warn(err);
      status("Не удалось копировать");
      clearGhost();
      setMode("none");
      if (rec.data?.uid) selectedUids.add(rec.data.uid);
      refreshSelectHighlight();
      publishHint();
    }
  }

  function spotFree(worldPos, minDist) {
    const d2 = minDist * minDist;
    for (const r of records) {
      if (!r.holder?.visible) continue;
      const dx = r.holder.position.x - worldPos.x;
      const dz = r.holder.position.z - worldPos.z;
      if (dx * dx + dz * dz < d2) return false;
    }
    return true;
  }

  /** Смещение копии рядом с оригиналом (экскурсия). */
  function offsetBeside(rec) {
    cameraFlatAxes();
    const w = (rec.data.cmW || 0.8) * (rec.data.sx || 1);
    const d = (rec.data.cmD || 0.8) * (rec.data.sz || 1);
    const step = Math.max(w, d, 0.5) + 0.22;
    const candidates = [];
    if (rec.data.wall) {
      const n = new THREE.Vector3(Math.sin(rec.data.yaw || 0), 0, Math.cos(rec.data.yaw || 0));
      const t = new THREE.Vector3(-n.z, 0, n.x);
      candidates.push(t.clone().multiplyScalar(step), t.clone().multiplyScalar(-step));
    }
    candidates.push(
      _right.clone().multiplyScalar(step),
      _right.clone().multiplyScalar(-step),
      _fwd.clone().multiplyScalar(step),
      _fwd.clone().multiplyScalar(-step),
    );
    const base = rec.holder.position;
    for (const off of candidates) {
      _tmp.set(base.x + off.x, base.y, base.z + off.z);
      if (spotFree(_tmp, step * 0.4)) return _tmp.clone();
    }
    return new THREE.Vector3(base.x + candidates[0].x, base.y, base.z + candidates[0].z);
  }

  function deleteSelectedGroup(list) {
    const targets = list || selectedRecords();
    if (!targets.length) {
      status("Сначала выберите мебель");
      return;
    }
    const removedItems = targets.map((r) => cloneFurnData(r.data));
    const uids = new Set(targets.map((r) => r.data.uid));
    let removed = 0;
    for (let i = records.length - 1; i >= 0; i--) {
      if (!uids.has(records[i].data.uid)) continue;
      placed.remove(records[i].holder);
      records.splice(i, 1);
      removed += 1;
    }
    clearSelectHighlight();
    if (removedItems.length) pushUndo({ type: "remove", items: removedItems });
    saveAll();
    status(`Удалено: ${removed}`);
    publishHint();
  }

  function groupPivotOf(list) {
    const pivot = new THREE.Vector3();
    for (const rec of list) pivot.add(rec.holder.position);
    if (list.length) pivot.multiplyScalar(1 / list.length);
    return pivot;
  }

  function beginGroupEdit(list) {
    if (!list?.length) {
      status("Сначала выберите мебель");
      return;
    }
    clearSelectHighlight();
    const pivot = groupPivotOf(list);
    const members = [];
    for (const rec of list) {
      const holder = rec.holder;
      const wrap = holder.children[0];
      const model = wrap?.children?.[0];
      if (!wrap || !model) continue;
      const item = catalogById.get(rec.data.id) || {
        id: rec.data.id,
        file: rec.data.file,
        cm: [(rec.data.cmW || 0.8) * 100, (rec.data.cmD || 0.8) * 100, (rec.data.cmH || 0.8) * 100],
      };
      const uid = rec.data.uid;
      for (let i = records.length - 1; i >= 0; i--) {
        if (records[i].data.uid === uid) {
          const h = records[i].holder;
          if (h && h !== holder) placed.remove(h);
          records.splice(i, 1);
        }
      }
      placed.remove(holder);
      rec._savedPos = holder.position.clone();
      rec._savedYaw = holder.rotation.y;
      holder.remove(wrap);
      ghostify(model);
      wrap.position.set(
        holder.position.x - pivot.x,
        holder.position.y - pivot.y,
        holder.position.z - pivot.z,
      );
      wrap.rotation.set(0, holder.rotation.y, 0);
      {
        const sc = scaleFromData(rec.data);
        wrap.scale.set(sc.x, sc.y, sc.z);
      }
      ghostRoot.add(wrap);
      members.push({
        rec,
        wrap,
        model,
        item,
        data0: { ...rec.data },
        isCopy: false,
      });
    }
    if (!members.length) {
      status("Некорректные объекты мебели");
      return;
    }
    editingRec = null;
    groupMembers = members;
    placeIntent = "edit";
    ghostItem = members[0].item;
    ghost = members[0].wrap;
    ghostModel = members[0].model;
    baseSize = {
      w: members[0].data0.cmW || footprintFromCm(members[0].item.cm).w,
      d: members[0].data0.cmD || footprintFromCm(members[0].item.cm).d,
      h: members[0].data0.cmH || footprintFromCm(members[0].item.cm).h,
    };
    sx = sy = sz = 1;
    mirror = false;
    mirrorZ = false;
    yaw = 0;
    mount = "floor";
    ghostRoot.position.copy(pivot);
    ghostRoot.rotation.set(0, 0, 0);
    ghostRoot.scale.set(1, 1, 1);
    ghostRoot.visible = true;
    wallAnchor.copy(ghostRoot.position);
    invalidateLocalFurnBox();
    resetWallPassState();
    alignGroupYawToRoot();
    for (const m of members) paintTone(m.model, m.data0.toneB || 0, m.data0.toneC || 0);
    takeTone(members[0].data0);
    setMode("place");
    updateProjections();
    status(`Правка группы (${members.length}): ←↑↓→ — двигать · H — высота · J — ширина · Enter · Esc`);
    publishHint();
  }

  async function beginGroupCopy(list) {
    if (!list?.length) {
      status("Сначала выберите мебель");
      return;
    }
    clearSelectHighlight();
    editingRec = null;
    placeIntent = "copy";
    clearGhost();
    const pivot = groupPivotOf(list);
    const members = [];
    try {
      for (const rec of list) {
        const item = catalogById.get(rec.data.id) || {
          id: rec.data.id,
          file: rec.data.file,
          cm: [(rec.data.cmW || 0.8) * 100, (rec.data.cmD || 0.8) * 100, (rec.data.cmH || 0.8) * 100],
        };
        if (!item.file) continue;
        const model = await loadModel(item.file, item.id);
        ghostify(model);
        model.position.set(0, 0, 0);
        model.scale.set(1, 1, 1);
        model.updateMatrixWorld(true);
        const cmW = rec.data.cmW || footprintFromCm(item.cm).w;
        const cmD = rec.data.cmD || footprintFromCm(item.cm).d;
        const cmH = rec.data.cmH || footprintFromCm(item.cm).h;
        fitAndSeatModel(model, item.id, { w: cmW, d: cmD, h: cmH });
        const wrap = new THREE.Group();
        wrap.add(model);
        wrap.position.set(
          rec.holder.position.x - pivot.x,
          rec.holder.position.y - pivot.y,
          rec.holder.position.z - pivot.z,
        );
        wrap.rotation.set(0, rec.holder.rotation.y, 0);
        {
          const sc = scaleFromData(rec.data);
          wrap.scale.set(sc.x, sc.y, sc.z);
        }
        ghostRoot.add(wrap);
        members.push({
          rec,
          wrap,
          model,
          item,
          data0: { ...rec.data, cmW, cmD, cmH },
          isCopy: true,
        });
      }
      if (!members.length) {
        status("Не удалось копировать");
        return;
      }
      groupMembers = members;
      ghostItem = members[0].item;
      ghost = members[0].wrap;
      ghostModel = members[0].model;
      baseSize = {
        w: members[0].data0.cmW,
        d: members[0].data0.cmD,
        h: members[0].data0.cmH,
      };
      sx = sy = sz = 1;
      mirror = false;
      mirrorZ = false;
      yaw = 0;
      mount = "floor";
      // та же поза, что у исходников (не под мышь)
      ghostRoot.position.copy(pivot);
      ghostRoot.rotation.set(0, 0, 0);
      ghostRoot.scale.set(1, 1, 1);
      ghostRoot.visible = true;
      wallAnchor.copy(ghostRoot.position);
      invalidateLocalFurnBox();
      resetWallPassState();
      alignGroupYawToRoot();
      for (const m of members) paintTone(m.model, m.data0.toneB || 0, m.data0.toneC || 0);
      takeTone(members[0].data0);
      setMode("place");
      updateProjections();
      status(`Копия группы (${members.length}): ←↑↓→ — двигать · H — равная высота · - = — высота · Enter · Esc`);
      publishHint();
    } catch (err) {
      console.warn(err);
      status("Не удалось копировать группу");
      clearGhost();
      setMode("none");
      for (const rec of list) if (rec.data?.uid) selectedUids.add(rec.data.uid);
      refreshSelectHighlight();
      publishHint();
    }
  }

  function meshTargets() {
    return hitTargets().filter((m) => m && m.visible && m.isMesh);
  }

  /**
   * Горизонтальные оси от наблюдателя (камера), не от yaw мебели.
   * I — вглубь взгляда, K — к себе, J — влево экрана, L — вправо экрана.
   */
  function cameraFlatAxes() {
    // Столбцы matrixWorld: X = вправо камеры, Z = назад камеры (смотрит −Z).
    const e = camera.matrixWorld.elements;
    _right.set(e[0], 0, e[2]);
    _fwd.set(-e[8], 0, -e[10]);
    if (_fwd.lengthSq() < 1e-8 && _right.lengthSq() < 1e-8) {
      // совсем вырожденно
      _fwd.set(0, 0, -1);
      _right.set(1, 0, 0);
      return;
    }
    if (_fwd.lengthSq() < 1e-8) {
      // взгляд почти вертикально вниз/вверх — вперёд из «вправо»
      _right.normalize();
      _fwd.set(-_right.z, 0, _right.x);
    } else if (_right.lengthSq() < 1e-8) {
      _fwd.normalize();
      _right.set(-_fwd.z, 0, _fwd.x);
    } else {
      _fwd.normalize();
      // ортогонализуем right к forward в XZ: right = forward × worldUp
      _right.set(-_fwd.z, 0, _fwd.x).normalize();
    }
  }

  function wrapScaleX() {
    return (mirror ? -1 : 1) * sx;
  }
  function wrapScaleZ() {
    return (mirrorZ ? -1 : 1) * sz;
  }

  function scaleFromData(d) {
    return {
      x: (d.mirror ? -1 : 1) * (d.sx || 1),
      y: d.sy || 1,
      z: (d.mirrorZ ? -1 : 1) * (d.sz || 1),
    };
  }

  function poseSnapshot() {
    return {
      sx: Math.max(0.05, Math.abs(sx || 1)),
      sy: Math.max(0.05, Math.abs(sy || 1)),
      sz: Math.max(0.05, Math.abs(sz || 1)),
      mirror: !!mirror,
      mirrorZ: !!mirrorZ,
    };
  }

  function metaEntry(id) {
    return id ? modelMeta.models?.[id] || null : null;
  }

  /** Нативный AABB из model-meta (метры), без runtime-перемера. */
  function nativeSizeOf(id, item = null) {
    const m = metaEntry(id)?.nativeM;
    if (m && m.w > 0 && m.d > 0 && m.h > 0) return m;
    if (item?.cm) return footprintFromCm(item.cm);
    return null;
  }

  /** Целевой габарит из catalogCm в meta (не из битого cmW инстанса). */
  function catalogTargetOf(id, item = null) {
    const cm = metaEntry(id)?.catalogCm;
    if (Array.isArray(cm) && cm.length >= 3) {
      return { w: cm[0] / 100, d: cm[1] / 100, h: cm[2] / 100 };
    }
    if (item?.cm) return footprintFromCm(item.cm);
    return null;
  }

  function fitScaleForTarget(target, native) {
    if (!target || !native) return 1;
    return Math.min(
      target.w / Math.max(native.w, 1e-3),
      target.d / Math.max(native.d, 1e-3),
      target.h / Math.max(native.h, 1e-3),
    );
  }

  /**
   * Быстрая посадка по AABB (не по вершинам) — для массовой загрузки варианта.
   * Точный seatModelFeet оставляем правке/одиночной вставке.
   */
  function seatModelFeetFast(model, scaleX, scaleY, scaleZ) {
    model.position.set(0, 0, 0);
    model.rotation.set(0, 0, 0);
    model.scale.set(scaleX, scaleY, scaleZ);
    model.updateMatrixWorld(true);
    measureMeshBox(model, _tmpBox);
    if (_tmpBox.isEmpty()) return;
    _tmpBox.getCenter(_center);
    model.position.x -= _center.x;
    model.position.z -= _center.z;
    model.position.y -= _tmpBox.min.y;
    model.updateMatrixWorld(true);
  }

  /**
   * Fit из model-meta; посадка ног по вершинам (`seatModelFeet`),
   * не по seatOffset из bake — иначе quantized GLB / вешалка уводят шкаф в пол.
   * opts.fast — AABB без обхода вершин (bulk loadVariant).
   */
  function fitAndSeatModel(model, id, target = null, seatOpts = {}) {
    const meta = metaEntry(id);
    const native = nativeSizeOf(id);
    const tgt = target || catalogTargetOf(id);
    let fit = 1;
    if (meta?.fit > 0 && tgt && native) {
      fit = meta.fit;
    } else if (native && tgt) {
      fit = fitScaleForTarget(tgt, native);
    } else {
      measureMeshBox(model, _box);
      _box.getSize(_size);
      if (tgt) {
        fit = Math.min(
          tgt.w / Math.max(_size.x, 1e-3),
          tgt.d / Math.max(_size.z, 1e-3),
          tgt.h / Math.max(_size.y, 1e-3),
        );
      }
    }
    if (seatOpts.fast) seatModelFeetFast(model, fit, fit, fit);
    else seatModelFeet(model, fit, fit, fit);
    return fit;
  }

  function seedLastPoseFromMeta() {
    const models = modelMeta.models || {};
    for (const [id, entry] of Object.entries(models)) {
      const p = entry?.lastPose;
      if (!p) continue;
      lastPoseById.set(id, {
        sx: Math.max(0.05, Math.abs(p.sx || 1)),
        sy: Math.max(0.05, Math.abs(p.sy || 1)),
        sz: Math.max(0.05, Math.abs(p.sz || 1)),
        mirror: !!p.mirror,
        mirrorZ: !!p.mirrorZ,
      });
    }
  }

  async function ensureModelMeta() {
    if (modelMetaReady) return modelMetaReady;
    modelMetaReady = (async () => {
      let data = null;
      try {
        const res = await fetch(META_URL, { credentials: "same-origin", cache: "no-store" });
        if (res.ok) data = await res.json();
      } catch {
        /* fallback static */
      }
      if (!data?.models) {
        try {
          const res = await fetch(META_STATIC, { cache: "no-store" });
          if (res.ok) data = await res.json();
        } catch {
          /* ignore */
        }
      }
      if (data?.models && typeof data.models === "object") {
        modelMeta = { v: data.v || 1, updated: data.updated, models: data.models };
        seedLastPoseFromMeta();
      }
      return modelMeta;
    })();
    return modelMetaReady;
  }

  function scheduleSaveModelMeta() {
    if (metaSaveTimer) clearTimeout(metaSaveTimer);
    metaSaveTimer = setTimeout(() => {
      metaSaveTimer = null;
      saveModelMeta().catch((err) => console.warn("model-meta save", err));
    }, 400);
  }

  async function saveModelMeta() {
    const models = { ...(modelMeta.models || {}) };
    for (const [id, pose] of lastPoseById.entries()) {
      const prev = models[id] && typeof models[id] === "object" ? models[id] : {};
      models[id] = {
        ...prev,
        lastPose: {
          sx: Math.max(0.05, Math.abs(pose.sx || 1)),
          sy: Math.max(0.05, Math.abs(pose.sy || 1)),
          sz: Math.max(0.05, Math.abs(pose.sz || 1)),
          mirror: !!pose.mirror,
          mirrorZ: !!pose.mirrorZ,
        },
      };
    }
    modelMeta = {
      v: 1,
      updated: new Date().toISOString(),
      models,
    };
    try {
      const res = await fetch(META_URL, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(modelMeta),
      });
      if (!res.ok) console.warn("model-meta PUT", res.status);
    } catch (err) {
      console.warn("model-meta PUT", err);
    }
  }

  function rememberPoseForId(id, data = null) {
    if (!id) return;
    const pose = data
      ? {
          sx: Math.max(0.05, Math.abs(data.sx || 1)),
          sy: Math.max(0.05, Math.abs(data.sy || 1)),
          sz: Math.max(0.05, Math.abs(data.sz || 1)),
          mirror: !!data.mirror,
          mirrorZ: !!data.mirrorZ,
        }
      : poseSnapshot();
    lastPoseById.set(id, pose);
    const prev = modelMeta.models?.[id] && typeof modelMeta.models[id] === "object"
      ? modelMeta.models[id]
      : {};
    if (!modelMeta.models) modelMeta.models = {};
    modelMeta.models[id] = { ...prev, lastPose: pose };
    scheduleSaveModelMeta();
  }

  /** Взять позы из lastPoseById / model-meta / последней такой же модели в сцене. */
  function recallPoseForId(id) {
    if (!id) return null;
    const hit = lastPoseById.get(id);
    if (hit) return hit;
    const fromMeta = metaEntry(id)?.lastPose;
    if (fromMeta) {
      const pose = {
        sx: Math.max(0.05, Math.abs(fromMeta.sx || 1)),
        sy: Math.max(0.05, Math.abs(fromMeta.sy || 1)),
        sz: Math.max(0.05, Math.abs(fromMeta.sz || 1)),
        mirror: !!fromMeta.mirror,
        mirrorZ: !!fromMeta.mirrorZ,
      };
      lastPoseById.set(id, pose);
      return pose;
    }
    for (let i = records.length - 1; i >= 0; i--) {
      const d = records[i]?.data;
      if (d?.id === id) {
        const pose = {
          sx: Math.max(0.05, Math.abs(d.sx || 1)),
          sy: Math.max(0.05, Math.abs(d.sy || 1)),
          sz: Math.max(0.05, Math.abs(d.sz || 1)),
          mirror: !!d.mirror,
          mirrorZ: !!d.mirrorZ,
        };
        lastPoseById.set(id, pose);
        return pose;
      }
    }
    return null;
  }

  function applyRecalledPose(pose) {
    if (!pose) {
      sx = sy = sz = 1;
      mirror = false;
      mirrorZ = false;
      return;
    }
    sx = pose.sx;
    sy = pose.sy;
    sz = pose.sz;
    mirror = !!pose.mirror;
    mirrorZ = !!pose.mirrorZ;
  }

  /** Равномерный масштаб </> : было 0.4…2.5 — мало для проёма; теперь 0.15…8. */
  const SCALE_MIN = 0.15;
  const SCALE_MAX = 8;

  function clampScale(v) {
    return Math.min(SCALE_MAX, Math.max(SCALE_MIN, v));
  }

  /** Локальная +X/+Z → мир (yaw предмета или группы). */
  function localAxisWorld(axis, out = _scaleDir) {
    const gy = groupMembers?.length ? ghostRoot.rotation.y : yaw;
    const c = Math.cos(gy);
    const s = Math.sin(gy);
    if (axis === "x") out.set(c, 0, -s);
    else out.set(s, 0, c);
    return out;
  }

  /** Свободный зазор от ведущей грани OBB до стены вдоль dir (mesh-луч). */
  function freeGapAlongRay(dir, maxDist = 8) {
    ghostRoot.updateMatrixWorld(true);
    const found = findWallHitFromCorners(dir, maxDist);
    if (!found || !Number.isFinite(found.along)) return Infinity;
    // вплотную (along≈0) — зазор 0; не вычитать WALL_EPS заранее (иначе ниша не заполняется)
    return Math.max(0, found.along);
  }

  /**
   * Упор / проникновение вдоль dir (нормаль стены против dir).
   * Близость к перпендикулярной стене (спинка) не считается.
   * @param {"touch"|"penetrate"} mode touch — зазор < WALL_EPS; penetrate — внутри / gap < 0
   */
  function contactAlongDirAt(px, pz, dir, mode = "touch") {
    if (furnitureInsideAnyWall(px, pz)) {
      const near = nearestBlockingFoot(px, pz);
      if (!near?.hit) return true;
      if (near.hit.normal.dot(dir) >= -0.2) return false;
      return mode === "penetrate" ? near.gap < -0.002 : true;
    }
    const near = nearestBlockingFoot(px, pz);
    if (!near?.hit) return false;
    if (near.hit.normal.dot(dir) >= -0.35) return false;
    if (mode === "penetrate") return near.gap < -0.002;
    return near.gap < WALL_EPS;
  }

  /**
   * Зазор по контурам: сколько можно сдвинуть центр вдоль dir, пока пятно
   * не упрётся в стену *в этом направлении* (≈ прирост грани).
   */
  function freeGapAlongFoot(dir, maxDist = 6) {
    _scaleDir.copy(dir).setY(0);
    if (_scaleDir.lengthSq() < 1e-12) return Infinity;
    _scaleDir.normalize();
    const ox = ghostRoot.position.x;
    const oz = ghostRoot.position.z;
    // уже внутри — расти нельзя; вплотную (gap≈0) — тоже 0
    if (contactAlongDirAt(ox, oz, _scaleDir, "penetrate")) return 0;
    if (contactAlongDirAt(ox, oz, _scaleDir, "touch")) return 0;
    let lo = 0;
    let hi = maxDist;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) * 0.5;
      const px = ox + _scaleDir.x * mid;
      const pz = oz + _scaleDir.z * mid;
      if (contactAlongDirAt(px, pz, _scaleDir, "touch")) hi = mid;
      else lo = mid;
    }
    return Math.max(0, lo);
  }

  /**
   * Зазор для роста: предпочитаем mesh-луч (точный до плоскости стены).
   * Foot — только если луча нет (иначе ложный 0 оставляет щель в нише).
   */
  function freeGapAlong(dir, maxDist = 8) {
    const ray = freeGapAlongRay(dir, maxDist);
    if (Number.isFinite(ray) && ray < 1e5) return ray;
    return freeGapAlongFoot(dir, maxDist);
  }

  /** После роста — только реальное проникновение в стену (не касание вровень). */
  function growthStillBlocked(rooms) {
    const px = ghostRoot.position.x;
    const pz = ghostRoot.position.z;
    if (furnitureInsideAnyWall(px, pz)) return true;
    for (const room of rooms) {
      _scaleDir.set(room.ux, 0, room.uz);
      _scaleDirN.copy(_scaleDir).negate();
      if (
        contactAlongDirAt(px, pz, _scaleDir, "penetrate")
        || contactAlongDirAt(px, pz, _scaleDirN, "penetrate")
      ) {
        return true;
      }
    }
    return false;
  }

  /** Зазор, доступный для роста: сырой минус NICHE_CLEAR (1 см до стены). */
  function usableNicheGap(rawGap) {
    if (!Number.isFinite(rawGap)) return 1e6;
    return Math.max(0, rawGap - NICHE_CLEAR);
  }

  /**
   * Снимок зазоров/полуразмеров до увеличения масштаба вдоль оси u (XZ).
   * gap* уже с вычетом NICHE_CLEAR — рост не доводит до упора вплотную.
   * @returns {{ ePos: number, eNeg: number, gapPos: number, gapNeg: number, ux: number, uz: number }}
   */
  function captureAxisRoom(u) {
    _scaleDir.copy(u).setY(0);
    if (_scaleDir.lengthSq() < 1e-12) _scaleDir.set(1, 0, 0);
    else _scaleDir.normalize();
    _scaleDirN.copy(_scaleDir).negate();
    ghostRoot.updateMatrixWorld(true);
    return {
      ePos: extentAlongDir(_scaleDir),
      eNeg: extentAlongDir(_scaleDirN),
      gapPos: usableNicheGap(freeGapAlong(_scaleDir)),
      gapNeg: usableNicheGap(freeGapAlong(_scaleDirN)),
      ux: _scaleDir.x,
      uz: _scaleDir.z,
    };
  }

  /**
   * Насколько нужно ужать текущий габарит, чтобы прирост влез в sum(gap).
   * 1 = места хватает; <1 — умножить линейный масштаб на это.
   */
  function growthFitRatio(room) {
    _scaleDir.set(room.ux, 0, room.uz);
    _scaleDirN.copy(_scaleDir).negate();
    ghostRoot.updateMatrixWorld(true);
    const ePos2 = extentAlongDir(_scaleDir);
    const eNeg2 = extentAlongDir(_scaleDirN);
    const oldW = room.ePos + room.eNeg;
    const newW = ePos2 + eNeg2;
    const grow = newW - oldW;
    if (!(grow > 1e-8) || !(oldW > 1e-8)) return 1;
    const gapPos = Number.isFinite(room.gapPos) ? room.gapPos : 1e6;
    const gapNeg = Number.isFinite(room.gapNeg) ? room.gapNeg : 1e6;
    const maxGrow = Math.max(0, gapPos) + Math.max(0, gapNeg);
    if (grow <= maxGrow + 1e-7) return 1;
    return Math.max(1e-4, (oldW + maxGrow) / newW);
  }

  /**
   * Сдвиг центра: рост уходит в свободную сторону; у стены грань остаётся.
   * Вызывать после финального масштаба (уже ужатого под проём).
   */
  function shiftScaleGrowthToFreeSide(room) {
    _scaleDir.set(room.ux, 0, room.uz);
    _scaleDirN.copy(_scaleDir).negate();
    ghostRoot.updateMatrixWorld(true);
    const ePos2 = extentAlongDir(_scaleDir);
    const eNeg2 = extentAlongDir(_scaleDirN);
    const growPos = Math.max(0, ePos2 - room.ePos);
    const growNeg = Math.max(0, eNeg2 - room.eNeg);
    const gapPos = Number.isFinite(room.gapPos) ? room.gapPos : 1e6;
    const gapNeg = Number.isFinite(room.gapNeg) ? room.gapNeg : 1e6;
    const overflowNeg = Math.max(0, growNeg - gapNeg);
    const overflowPos = Math.max(0, growPos - gapPos);
    const shift = overflowNeg - overflowPos;
    if (Math.abs(shift) < 1e-7) return;
    ghostRoot.position.x += room.ux * shift;
    ghostRoot.position.z += room.uz * shift;
  }

  /**
   * После увеличения: вписать в проём и сдвинуть в свободную сторону.
   * Ужимает только оси, которые реально выросли на этом шаге
   * (ширина [ ] не должна трогать высоту/глубину и наоборот).
   * @param {ReturnType<typeof captureAxisRoom>[]} rooms
   * @param {{ sx: number, sy: number, sz: number }} prev — scale до шага
   * @param {(pose: { sx: number, sy: number, sz: number }) => void} applyPose
   */
  function settleGrowthAgainstWalls(rooms, prev, applyPose) {
    if (wallPassActive || mount === "wall" || !rooms?.length) return;

    const readPose = () => ({
      sx: groupMembers?.length ? ghostRoot.scale.x : sx,
      sy: groupMembers?.length ? ghostRoot.scale.y : sy,
      sz: groupMembers?.length ? ghostRoot.scale.z : sz,
    });

    let ratio = 1;
    for (const room of rooms) {
      ratio = Math.min(ratio, growthFitRatio(room));
    }
    let cur = readPose();
    // какие оси менял этот шаг (ширина / высота / равномерный </> )
    const grew = {
      x: Math.abs(Math.abs(cur.sx) - Math.abs(prev.sx)) > 1e-9,
      y: Math.abs(Math.abs(cur.sy) - Math.abs(prev.sy)) > 1e-9,
      z: Math.abs(Math.abs(cur.sz) - Math.abs(prev.sz)) > 1e-9,
    };
    if (!grew.x && !grew.y && !grew.z) {
      grew.x = grew.y = grew.z = true;
    }

    const clampAxis = (v) => clampScale(Math.abs(v)) * (Math.sign(v) || 1);

    if (ratio < 1 - 1e-9) {
      cur = {
        sx: grew.x ? cur.sx * ratio : prev.sx,
        sy: grew.y ? cur.sy * ratio : prev.sy,
        sz: grew.z ? cur.sz * ratio : prev.sz,
      };
      if (grew.x) cur.sx = clampAxis(cur.sx);
      if (grew.y) cur.sy = clampAxis(cur.sy);
      if (grew.z) cur.sz = clampAxis(cur.sz);
      applyPose(cur);
      ghostRoot.updateMatrixWorld(true);
      invalidateLocalFurnBox();
    }

    const lerpPose = (t) => ({
      sx: grew.x ? prev.sx + (cur.sx - prev.sx) * t : prev.sx,
      sy: grew.y ? prev.sy + (cur.sy - prev.sy) * t : prev.sy,
      sz: grew.z ? prev.sz + (cur.sz - prev.sz) * t : prev.sz,
    });

    const applyShifted = (pose) => {
      applyPose(pose);
      ghostRoot.updateMatrixWorld(true);
      invalidateLocalFurnBox();
      for (const room of rooms) shiftScaleGrowthToFreeSide(room);
      ghostRoot.updateMatrixWorld(true);
      invalidateLocalFurnBox();
    };

    applyShifted(cur);

    // только если реально вошли в стену — откат; касание вровень (ниша заполнена) — ок
    if (growthStillBlocked(rooms)) {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) * 0.5;
        applyShifted(lerpPose(mid));
        if (growthStillBlocked(rooms)) hi = mid;
        else lo = mid;
      }
      applyShifted(lerpPose(lo));
    }
    // дожать зазор ровно ~NICHE_CLEAR, если случайно ближе (без выталкивания «в комнату»)
    for (const room of rooms) ensureNicheClearAlong(room);
  }

  /** Если грань ближе NICHE_CLEAR к стене вдоль оси — чуть ужать не нужно, сдвинуть центр. */
  function ensureNicheClearAlong(room) {
    _scaleDir.set(room.ux, 0, room.uz);
    _scaleDirN.copy(_scaleDir).negate();
    ghostRoot.updateMatrixWorld(true);
    const gPos = freeGapAlongRay(_scaleDir, 4);
    const gNeg = freeGapAlongRay(_scaleDirN, 4);
    let shift = 0;
    if (Number.isFinite(gPos) && gPos < NICHE_CLEAR) shift -= (NICHE_CLEAR - gPos);
    if (Number.isFinite(gNeg) && gNeg < NICHE_CLEAR) shift += (NICHE_CLEAR - gNeg);
    if (Math.abs(shift) < 1e-7) return;
    ghostRoot.position.x += room.ux * shift;
    ghostRoot.position.z += room.uz * shift;
  }

  function liftGhostOutOfFloor() {
    const minY = measureLowestMeshY(ghostRoot);
    measureMeshBoxPrecise(ghostRoot, _box);
    if (!_box.isEmpty()) _box.getCenter(_center);
    else _center.set(ghostRoot.position.x, 0, ghostRoot.position.z);
    const floorY = sampleFloorY(_center.x, _center.z);
    const footY = Number.isFinite(minY) ? minY : (_box.isEmpty() ? NaN : _box.min.y);
    if (!Number.isFinite(footY)) return;
    const dy = floorY + FOOT_CLEAR - footY;
    if (dy > 0) ghostRoot.position.y += dy;
  }

  function applySinglePose(pose) {
    sx = clampScale(Math.abs(pose.sx)) * (Math.sign(pose.sx) || 1);
    sy = clampScale(Math.abs(pose.sy)) * (Math.sign(pose.sy) || 1);
    sz = clampScale(Math.abs(pose.sz)) * (Math.sign(pose.sz) || 1);
    applyGhostScale();
  }

  function applyGroupPose(pose) {
    ghostRoot.scale.set(pose.sx, pose.sy, pose.sz);
    invalidateLocalFurnBox();
  }

  /** </> : равномерный масштаб ±5%, низ не уходит в пол. Рост — в свободную сторону / стоп по проёму. */
  function scaleUniformPercent(sign) {
    const factor = sign < 0 ? 0.95 : 1.05;
    const growing = sign > 0;
    if (groupMembers?.length) {
      if (!wallPassActive && growing) pushOutOfNearbyWalls();
      const rooms = growing
        ? [captureAxisRoom(localAxisWorld("x")), captureAxisRoom(localAxisWorld("z"))]
        : [];
      const prev = {
        sx: ghostRoot.scale.x,
        sy: ghostRoot.scale.y,
        sz: ghostRoot.scale.z,
      };
      const ax = Math.abs(ghostRoot.scale.x) || 1;
      const s = clampScale(ax * factor);
      const sxSign = Math.sign(ghostRoot.scale.x) || 1;
      const szSign = Math.sign(ghostRoot.scale.z) || 1;
      ghostRoot.scale.set(s * sxSign, s, s * szSign);
      invalidateLocalFurnBox();
      if (growing) settleGrowthAgainstWalls(rooms, prev, applyGroupPose);
      liftGhostOutOfFloor();
      invalidateLocalFurnBox();
      updateProjections();
      status(`Масштаб группы ×${Math.abs(ghostRoot.scale.x).toFixed(2)} (лимит ${SCALE_MIN}…${SCALE_MAX})`);
      return;
    }
    if (!wallPassActive && growing) pushOutOfNearbyWalls();
    const rooms = growing
      ? [captureAxisRoom(localAxisWorld("x")), captureAxisRoom(localAxisWorld("z"))]
      : [];
    const prev = { sx, sy, sz };
    sx = clampScale(sx * factor);
    sy = clampScale(sy * factor);
    sz = clampScale(sz * factor);
    applyGhostScale();
    ghostRoot.rotation.set(0, yaw, 0);
    if (growing) settleGrowthAgainstWalls(rooms, prev, applySinglePose);
    // throughWalls: не выталкивать из ниши после заполнения
    applySurface({ throughWalls: true });
    status(`Масштаб ×${sx.toFixed(2)} (лимит ${SCALE_MIN}…${SCALE_MAX})`);
  }

  /**
   * Масштаб — только event.code (физические клавиши), не event.key/символ/раскладка.
   * Comma / Period = клавиши </> на US; IntlBackslash = <>| у левого Shift (ISO).
   */
  function isScaleUniformKey(code, _event) {
    return (
      code === "Comma"
      || code === "Period"
      || code === "IntlBackslash"
      || code === "Backslash"
    );
  }

  function scaleUniformKeySign(code, event) {
    if (code === "Comma") return -1;
    if (code === "Period") return 1;
    // ISO <>|: без Shift — уменьшить, с Shift — увеличить
    if (code === "IntlBackslash" || code === "Backslash") {
      return event?.shiftKey ? 1 : -1;
    }
    return 0;
  }

  function applyGhostScale() {
    // Группа: у каждого wrap свой scale (H/J). Не затирать ghost (= members[0]) в sy=1.
    if (groupMembers?.length) {
      invalidateLocalFurnBox();
      return;
    }
    // fitScale в model; на wrap — масштаб + зеркало (ось лево/право от взгляда).
    if (ghost) {
      ghost.scale.set(wrapScaleX(), sy, wrapScaleZ());
      // negative scale: FrontSide + frustum culling часто «съедают» объект после 2–3 Insert
      ensureMirrorMaterials(ghost);
      const mirrored = wrapScaleX() < 0 || wrapScaleZ() < 0;
      ghost.traverse((obj) => {
        if (!obj.isMesh) return;
        obj.frustumCulled = !mirrored;
      });
    }
    invalidateLocalFurnBox();
  }

  /** Какая локальная ось мебели сейчас «влево-вправо» на экране. */
  function viewLeftRightAxis() {
    cameraFlatAxes();
    const lx = Math.cos(yaw);
    const lz = -Math.sin(yaw);
    const alignX = Math.abs(lx * _right.x + lz * _right.z);
    const zx = Math.sin(yaw);
    const zz = Math.cos(yaw);
    const alignZ = Math.abs(zx * _right.x + zz * _right.z);
    return alignX >= alignZ ? "x" : "z";
  }

  function applyGroupAxisMirror(axis) {
    if (axis === "x") ghostRoot.scale.x *= -1;
    else ghostRoot.scale.z *= -1;
    ensureMirrorMaterials(ghostRoot);
    ghostRoot.traverse((obj) => {
      if (obj.isMesh) {
        obj.frustumCulled = ghostRoot.scale.x < 0 || ghostRoot.scale.z < 0 ? false : obj.frustumCulled;
      }
    });
    updateProjections();
  }

  /** Insert: зеркало слева↔справа (локальная X). */
  function toggleMirrorLR() {
    yawFree = true;
    if (groupMembers) {
      applyGroupAxisMirror("x");
      status("Зеркало группы: право-лево");
      return;
    }
    mirror = !mirror;
    applyGhostScale();
    applySurface({ throughWalls: true });
    status(mirror ? "Зеркало: право-лево вкл" : "Зеркало: право-лево выкл");
  }

  /** Delete: зеркало спереди↔сзади (локальная Z). Не удаляет. */
  function toggleMirrorFB() {
    yawFree = true;
    if (groupMembers) {
      applyGroupAxisMirror("z");
      status("Зеркало группы: перед-зад");
      return;
    }
    mirrorZ = !mirrorZ;
    applyGhostScale();
    applySurface({ throughWalls: true });
    status(mirrorZ ? "Зеркало: перед-зад вкл" : "Зеркало: перед-зад выкл");
  }

  /** Мир: низ / верх / высота корпуса wrap. */
  function wrapWorldYExtent(wrap) {
    measureMeshBoxPrecise(wrap, _tmpBox);
    if (_tmpBox.isEmpty()) _tmpBox.setFromObject(wrap, true);
    if (_tmpBox.isEmpty()) return null;
    const bottom = _tmpBox.min.y;
    const top = _tmpBox.max.y;
    return { bottom, top, mid: (bottom + top) * 0.5, h: top - bottom };
  }

  /** Сдвиг wrap по миру Y (низ/верх как плоскости эталона). */
  function shiftWrapAlongY(wrap, deltaY) {
    if (!wrap?.parent || Math.abs(deltaY) < 1e-5) return false;
    wrap.parent.updateMatrixWorld(true);
    wrap.updateMatrixWorld(true);
    wrap.getWorldPosition(_center);
    _center.y += deltaY;
    wrap.parent.worldToLocal(_center);
    wrap.position.copy(_center);
    wrap.updateMatrixWorld(true);
    return true;
  }

  /**
   * H — эталон = max mesh world-Y (что видно). Остальным scale.y *= etalonH/h;
   * низ к эталону. sy пишется с wrap при Enter (локальный bake) — тот же вид после reload.
   */
  function equalizeGroupHeight() {
    if (!groupMembers?.length) {
      status("H — равная высота: нужна группа (Shift/Ctrl+клик · E)");
      return false;
    }
    ghostRoot.updateMatrixWorld(true);

    let etalonIdx = 0;
    let etalonH = 0;
    const heights = [];
    for (let i = 0; i < groupMembers.length; i++) {
      const m = groupMembers[i];
      m.wrap.updateMatrixWorld(true);
      const ext = wrapWorldYExtent(m.wrap);
      const h = ext && ext.h > 1e-6 ? ext.h : 0;
      heights.push(h);
      if (h > etalonH) {
        etalonH = h;
        etalonIdx = i;
      }
    }
    if (etalonH < 1e-4) {
      status("H: не удалось измерить высоту");
      return false;
    }

    const etalon = groupMembers[etalonIdx];
    const etalonPos = etalon.wrap.position.clone();
    const etalonScale = etalon.wrap.scale.clone();
    const etalonExt = wrapWorldYExtent(etalon.wrap);
    const etalonBottom = etalonExt ? etalonExt.bottom : null;

    let scaled = 0;
    let filled = 0;
    for (let i = 0; i < groupMembers.length; i++) {
      if (i === etalonIdx) continue;
      const m = groupMembers[i];
      const h0 = heights[i];
      if (!(h0 > 1e-6)) continue;

      const sy0 = m.wrap.scale.y;
      const sign = Math.sign(sy0) || 1;
      const next = clampScale(Math.abs(sy0) * (etalonH / h0)) * sign;
      if (Math.abs(next - sy0) > 1e-6) {
        m.wrap.scale.y = next;
        scaled += 1;
      }
      m.wrap.updateMatrixWorld(true);

      if (etalonBottom == null) continue;
      const ext1 = wrapWorldYExtent(m.wrap);
      if (!ext1) continue;
      if (shiftWrapAlongY(m.wrap, etalonBottom - ext1.bottom)) filled += 1;
    }

    etalon.wrap.position.copy(etalonPos);
    etalon.wrap.scale.copy(etalonScale);
    etalon.wrap.updateMatrixWorld(true);
    ghostRoot.updateMatrixWorld(true);

    disposeGroupBoundsHelper();
    invalidateLocalFurnBox();
    updateProjections();
    status(scaled || filled
      ? `H: эталон стоит, высота → ${etalonH.toFixed(2)} м (${scaled}+${filled})`
      : `H: уже совпадает (${etalonH.toFixed(2)} м)`);
    return true;
  }

  /**
   * Ось [ ] : локальная X или Z ближе к вправо-экрана.
   * Для группы — yaw = ghostRoot.rotation.y (как scaleGroupViewWidth).
   */
  function bracketViewAxis(itemYaw) {
    cameraFlatAxes();
    const lx = Math.cos(itemYaw);
    const lz = -Math.sin(itemYaw);
    const alignX = Math.abs(lx * _right.x + lz * _right.z);
    const zx = Math.sin(itemYaw);
    const zz = Math.cos(itemYaw);
    const alignZ = Math.abs(zx * _right.x + zz * _right.z);
    return alignX >= alignZ ? "x" : "z";
  }

  /** Локальная ось wrap (x|z), ближе к worldAxisXZ. */
  function wrapAxisAlongWorld(wrap, worldAxisXZ) {
    wrap.updateMatrixWorld(true);
    _tmp.set(1, 0, 0).transformDirection(wrap.matrixWorld);
    _tmp.y = 0;
    const alignX = _tmp.lengthSq() > 1e-12 ? Math.abs(_tmp.normalize().dot(worldAxisXZ)) : 0;
    _n.set(0, 0, 1).transformDirection(wrap.matrixWorld);
    _n.y = 0;
    const alignZ = _n.lengthSq() > 1e-12 ? Math.abs(_n.normalize().dot(worldAxisXZ)) : 0;
    return alignX >= alignZ ? "x" : "z";
  }

  function memberCatalogContent(m, axis) {
    if (axis === "x") {
      return Math.max(
        1e-4,
        m.data0?.cmW || (m.item?.cm?.[0] > 0 ? m.item.cm[0] / 100 : 0) || 0.8,
      );
    }
    if (axis === "y") {
      return Math.max(
        1e-4,
        m.data0?.cmH || (m.item?.cm?.[2] > 0 ? m.item.cm[2] / 100 : 0) || 0.8,
      );
    }
    return Math.max(
      1e-4,
      m.data0?.cmD || (m.item?.cm?.[1] > 0 ? m.item.cm[1] / 100 : 0) || 0.8,
    );
  }

  /**
   * Ширина и L/R относительно оси: модель центрирована на wrap,
   * mid = проекция origin, half = content×|scale|/2.
   */
  function wrapExtentOnAxis(wrap, axisXZ, halfW) {
    wrap.updateMatrixWorld(true);
    wrap.getWorldPosition(_center);
    const mid = _center.x * axisXZ.x + _center.z * axisXZ.z;
    return {
      mid,
      left: mid - halfW,
      right: mid + halfW,
      w: halfW * 2,
    };
  }

  /** Сдвиг wrap в мире вдоль axisXZ на delta. */
  function shiftWrapAlongAxis(wrap, axisXZ, delta) {
    if (!wrap?.parent || Math.abs(delta) < 1e-5) return false;
    wrap.parent.updateMatrixWorld(true);
    wrap.updateMatrixWorld(true);
    wrap.getWorldPosition(_center);
    _center.x += axisXZ.x * delta;
    _center.z += axisXZ.z * delta;
    wrap.parent.worldToLocal(_center);
    wrap.position.copy(_center);
    wrap.updateMatrixWorld(true);
    return true;
  }

  /**
   * J — эталон (max cmW×|sx|) зафиксирован.
   * 1) всем scale.x → ширина эталона (центр на месте — ряд не слипать);
   * 2) L/R на плоскости эталона только если mid уже в его слое (верх/низ одного столбика).
   */
  function equalizeGroupWidth() {
    if (!groupMembers?.length) {
      status("J — равная ширина: нужна группа (Shift/Ctrl+клик · E)");
      return false;
    }
    ghostRoot.updateMatrixWorld(true);

    let etalonIdx = 0;
    let etalonW = 0;
    const contents = [];
    const widths = [];
    for (let i = 0; i < groupMembers.length; i++) {
      const m = groupMembers[i];
      m.wrap.updateMatrixWorld(true);
      const content = memberCatalogContent(m, "x");
      const w = content * Math.abs(m.wrap.scale.x || 1);
      contents.push(content);
      widths.push(w);
      if (w > etalonW) {
        etalonW = w;
        etalonIdx = i;
      }
    }
    if (etalonW < 1e-4) {
      status("J: не удалось измерить ширину");
      return false;
    }

    const etalon = groupMembers[etalonIdx];
    const etalonPos = etalon.wrap.position.clone();
    const etalonScale = etalon.wrap.scale.clone();
    etalon.wrap.updateMatrixWorld(true);

    _wallAxisA.set(1, 0, 0).transformDirection(etalon.wrap.matrixWorld);
    _wallAxisA.y = 0;
    if (_wallAxisA.lengthSq() < 1e-12) {
      status("J: нет нормали граней эталона");
      return false;
    }
    _wallAxisA.normalize();

    const etalonHalf = etalonW * 0.5;
    const niche = wrapExtentOnAxis(etalon.wrap, _wallAxisA, etalonHalf);
    const nicheLeft = niche.left;
    const nicheRight = niche.right;
    const nicheMid = niche.mid;

    let scaled = 0;
    let filled = 0;
    for (let i = 0; i < groupMembers.length; i++) {
      if (i === etalonIdx) continue;
      const m = groupMembers[i];
      const content = contents[i];
      // до scale: свой столбик? (mid внутри слоя эталона)
      const before = wrapExtentOnAxis(m.wrap, _wallAxisA, 0.5 * widths[i]);
      const inNiche = before.mid > nicheLeft && before.mid < nicheRight;

      const s0 = m.wrap.scale.x;
      const sign = Math.sign(s0) || 1;
      const next = clampScale(etalonW / content) * sign;
      if (Math.abs(next - s0) > 1e-6) {
        m.wrap.scale.x = next;
        scaled += 1;
      }
      m.wrap.updateMatrixWorld(true);

      if (!inNiche) continue;

      const after = wrapExtentOnAxis(m.wrap, _wallAxisA, etalonHalf);
      if (shiftWrapAlongAxis(m.wrap, _wallAxisA, nicheMid - after.mid)) filled += 1;
    }

    etalon.wrap.position.copy(etalonPos);
    etalon.wrap.scale.copy(etalonScale);
    etalon.wrap.updateMatrixWorld(true);
    ghostRoot.updateMatrixWorld(true);

    disposeGroupBoundsHelper();
    invalidateLocalFurnBox();
    liftGhostOutOfFloor();
    updateProjections();
    status(scaled || filled
      ? `J: ширина → ${etalonW.toFixed(2)} м (${scaled} шт.)${filled ? `, L/R столбика ${filled}` : ""}`
      : `J: уже совпадает (${etalonW.toFixed(2)} м)`);
    return true;
  }

  /** H из выделения или из правки группы. */
  function equalHeightSelection() {
    if (!canEditFurniture()) return;
    if (mode === "place") {
      if (groupMembers?.length) {
        equalizeGroupHeight();
        return;
      }
      status("H — равная высота: только для группы");
      return;
    }
    const list = selectedRecords();
    if (list.length < 2) {
      status("H — равная высота: выделите ≥2 объекта (Shift/Ctrl+клик)");
      return;
    }
    beginGroupEdit(list);
    equalizeGroupHeight();
  }

  /** J из выделения или из правки группы. */
  function equalWidthSelection() {
    if (!canEditFurniture()) return;
    if (mode === "place") {
      if (groupMembers?.length) {
        equalizeGroupWidth();
        return;
      }
      status("J — равная ширина: только для группы");
      return;
    }
    const list = selectedRecords();
    if (list.length < 2) {
      status("J — равная ширина: выделите ≥2 объекта (Shift/Ctrl+клик)");
      return;
    }
    beginGroupEdit(list);
    equalizeGroupWidth();
  }

  /**
   * @param {{ throughWalls?: boolean }} [opts]
   *   throughWalls — стены пропускают (поворот Home/End); при движении — выталкивание при пересечении
   */
  function applySurface(opts = {}) {
    const throughWalls = !!opts.throughWalls;
    if (groupMembers?.length) {
      // группа: жёсткий каркас ghostRoot (позиция / yaw / scale), без прилипания к стенам
      updateProjections();
      return;
    }
    if (!ghost || !ghostModel) return;
    applyGhostScale();

    if (mount === "wall") {
      // лицом в комнату только если курс не зафиксирован (Home/End / подъём / Insert)
      if (!yawFree) {
        const target = Math.atan2(wallNormal.x, wallNormal.z);
        const diff = Math.abs(Math.atan2(Math.sin(yaw - target), Math.cos(yaw - target)));
        // мелкое дрожание нормали не крутит объект
        if (diff > 0.2) yaw = target;
      }
      ghostRoot.rotation.set(0, yaw, 0);
      ghostRoot.position.set(wallAnchor.x, wallAnchor.y, wallAnchor.z);
      // касание стены по OBB (не проекция центра — иначе прыжок внутрь)
      keepFlushToWall();
      // пол / потолок по AABB — не проваливаться при PgDn
      clampGhostToFloorAndCeiling();
      keepFlushToWall();
      wallAnchor.copy(ghostRoot.position);
      updateProjections();
      return;
    }

    // пол: не проваливаться; высоту (PgUp / сохранённый z) не сбрасывать
    ghostRoot.rotation.set(0, yaw, 0);
    snapFeet();
    if (!throughWalls) alignFloorToNearbyWall();
    snapFeet();
    updateProjections();
  }

  function tryAttachWall() {
    cameraFlatAxes();
    measureGhostBox();
    const origin = _tmp.set(_center.x, Math.max(_center.y, _box.min.y + 0.25), _center.z);
    const dirs = [
      _fwd.clone(),
      _fwd.clone().negate(),
      _right.clone(),
      _right.clone().negate(),
    ];
    let best = null;
    let bestGap = Infinity;
    for (const dir of dirs) {
      const hit = findWallHit(origin, dir, 1.0);
      if (!hit) continue;
      const g = Math.abs(gapToWallPlane(hit.point, hit.normal));
      if (g < bestGap) {
        bestGap = g;
        best = hit;
      }
    }
    if (!best || bestGap > 0.5) {
      status("Рядом нет стены — остаёмся на полу");
      mount = "floor";
      applySurface();
      return false;
    }
    mount = "wall";
    wallNormal.copy(best.normal);
    wallPlanePoint.copy(best.point);
    wallAnchor.copy(ghostRoot.position);
    const dist = wallNormal.dot(wallAnchor) - wallNormal.dot(wallPlanePoint);
    wallAnchor.addScaledVector(wallNormal, -dist);
    const floorY = sampleFloorY(wallAnchor.x, wallAnchor.z);
    wallAnchor.y = THREE.MathUtils.clamp(
      ghostRoot.position.y,
      floorY + FOOT_EPS,
      floorY + WALL_MAX_H * 0.85,
    );
    applySurface();
    status("На стене: ←↑↓→ — двигать · PgUp/PgDown — поднимать/опускать · стрелка от стены — на пол");
    return true;
  }

  function detachToFloor() {
    // Сдвинуть в комнату, иначе следующий pushOut/кадр оставит у стены.
    const nudge = wallNormal.lengthSq() > 1e-8 ? wallNormal : _fwd;
    ghostRoot.position.addScaledVector(nudge, 0.18);
    mount = "floor";
    applySurface();
    snapFeet({ stick: true }); // от стены → ноги на плиту
    updateProjections();
    status("На полу: ←↑↓→ — двигать");
  }

  /** Угол к ближайшему из candidates (разница на круге). */
  function nearestAngle(preferred, candidates) {
    let best = candidates[0];
    let bestDiff = Infinity;
    for (const c of candidates) {
      const d = Math.abs(Math.atan2(Math.sin(preferred - c), Math.cos(preferred - c)));
      if (d < bestDiff) {
        bestDiff = d;
        best = c;
      }
    }
    return best;
  }

  /**
   * Yaw параллельно стенам: оси ближайшей стены (нормаль/касательная)
   * или, если стены нет — к осям плана (0 / 90°).
   */
  function yawParallelToWalls(preferredYaw, origin) {
    const dirs = [
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(-1, 0, 0),
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(0, 0, -1),
    ];
    let bestHit = null;
    let bestGap = Infinity;
    for (const dir of dirs) {
      const hit = findWallHit(origin, dir, 8);
      if (!hit) continue;
      const gap = origin.distanceTo(hit.point);
      if (gap < bestGap) {
        bestGap = gap;
        bestHit = hit;
      }
    }
    if (bestHit) {
      const nx = bestHit.normal.x;
      const nz = bestHit.normal.z;
      // лицом к стене / от стены / вдоль стены — выбрать ближе к взгляду
      return nearestAngle(preferredYaw, [
        Math.atan2(nx, nz),
        Math.atan2(-nx, -nz),
        Math.atan2(-nz, nx),
        Math.atan2(nz, -nx),
      ]);
    }
    // стены не найдены — сетка плана
    const step = Math.PI / 2;
    return Math.round(preferredYaw / step) * step;
  }

  function spawnInFront() {
    cameraFlatAxes();
    const eye = camera.getWorldPosition(new THREE.Vector3());
    const prefer = Math.atan2(_fwd.x, _fwd.z);
    mount = "floor";
    applyGhostScale();
    // Сначала в точке игрока — замерим AABB, затем сдвинем так, чтобы ближний край был в 1 м впереди.
    ghostRoot.position.set(eye.x, 0, eye.z);
    ghostRoot.rotation.set(0, prefer, 0);
    measureGhostBox();
    let nearest = Infinity;
    for (let ix = 0; ix < 2; ix++) {
      for (let iz = 0; iz < 2; iz++) {
        const cx = ix ? _box.max.x : _box.min.x;
        const cz = iz ? _box.max.z : _box.min.z;
        nearest = Math.min(nearest, (cx - eye.x) * _fwd.x + (cz - eye.z) * _fwd.z);
      }
    }
    if (!Number.isFinite(nearest)) nearest = 0;
    const shift = 1.0 - nearest;
    ghostRoot.position.x = eye.x + _fwd.x * shift;
    ghostRoot.position.z = eye.z + _fwd.z * shift;
    const probe = _tmp.set(
      ghostRoot.position.x,
      Math.max(eye.y, 1.2),
      ghostRoot.position.z,
    );
    yaw = yawParallelToWalls(prefer, probe);
    ghostRoot.rotation.set(0, yaw, 0);
    applySurface();
  }

  function updatePointerNdc(event) {
    if (!domElement) return false;
    const rect = domElement.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    lastPointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    lastPointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    lastPointerNdc.ok = true;
    return true;
  }

  /**
   * XZ точки на полу под курсором: луч ∩ горизонтальная плоскость.
   * Стены/мебель/перевёрнутые нормали плиты не участвуют — Y потом sampleFloorY.
   */
  function pointerFloorXZ(out = _floorHit) {
    raycaster.setFromCamera(_ndc.set(lastPointerNdc.x, lastPointerNdc.y), camera);
    raycaster.far = 250;
    const origin = raycaster.ray.origin;
    const dir = raycaster.ray.direction;
    // черновая высота пола под камерой / под прицелом
    let yGuess = walkGround(origin.x, origin.z);
    if (!(yGuess > 0.05)) yGuess = 0.57;
    _floorPlane.normal.set(0, 1, 0);
    _floorPlane.constant = -yGuess;
    if (raycaster.ray.intersectPlane(_floorPlane, out)) {
      // уточнить плоскость реальным полом под (x,z)
      const fy = sampleFloorY(out.x, out.z);
      if (Number.isFinite(fy) && Math.abs(fy - yGuess) > 0.002) {
        _floorPlane.constant = -fy;
        if (!raycaster.ray.intersectPlane(_floorPlane, out)) {
          out.set(out.x, fy, out.z);
        }
      }
      return true;
    }
    // луч почти горизонтален — XZ с первого попадания или шаг вперёд
    const hits = raycaster.intersectObjects(meshTargets(), true);
    if (hits.length) {
      out.set(hits[0].point.x, 0, hits[0].point.z);
      return true;
    }
    if (Math.abs(dir.y) < 1e-6) return false;
    const t = (yGuess - origin.y) / dir.y;
    if (!(t > 0)) return false;
    out.set(origin.x + dir.x * t, yGuess, origin.z + dir.z * t);
    return true;
  }

  /**
   * Начальная вставка (aim): всегда на пол под курсором — даже если луч
   * сначала попал в стену или другую мебель. Не клеиться к стене, не выталкивать.
   * Y только sampleFloorY + FOOT_CLEAR (не hit.point.y — у плиты нормаль часто вниз).
   */
  function placeGhostOnFloorAtPointer() {
    if (!ghost || !ghostModel || !lastPointerNdc.ok) return false;
    cameraFlatAxes();
    const prefer = Math.atan2(_fwd.x, _fwd.z);
    if (isTabletopActive()) {
      raycaster.setFromCamera(_ndc.set(lastPointerNdc.x, lastPointerNdc.y), camera);
      raycaster.far = 250;
      const hits = raycaster.intersectObjects(placed.children, true);
      for (const h of hits) {
        if (!h.face) continue;
        const holder = furnHolderFromObject(h.object);
        if (!holder || !isTableHolder(holder)) continue;
        _n.copy(h.face.normal).transformDirection(h.object.matrixWorld).normalize();
        if (_n.y < 0.65) continue;
        mount = "floor";
        contactWall = null;
        const x = h.point.x;
        const z = h.point.z;
        ghostRoot.position.set(x, h.point.y, z);
        if (!yawFree) {
          const probe = _tmp.set(x, h.point.y + 0.4, z);
          yaw = yawParallelToWalls(prefer, probe);
        }
        applySurface({ throughWalls: true });
        snapFeet({ stick: true });
        updateProjections();
        return true;
      }
    }
    if (!pointerFloorXZ(_floorHit)) return false;
    const x = _floorHit.x;
    const z = _floorHit.z;

    mount = "floor";
    contactWall = null;
    const fy = sampleFloorY(x, z);
    ghostRoot.position.set(x, fy + FOOT_CLEAR, z);
    if (!yawFree) {
      const probe = _tmp.set(x, Math.max(fy, 1.2) + 0.5, z);
      yaw = yawParallelToWalls(prefer, probe);
    }
    // throughWalls: не выталкивать из стены/мебели на этапе aim
    applySurface({ throughWalls: true });
    snapFeet({ stick: true });
    updateProjections();
    return true;
  }

  /**
   * Поставить ghost под курсором: при вставке/копии — только пол.
   * Стена — только уже в mount=wall (PgUp у ТВ), не с луча.
   * @returns {boolean}
   */
  function placeGhostAtPointer() {
    if (!ghost || !ghostModel) return false;
    if (!lastPointerNdc.ok) return false;
    // вставка и обычный прицел — всегда пол, несмотря на стены/мебель
    if (mount !== "wall") {
      return placeGhostOnFloorAtPointer();
    }
    cameraFlatAxes();
    const prefer = Math.atan2(_fwd.x, _fwd.z);
    raycaster.setFromCamera(_ndc.set(lastPointerNdc.x, lastPointerNdc.y), camera);
    raycaster.far = 250;
    const hits = raycaster.intersectObjects(meshTargets(), true);
    let wallHit = null;
    for (const h of hits) {
      if (!h.face) continue;
      _n.copy(h.face.normal).transformDirection(h.object.matrixWorld).normalize();
      if (Math.abs(_n.y) > 0.35) continue;
      // нормаль в сторону камеры / в комнату
      const toCam = camera.getWorldPosition(_tmp).sub(h.point);
      if (_n.dot(toCam) < 0) _n.negate();
      if (!wallHit) wallHit = { point: h.point.clone(), normal: _n.clone() };
    }
    if (wallHit) {
      mount = "wall";
      wallNormal.copy(wallHit.normal);
      wallPlanePoint.copy(wallHit.point);
      wallAnchor.set(wallHit.point.x, wallHit.point.y, wallHit.point.z);
      wallAnchor.addScaledVector(wallNormal, 0.02);
      applySurface();
      return true;
    }
    return false;
  }

  function spawnAtAim() {
    if (isTourActive()) {
      spawnInFront();
      return;
    }
    if (!placeGhostAtPointer()) {
      // нет курсора над сценой — центр экрана
      lastPointerNdc.x = 0;
      lastPointerNdc.y = 0;
      lastPointerNdc.ok = true;
      if (!placeGhostAtPointer()) spawnInFront();
    }
  }

  async function beginPlace(item) {
    if (!canEditFurniture()) {
      status("Расстановка: снимите крышу в осмотре (не в «Экскурсии»), затем каталог (M).");
      return;
    }
    await ensureModelMeta();
    exitSelectMode();
    editingRec = null;
    groupMembers = null;
    placeIntent = "insert";
    insertPhase = "aim";
    toneB = 0;
    toneC = 0;
    clearGhost();
    ghostItem = item;
    const target = catalogTargetOf(item.id, item) || footprintFromCm(item.cm);
    baseSize = { ...target };
    applyRecalledPose(recallPoseForId(item.id));
    try {
      const model = await loadModel(item.file, item.id);
      ghostify(model);
      model.position.set(0, 0, 0);
      model.scale.set(1, 1, 1);
      model.updateMatrixWorld(true);
      fitScale = fitAndSeatModel(model, item.id, target);
      const native = nativeSizeOf(item.id, item);
      const fitted = metaEntry(item.id)?.fittedM;
      // baseSize = после catalog-fit, без wrap sx/sy/sz
      if (fitted) {
        baseSize = { w: fitted.w, d: fitted.d, h: fitted.h };
      } else if (native) {
        baseSize = {
          w: Math.max(0.02, native.w * fitScale),
          d: Math.max(0.02, native.d * fitScale),
          h: Math.max(0.02, native.h * fitScale),
        };
      } else {
        syncBaseSizeFromModel(model);
      }
      const wrap = new THREE.Group();
      wrap.add(model);
      ghostModel = model;
      ghost = wrap;
      ghostRoot.add(wrap);
      applyGhostScale();
      ghostRoot.visible = true;
      invalidateLocalFurnBox();
      resetWallPassState();
      setMode("place");
      insertPhase = "aim";
      // Сначала за мышью; Enter — правка; ещё Enter — фиксация.
      yawFree = false;
      spawnAtAim();
      const recalled = lastPoseById.has(item.id);
      status(
        recalled
          ? `Вставка ${item.id} (как раньше ×${sx.toFixed(2)}): мышь · клик/Enter — в правку`
          : `Вставка ${item.id}: мышь — точка · клик или Enter — в правку`,
      );
      publishHint();
    } catch (err) {
      console.warn(err);
      status(`Не удалось загрузить ${item.id}`);
      clearGhost();
    }
  }

  function lockInsertToTune() {
    if (placeIntent !== "insert" || insertPhase !== "aim" || !ghost) return false;
    insertPhase = "tune";
    yawFree = false;
    mount = "floor";
    // остаёмся на полу в точке aim — без прилипания к стене/выталкивания
    applySurface({ throughWalls: true });
    snapFeet({ stick: true });
    status(`Правка ${ghostItem?.id || ""}: ←↑↓→ — двигать · Home/End — вращать · Insert/Delete — зеркало · - = — высота · Enter · Esc`);
    publishHint();
    return true;
  }

  function dedupedItems() {
    const seen = new Set();
    const items = [];
    for (const r of records) {
      const uid = r?.data?.uid;
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      items.push(r.data);
    }
    return items;
  }

  function cloneFurnData(data) {
    return {
      uid: data.uid,
      id: data.id,
      file: data.file,
      cmW: data.cmW,
      cmD: data.cmD,
      cmH: data.cmH,
      x: data.x,
      y: data.y,
      z: data.z,
      yaw: data.yaw,
      sx: data.sx,
      sy: data.sy,
      sz: data.sz,
      mirror: !!data.mirror,
      mirrorZ: !!data.mirrorZ,
      wall: !!data.wall,
      toneB: data.toneB || 0,
      toneC: data.toneC || 0,
    };
  }

  function pushUndo(entry) {
    undoStack.push(entry);
    while (undoStack.length > UNDO_MAX) undoStack.shift();
  }

  async function removeRecordsByUids(uids) {
    const set = new Set(uids);
    for (let i = records.length - 1; i >= 0; i--) {
      if (!set.has(records[i].data.uid)) continue;
      placed.remove(records[i].holder);
      records.splice(i, 1);
    }
  }

  async function restoreFurnItems(items) {
    const jobs = [];
    for (const data of items) {
      if (!data?.file && !catalogById.get(data?.id)?.file) continue;
      const item = catalogById.get(data.id) || {
        id: data.id,
        file: data.file,
        cm: [(data.cmW || 0.8) * 100, (data.cmD || 0.8) * 100, (data.cmH || 0.8) * 100],
      };
      if (!item.file) continue;
      // не дублировать, если уже есть
      if (records.some((r) => r.data.uid === data.uid)) continue;
      jobs.push({ data, item });
    }
    await warmModelFiles(jobs.map((j) => j.item.file));
    for (const { data, item } of jobs) {
      try {
        await spawnRecord(cloneFurnData(data), item);
      } catch (err) {
        console.warn("undo restore", data.id, err);
      }
    }
  }

  /** Ctrl+Z: цепочка отмен после фиксации (вставка / копия / правка / удаление). */
  async function undoLast() {
    if (!canEditFurniture()) return false;
    if (mode === "place" && (ghost || groupMembers)) {
      status("Сначала Enter или Esc, затем Ctrl+Z");
      return true;
    }
    const entry = undoStack.pop();
    if (!entry) {
      status("Нечего отменять");
      return true;
    }
    try {
      if (entry.type === "add") {
        await removeRecordsByUids(entry.items.map((d) => d.uid));
        status("Отмена: вставка/копия убрана");
      } else if (entry.type === "remove") {
        await restoreFurnItems(entry.items);
        status("Отмена: удаление восстановлено");
      } else if (entry.type === "edit") {
        await removeRecordsByUids(entry.after.map((d) => d.uid));
        await restoreFurnItems(entry.before);
        status("Отмена: поза восстановлена");
      }
      await saveAll();
    } catch (err) {
      console.warn(err);
      status("Не удалось отменить");
    }
    return true;
  }

  async function saveAll() {
    // Расстановка изменилась — теням нужен один пересчёт (карта заморожена).
    if (renderer?.shadowMap) renderer.shadowMap.needsUpdate = true;
    const variant = getVariant();
    const payload = {
      v: 1,
      items: dedupedItems(),
    };
    try {
      const res = await fetch(furnitureUrl(variant), {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      // убрать старый браузерный кэш, если был
      try {
        localStorage.removeItem(`house-light-furn:${variant}`);
      } catch {
        /* ignore */
      }
    } catch (err) {
      console.warn(err);
      status("Не удалось сохранить расстановку на сервере");
    }
  }

  function makeHolder(data, model, holdOpts = {}) {
    const holder = new THREE.Group();
    holder.userData.tourFurn = true;
    holder.userData.furnId = data.uid;
    const fastLoad = !!holdOpts.fastLoad;
    // seat при identity (ещё не в holder)
    model.position.set(0, 0, 0);
    model.scale.set(1, 1, 1);
    model.updateMatrixWorld(true);
    const target = {
      w: data.cmW || baseSize.w || 0.8,
      d: data.cmD || baseSize.d || 0.8,
      h: data.cmH || baseSize.h || 0.8,
    };
    const catTarget = catalogTargetOf(data.id) || target;
    // bulk: без vertex-seat (Y01/Y02 иначе секунды на объект → «Загрузка» без прогресса).
    const fit = fitAndSeatModel(model, data.id, catTarget, { fast: fastLoad });
    // При массовой загрузке castShadow выкл. — иначе первый кадр с N мешами = фриз.
    enableFurnitureShadows(model, holdOpts.shadows !== false);
    const wrap = new THREE.Group();
    {
      const sc = scaleFromData(data);
      wrap.scale.set(sc.x, sc.y, sc.z);
      if (sc.x < 0 || sc.z < 0) {
        ensureMirrorMaterials(wrap);
      }
      // Неравномерный/отрицательный scale ломает sphere-culling — меши «пропадают»,
      // из‑за этого ёлка/ножки выглядят взлетевшими.
      {
        const ax = Math.abs(sc.x), ay = Math.abs(sc.y), az = Math.abs(sc.z);
        const nonUniform = Math.max(ax, ay, az) / Math.max(1e-6, Math.min(ax, ay, az)) > 1.12;
        if (nonUniform || sc.x < 0 || sc.z < 0) {
          wrap.traverse((obj) => {
            if (obj.isMesh) obj.frustumCulled = false;
          });
        }
      }
    }
    wrap.add(model);
    holder.add(wrap);
    const [e, n] = planToWorld(data.x, data.y);
    // Сохранённый z (PgUp); затем только выталкиваем из пола — высоту не сбрасываем.
    holder.position.set(e, Number.isFinite(data.z) ? data.z : 0, n);
    holder.rotation.y = data.yaw || 0;
    // fastLoad + известный z: без raycast/snap (дорого на каждом объекте при bulk).
    if (!fastLoad || !Number.isFinite(data.z) || data.wall) {
      holder.updateMatrixWorld(true);
      if (!fastLoad) snapRootFeetToFloor(holder);
      ensurePlacedClearances(holder, data);
      if (!data.wall) {
        data.z = Math.round(holder.position.y * 1000) / 1000;
      }
    }
    // обновить data.cm* к каталожному fit (без sx) — чтобы следующий spawn не двоил масштаб
    if (!fastLoad) {
      const native = nativeSizeOf(data.id);
      if (native && fit > 0) {
        data.cmW = Math.round(native.w * fit * 1000) / 1000;
        data.cmD = Math.round(native.d * fit * 1000) / 1000;
        data.cmH = Math.round(native.h * fit * 1000) / 1000;
      }
    }
    paintTone(holder, data.toneB || 0, data.toneC || 0);
    return holder;
  }

  async function spawnRecord(data, item) {
    const model = await loadModel(item.file, item.id || data.id);
    const holder = makeHolder(data, model);
    placed.add(holder);
    const rec = { uuid: holder.uuid, data, holder, itemId: item.id };
    records.push(rec);
    ensureHolderWalkPoly(rec);
    return holder;
  }

  /**
   * Yaw группы на ghostRoot, wraps — относительный угол + позиция в СК root.
   * Тогда ghostRoot.scale (T*R*S) без shear: шкафы остаются прямоугольниками.
   */
  function alignGroupYawToRoot() {
    if (!groupMembers?.length) return;
    const baseYaw = groupMembers[0].wrap?.rotation?.y || 0;
    const cy = Math.cos(baseYaw);
    const sy = Math.sin(baseYaw);
    for (const m of groupMembers) {
      const w = m.wrap;
      if (!w) continue;
      const px = w.position.x;
      const pz = w.position.z;
      // localPos = R(-baseYaw) * worldOffset
      w.position.x = px * cy - pz * sy;
      w.position.z = px * sy + pz * cy;
      w.rotation.y -= baseYaw;
    }
    ghostRoot.rotation.y = baseYaw;
    ghostRoot.updateMatrixWorld(true);
  }

  /** Вшить ghostRoot.scale в wrap-ы (после align yaw на root — без shear). */
  function foldGhostRootScaleIntoMembers() {
    if (!groupMembers?.length) return;
    const gx = ghostRoot.scale.x;
    const gy = ghostRoot.scale.y;
    const gz = ghostRoot.scale.z;
    if (Math.abs(gx - 1) < 1e-9 && Math.abs(gy - 1) < 1e-9 && Math.abs(gz - 1) < 1e-9) {
      return;
    }
    for (const m of groupMembers) {
      if (!m.wrap) continue;
      m.wrap.position.x *= gx;
      m.wrap.position.y *= gy;
      m.wrap.position.z *= gz;
      m.wrap.scale.x *= gx;
      m.wrap.scale.y *= gy;
      m.wrap.scale.z *= gz;
    }
    ghostRoot.scale.set(1, 1, 1);
    ghostRoot.updateMatrixWorld(true);
  }

  function bakeMemberWorld(m) {
    // scale — локальный wrap (перед циклом commit — foldGhostRootScaleIntoMembers).
    m.wrap.updateMatrixWorld(true);
    m.wrap.getWorldPosition(_groupPos);
    // группа: wrap.yaw + ghostRoot.yaw (Home/End); mirror в знаке scale, не в угле
    const yaw = m.wrap.rotation.y + ghostRoot.rotation.y;
    const sx = m.wrap.scale.x;
    const sy = m.wrap.scale.y;
    const sz = m.wrap.scale.z;
    return {
      pos: _groupPos.clone(),
      yaw,
      sx: Math.max(0.05, Math.abs(sx)),
      sy: Math.max(0.05, Math.abs(sy)),
      sz: Math.max(0.05, Math.abs(sz)),
      mirror: sx < 0,
      mirrorZ: sz < 0,
    };
  }

  async function commitGroup() {
    if (!groupMembers?.length || !canEditFurniture()) return;
    foldGhostRootScaleIntoMembers();
    ghostRoot.updateMatrixWorld(true);
    const editing = placeIntent === "edit";
    const undoBefore = editing
      ? groupMembers.filter((m) => m.data0).map((m) => cloneFurnData(m.data0))
      : [];
    const undoAfter = [];
    // Сначала не-настольные (в т.ч. сам стол), потом настольные:
    // иначе tableTopYAt ещё не видит стол из этой же группы и роняет всё на пол.
    const orderedMembers = [...groupMembers].sort((a, b) => {
      const at = catalogById.get(a.data0?.id || a.item?.id)?.seat === "table" ? 1 : 0;
      const bt = catalogById.get(b.data0?.id || b.item?.id)?.seat === "table" ? 1 : 0;
      return at - bt;
    });
    try {
      for (let mi = 0; mi < orderedMembers.length; mi++) {
        const m = orderedMembers[mi];
        const baked = bakeMemberWorld(m);
        const [x, y] = worldToPlan(baked.pos.x, baked.pos.z);
        const data = {
          uid: editing && m.rec?.data?.uid
            ? m.rec.data.uid
            : `f_${Date.now().toString(36)}_${mi}_${Math.random().toString(36).slice(2, 7)}`,
          id: m.item.id,
          file: m.item.file,
          cmW: m.data0.cmW,
          cmD: m.data0.cmD,
          cmH: m.data0.cmH,
          x: Math.round(x * 1000) / 1000,
          y: Math.round(y * 1000) / 1000,
          z: Math.round(baked.pos.y * 1000) / 1000,
          yaw: Math.round(baked.yaw * 1000) / 1000,
          sx: Math.round(baked.sx * 1000) / 1000,
          sy: Math.round(baked.sy * 1000) / 1000,
          sz: Math.round(baked.sz * 1000) / 1000,
          mirror: !!baked.mirror,
          mirrorZ: !!baked.mirrorZ,
          wall: !!m.data0.wall,
        };
        if (toneTouched) writeTone(data);
        else {
          if (m.data0.toneB) data.toneB = m.data0.toneB;
          if (m.data0.toneC) data.toneC = m.data0.toneC;
        }
        if (editing && m.rec) {
          const wrap = m.wrap;
          const holder = m.rec.holder;
          unghostify(m.model || wrap);
          paintTone(wrap, toneB, toneC);
          ghostRoot.remove(wrap);
          wrap.position.set(0, 0, 0);
          wrap.rotation.set(0, 0, 0);
          {
            const sc = scaleFromData(data);
            wrap.scale.set(sc.x, sc.y, sc.z);
            if (sc.x < 0 || sc.z < 0) ensureMirrorMaterials(wrap);
          }
          holder.add(wrap);
          holder.position.copy(baked.pos);
          holder.rotation.set(0, baked.yaw, 0);
          holder.userData.furnId = data.uid;
          holder.visible = true;
          // как при load: напольные — низ на пол, иначе после H/reload высоты «расходятся»
          // настольные — на столешницу под центром, иначе тоже на пол
          if (!data.wall) {
            const tabletop = catalogById.get(data.id)?.seat === "table";
            snapRootFeetToFloor(holder, { stickToFloor: true, tabletop });
            data.z = Math.round(holder.position.y * 1000) / 1000;
          }
          m.rec.data = data;
          m.rec.itemId = data.id;
          placed.add(holder);
          if (!records.includes(m.rec)) records.push(m.rec);
          ensureHolderWalkPoly(m.rec);
        } else {
          ghostRoot.remove(m.wrap);
          disposeGhostTree(m.wrap);
          await spawnRecord(data, m.item);
        }
        rememberPoseForId(data.id, data);
        undoAfter.push(cloneFurnData(data));
      }
      groupMembers = null;
      editingRec = null;
      while (ghostRoot.children.length) ghostRoot.remove(ghostRoot.children[0]);
      resetGhostFlags();
      if (editing) pushUndo({ type: "edit", before: undoBefore, after: undoAfter });
      else pushUndo({ type: "add", items: undoAfter });
      await saveAll();
      status(editing
        ? `Группа сохранена. E — ещё · C — копия · X — удаление.`
        : `Группа скопирована. E — правка · C — копия · X — удаление.`);
    } catch (err) {
      console.warn(err);
      status(editing ? "Ошибка правки группы" : "Ошибка копии группы");
      clearGhost();
    }
  }

  async function commitPlace() {
    if (!canEditFurniture()) return;
    if (groupMembers?.length) {
      await commitGroup();
      return;
    }
    if (!ghost || !ghostItem) return;
    applySurface();
    const [x, y] = worldToPlan(ghostRoot.position.x, ghostRoot.position.z);
    const rec = editingRec;
    const editing = placeIntent === "edit" && !!rec;
    const undoBefore = editing ? cloneFurnData(rec._undoBefore || rec.data) : null;
    const data = {
      uid: editing ? rec.data.uid : `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      id: ghostItem.id,
      file: ghostItem.file,
      cmW: baseSize.w,
      cmD: baseSize.d,
      cmH: baseSize.h,
      x: Math.round(x * 1000) / 1000,
      y: Math.round(y * 1000) / 1000,
      z: Math.round(ghostRoot.position.y * 1000) / 1000,
      yaw: Math.round(yaw * 1000) / 1000,
      sx, sy, sz,
      mirror: !!mirror,
      mirrorZ: !!mirrorZ,
      wall: mount === "wall",
    };
    writeTone(data);
    try {
      if (editing) {
        const wrap = ghost;
        const holder = rec.holder;
        unghostify(ghostModel || wrap);
        paintTone(wrap, toneB, toneC);
        ghostRoot.remove(wrap);
        wrap.scale.set(wrapScaleX(), sy, wrapScaleZ());
        if (mirror || mirrorZ) {
          ensureMirrorMaterials(wrap);
          wrap.traverse((obj) => {
            if (obj.isMesh) obj.frustumCulled = false;
          });
        }
        holder.add(wrap);
        holder.position.copy(ghostRoot.position);
        holder.rotation.set(0, yaw, 0);
        holder.userData.furnId = data.uid;
        holder.visible = true;
        rec.data = data;
        rec.itemId = data.id;
        placed.add(holder);
        if (!records.includes(rec)) records.push(rec);
        ensureHolderWalkPoly(rec);
        editingRec = null;
        rememberPoseForId(data.id, data);
        resetGhostFlags();
        if (undoBefore) pushUndo({ type: "edit", before: [undoBefore], after: [cloneFurnData(data)] });
        await saveAll();
        status(`Сохранена правка ${data.id}. E — ещё · C — копия · X — удаление.`);
      } else {
        const placedId = ghostItem.id;
        await spawnRecord(data, ghostItem);
        rememberPoseForId(data.id, data);
        clearGhost();
        pushUndo({ type: "add", items: [cloneFurnData(data)] });
        await saveAll();
        status(`Поставлено ${placedId}. M — ещё · E — правка · C — копия · X — удаление.`);
      }
    } catch (err) {
      console.warn(err);
      status(editing ? "Ошибка правки" : "Ошибка установки");
      if (editing && editingRec) {
        editingRec = null;
        resetGhostFlags();
      } else {
        clearGhost();
      }
    }
  }

  async function loadVariant() {
    const seq = ++loadSeq;
    await ensureModelMeta();
    if (seq !== loadSeq) return;
    while (placed.children.length) placed.remove(placed.children[0]);
    records.length = 0;
    layoutItemsCache = [];
    undoStack.length = 0;
    editingRec = null;
    placeIntent = "insert";
    clearGhost();
    exitSelectMode();
    const variant = getVariant();
    let parsed = null;
    try {
      const res = await fetch(furnitureUrl(variant), {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (res.ok) parsed = await res.json();
    } catch (err) {
      console.warn("furn fetch", err);
    }
    if (seq !== loadSeq) return;
    // разовый перенос из localStorage, если на сервере ещё пусто
    if ((!parsed || !Array.isArray(parsed.items) || !parsed.items.length)) {
      try {
        const legacy = localStorage.getItem(`house-light-furn:${variant}`);
        if (legacy) {
          const fromBrowser = JSON.parse(legacy);
          if (Array.isArray(fromBrowser?.items) && fromBrowser.items.length) {
            parsed = fromBrowser;
          }
        }
      } catch {
        /* ignore */
      }
    }
    const rawItems = parsed?.items || [];
    const seen = new Set();
    const items = [];
    for (const data of rawItems) {
      if (!data?.uid || seen.has(data.uid)) continue;
      seen.add(data.uid);
      items.push(data);
    }
    layoutItemsCache = items.slice();
    // Сразу отдать пятна W/G/H/L в коллизии/маску — не ждать GLB.
    if (typeof opts.onWalkLayoutReady === "function") {
      try { opts.onWalkLayoutReady(); } catch (err) { console.warn("onWalkLayoutReady", err); }
    }
    const spawnJobs = [];
    for (const data of items) {
      const item = catalogById.get(data.id)
        || { id: data.id, file: data.file, cm: [data.cmW * 100, data.cmD * 100, data.cmH * 100] };
      if (!item.file) continue;
      spawnJobs.push({ data, item });
    }
    // 1) parse уникальных — лёгкие раньше, машины (Y01/Y02) в конце.
    // 2) сразу после каждого клона — compile и показ, бар на загрузку и расстановку.
    placed.visible = true;
    // Пустая раскладка (v31c и т.п.) — не качать furn-pack.bin (~40 МБ) через туннель.
    if (!spawnJobs.length) {
      revealInteriorExtras();
      if (typeof opts.afterFurnitureReveal === "function") {
        try { opts.afterFurnitureReveal(); } catch (err) { console.warn("afterFurnitureReveal", err); }
      }
      return;
    }
    const onBusy = opts.onBusy;
    const nPlace = spawnJobs.length;
    const busy = nPlace ? createDeferredBusy(onBusy, 120) : null;
    const warmExtra = Promise.resolve().then(() => waitInteriorExtras());
    const isCarJob = (job) => isCarCatalogId(job?.item?.id || job?.data?.id || "");
    try {
      // Бар ДО pack/parse — иначе длинная пауза без индикатора.
      busy?.ensure();
      busy?.update("Мебель… пакет моделей", 0.02);
      await yieldPaint(1);
      await ensureFurnPack();
      if (seq !== loadSeq) {
        placed.visible = true;
        revealInteriorExtras();
        return;
      }
      const lightJobs = spawnJobs.filter((j) => !isCarJob(j));
      const carJobs = spawnJobs.filter((j) => isCarJob(j));
      // Машины (Y01/Y02 ~6–10 MB) — после hide бара (sync parse иначе клинит UI).
      const byFile = new Map();
      for (const job of lightJobs) {
        const f = job.item.file;
        if (!f) continue;
        if (!byFile.has(f)) byFile.set(f, []);
        byFile.get(f).push(job);
      }
      const uniqueFiles = [...byFile.keys()];
      const nLight = lightJobs.length;
      const nFiles = uniqueFiles.length;
      let placedCount = 0;
      let filesDone = 0;

      async function spawnOne(data, item, { yieldBeforeClone = false } = {}) {
        const model = await loadModel(item.file, item.id || data.id, { yieldBeforeClone });
        const holder = makeHolder(data, model, { shadows: false, fastLoad: true });
        holder.visible = false;
        placed.add(holder);
        const rec = { uuid: holder.uuid, data, holder, itemId: item.id };
        records.push(rec);
        ensureHolderWalkPoly(rec);
        return holder;
      }

      // 5% pack · до 55% файлы · до 75% расстановка · дальше текстуры/шейдеры
      const progressOf = () => {
        const fileP = nFiles ? filesDone / nFiles : 1;
        const placeP = nLight ? placedCount / nLight : 1;
        return 0.05 + 0.50 * fileP + 0.20 * placeP;
      };
      const busyMsg = (short) => {
        const tail = short ? ` · ${short}` : "";
        return `Мебель… загрузка ${filesDone}/${nFiles} · расстановка ${placedCount}/${nLight}${tail}`;
      };
      busy?.update(busyMsg(""), progressOf());
      // Пул: parse файла → сразу его расстановка (параллельно с другими файлами).
      const PARSE_CONCURRENCY = Math.max(2, Math.min(4, uniqueFiles.length || 1));
      const SPAWN_BUDGET_MS = 10;
      let fileCursor = 0;
      async function fileWorker() {
        while (fileCursor < uniqueFiles.length) {
          if (seq !== loadSeq) return;
          const fi = fileCursor++;
          const file = uniqueFiles[fi];
          const short = file.replace(/^models\//, "");
          const jobs = byFile.get(file) || [];
          busy?.update(busyMsg(short), progressOf());
          try {
            await withTimeout(ensureModelCached(file), 20000, file);
          } catch (err) {
            console.warn("furn warm", file, err);
            cache.delete(file);
            filesDone += 1;
            busy?.update(busyMsg(short), progressOf());
            await yieldFrame();
            continue;
          }
          filesDone += 1;
          busy?.update(busyMsg(short), progressOf());
          let sinceYield = 0;
          for (let ji = 0; ji < jobs.length; ji++) {
            if (seq !== loadSeq) return;
            const { data, item } = jobs[ji];
            const t0 = performance.now();
            try {
              await spawnOne(data, item, { yieldBeforeClone: false });
              placedCount += 1;
            } catch (err) {
              console.warn("furn load", data.id, err);
            }
            busy?.update(busyMsg(short), progressOf());
            sinceYield += 1;
            const spent = performance.now() - t0;
            if (spent > SPAWN_BUDGET_MS || sinceYield >= 6) {
              sinceYield = 0;
              await yieldFrame();
            }
          }
          await yieldFrame();
        }
      }
      await Promise.all(Array.from({ length: PARSE_CONCURRENCY }, () => fileWorker()));
      if (seq !== loadSeq) {
        for (const rec of records) if (rec.holder) rec.holder.visible = true;
        placed.visible = true;
        revealInteriorExtras();
        return;
      }
      // Текстуры заливаются до показа: иначе первый кадр всех 110 предметов
      // синхронно грузит их в GPU и UI замирает на несколько секунд.
      await waitWhileTouring(isTourActive, () => seq === loadSeq);
      if (seq !== loadSeq) {
        for (const rec of records) if (rec.holder) rec.holder.visible = true;
        placed.visible = true;
        revealInteriorExtras();
        return;
      }
      busy?.update("Мебель… прогрев текстур", 0.76);
      await yieldToInput();
      await warmPlacedTextures(placed, renderer, (done, total) => {
        if (seq !== loadSeq) return;
        const t = Math.max(1, total);
        busy?.update(
          total ? `Мебель… прогрев текстур ${done}/${total}` : "Мебель… прогрев текстур",
          0.76 + 0.14 * (done / t),
        );
      });
      if (seq !== loadSeq) {
        for (const rec of records) if (rec.holder) rec.holder.visible = true;
        placed.visible = true;
        revealInteriorExtras();
        return;
      }
      // Посадка на столы до показа — иначе предметы «прыгают» после появления.
      seatAllTabletopItems();
      placed.visible = true;
      const toReveal = records.filter((r) => r.holder && !r.holder.visible);
      // С орбитой: батч побольше, но с yieldFrame между ними.
      const REVEAL_BATCH = 8;
      for (let i = 0; i < toReveal.length; i += REVEAL_BATCH) {
        if (seq !== loadSeq) break;
        await waitWhileTouring(isTourActive, () => seq === loadSeq);
        if (seq !== loadSeq) break;
        const batch = toReveal.slice(i, i + REVEAL_BATCH);
        for (const rec of batch) {
          enableFurnitureShadows(rec.holder);
          rec.holder.visible = true;
          rec.holder.updateMatrixWorld(true);
        }
        const shown = Math.min(i + batch.length, toReveal.length);
        busy?.update(
          `Мебель… показ ${shown}/${toReveal.length}`,
          0.90 + 0.09 * (shown / Math.max(1, toReveal.length)),
        );
        if (!pageHidden() && renderer && camera && scene) {
          try {
            await compileObjectsSliced(
              renderer,
              camera,
              scene,
              {
                traverse(fn) {
                  for (const rec of batch) rec.holder.traverse(fn);
                },
              },
            );
          } catch { /* покажем как есть */ }
        }
        await yieldFrame();
      }
      if (seq !== loadSeq) {
        for (const rec of records) if (rec.holder) rec.holder.visible = true;
        placed.visible = true;
        revealInteriorExtras();
        return;
      }
      // shadowMap.needsUpdate — в app.setVariant после loadVariant, под blocking «Тени…».
      busy?.hide();
      await yieldPaint(1);

      const finishSeq = seq;
      const scheduleIdle = (fn, timeoutMs) => {
        if (typeof requestIdleCallback === "function") {
          requestIdleCallback(() => { if (finishSeq === loadSeq) fn(); }, { timeout: timeoutMs });
        } else {
          setTimeout(() => { if (finishSeq === loadSeq) fn(); }, Math.min(120, timeoutMs));
        }
      };
      scheduleIdle(() => {
        Promise.resolve(warmExtra).then(
          () => { if (finishSeq === loadSeq) revealInteriorExtras(); },
          () => { if (finishSeq === loadSeq) revealInteriorExtras(); },
        );
      }, 800);
      scheduleIdle(() => {
        if (typeof opts.afterFurnitureReveal === "function") {
          try { opts.afterFurnitureReveal(); } catch (err) { console.warn("afterFurnitureReveal", err); }
        }
      }, 1000);

      // Машины: и в экскурсии (с yield), иначе при старте «сразу в тур»
      // Y01/Y02 так и не появляются до выхода.
      if (carJobs.length && seq === loadSeq) {
        const carSeq = seq;
        setTimeout(() => {
          if (carSeq !== loadSeq) return;
          (async () => {
            if (carSeq !== loadSeq) return;
            for (const job of carJobs) {
              if (carSeq !== loadSeq) break;
              await waitControlSlot(0);
              if (carSeq !== loadSeq) break;
              await yieldIdle(400);
              await yieldPaint(2);
              if (carSeq !== loadSeq) break;
              const t0 = performance.now();
              try {
                await spawnOne(job.data, job.item, { yieldBeforeClone: true });
              } catch (err) {
                console.warn("furn load", job.data?.id, err);
              }
              await yieldAfterHeavy(performance.now() - t0 > 80 ? 3 : 2);
              if (carSeq === loadSeq) await revealPlacedDeferred(carSeq);
              await yieldIdle(700);
            }
          })().catch((err) => console.warn("furn cars", err));
        }, 8000);
      }

      if (seq !== loadSeq) return;
      if (items.length < rawItems.length) await saveAll();
    } finally {
      busy?.hide();
      placed.visible = true;
    }
  }

  /**
   * Появление по одному объекту: compileAsync (если есть) + пауза.
   * Первый кадр с новым GLB = upload/шейдеры — без паузы сцена «замирает».
   */
  async function revealPlacedDeferred(seq) {
    for (let i = 0; i < records.length; i++) {
      if (seq !== loadSeq) {
        for (const rec of records) if (rec.holder) rec.holder.visible = true;
        return;
      }
      const rec = records[i];
      const holder = rec?.holder;
      if (!holder || holder.visible) continue;
      const heavy = isCarCatalogId(rec.itemId || rec.data?.id);
      await waitControlSlot(0);
      if (seq !== loadSeq) return;
      enableFurnitureShadows(holder);
      if (renderer?.shadowMap) renderer.shadowMap.needsUpdate = true;
      holder.visible = true;
      holder.updateMatrixWorld(true);
      if (!pageHidden() && renderer && camera && scene) {
        try {
          await compileObjectsSliced(renderer, camera, scene, holder);
        } catch {
          /* ignore — покажем как есть */
        }
      }
      await yieldPaint(heavy ? 3 : 1);
      if (heavy) await yieldIdle(320);
      else if (i % 3 === 2) await yieldToInput();
    }
  }

  let warmCatalogRunning = null;
  let catalogWarmDone = false;

  /** Весь каталог по запросу (открытие M / вручную). Не из focus/idle. */
  async function warmEntireCatalog({ quiet = true } = {}) {
    if (catalogWarmDone) return;
    if (warmCatalogRunning) return warmCatalogRunning;
    // Машины не греем: их разбор — секунды, а вставка и так идёт отдельным путём.
    const files = [...catalogById.values()]
      .filter((it) => it?.file && !isCarCatalogId(it.id))
      .map((it) => it.file);
    if (!files.length) return;
    const onBusy = opts.onBusy;
    const setStatus = opts.setStatus;
    // Бар всегда: тихий/фоновый прогрев без индикатора выглядит зависанием.
    warmCatalogRunning = (async () => {
      const busy = onBusy ? createDeferredBusy(onBusy, 200) : null;
      busy?.ensure();
      busy?.update("Каталог… прогрев моделей", 0.02);
      await yieldPaint(1);
      try {
        await warmModelFiles(
          files,
          (done, total, file) => {
            const name = file ? ` · ${file}` : "";
            const msg = `Прогрев моделей… ${done}/${total}${name}`;
            if (busy) busy.update(msg, done / Math.max(1, total));
            else if (setStatus) setStatus(msg);
          },
          // Фон: 2 воркера, чтобы у главного потока оставался запас на орбиту/рендер.
          { concurrency: 2, paceMs: 200 },
        );
        catalogWarmDone = true;
        if (setStatus) setStatus("Прогрев моделей готов");
      } finally {
        busy?.hide();
        warmCatalogRunning = null;
      }
    })();
    return warmCatalogRunning;
  }

  function setCatalog(items) {
    catalogById = new Map(items.map((it) => [it.id, it]));
    catalogWarmDone = false;
    ensureFurnPack().catch((err) => console.warn("furn pack", err));
  }

  function onKey(code, down, event) {
    if (!canEditFurniture()) return false;
    // Enter на цифровой клавиатуре — тот же смысл
    if (code === "NumpadEnter") code = "Enter";

    if (down && code === "KeyZ" && (event?.ctrlKey || event?.metaKey) && !event?.altKey) {
      undoLast();
      return true;
    }

    if (mode === "place" && (ghost || groupMembers)) {
      if (code in held) {
        held[code] = !!down;
        return true;
      }
      if (!down) return false;
      if (code === "Enter") {
        if (!groupMembers && placeIntent === "insert" && insertPhase === "aim") {
          lockInsertToTune();
          return true;
        }
        commitPlace();
        return true;
      }
      if (groupMembers) {
        if (code === "Home") {
          ghostRoot.rotation.y += Math.PI / 12;
          updateProjections();
          return true;
        }
        if (code === "End") {
          ghostRoot.rotation.y -= Math.PI / 12;
          updateProjections();
          return true;
        }
        if (code === "Insert") {
          toggleMirrorLR();
          return true;
        }
        if (code === "Delete") {
          toggleMirrorFB();
          return true;
        }
        if (isScaleUniformKey(code, event)) {
          const sign = scaleUniformKeySign(code, event);
          if (sign) scaleUniformPercent(sign);
          return true;
        }
        if (code === "BracketLeft") {
          scaleGroupViewWidth(-0.05);
          return true;
        }
        if (code === "BracketRight") {
          scaleGroupViewWidth(0.05);
          return true;
        }
        if (code === "Minus" || code === "NumpadSubtract") {
          ghostRoot.scale.y = clampScale(ghostRoot.scale.y - 0.05);
          liftGhostOutOfFloor();
          updateProjections();
          status(`Высота группы ×${ghostRoot.scale.y.toFixed(2)}`);
          return true;
        }
        if (code === "Equal" || code === "NumpadAdd") {
          ghostRoot.scale.y = clampScale(ghostRoot.scale.y + 0.05);
          liftGhostOutOfFloor();
          updateProjections();
          status(`Высота группы ×${ghostRoot.scale.y.toFixed(2)}`);
          return true;
        }
        if (code === "KeyH") {
          equalizeGroupHeight();
          return true;
        }
        if (code === "KeyJ") {
          equalizeGroupWidth();
          return true;
        }
        if (code === "Escape") {
          const wasEdit = placeIntent === "edit";
          clearGhost();
          status(wasEdit ? "Отмена правки группы" : "Отмена копии группы");
          return true;
        }
        return false;
      }
      // В фазе aim (за мышью) — Esc / </> (масштаб).
      if (placeIntent === "insert" && insertPhase === "aim") {
        if (code === "Escape") {
          clearGhost();
          status("Отмена расстановки");
          return true;
        }
        if (isScaleUniformKey(code, event)) {
          const sign = scaleUniformKeySign(code, event);
          if (sign) scaleUniformPercent(sign);
          return true;
        }
        return false;
      }
      // Только event.code (физическая клавиша), не символ раскладки.
      if (code === "Home") {
        yawFree = true;
        yaw += Math.PI / 12;
        applySurface({ throughWalls: true });
        return true;
      }
      if (code === "End") {
        yawFree = true;
        yaw -= Math.PI / 12;
        applySurface({ throughWalls: true });
        return true;
      }
      if (code === "Insert") {
        toggleMirrorLR();
        return true;
      }
      if (code === "Delete") {
        toggleMirrorFB();
        return true;
      }
      if (isScaleUniformKey(code, event)) {
        const sign = scaleUniformKeySign(code, event);
        if (sign) scaleUniformPercent(sign);
        return true;
      }
      if (code === "BracketLeft") { scaleViewWidth(-0.05); return true; }
      if (code === "BracketRight") { scaleViewWidth(0.05); return true; }
      if (code === "Minus" || code === "NumpadSubtract") {
        sy = clampScale(sy - 0.05);
        applySurface({ throughWalls: true });
        status(`Высота ×${sy.toFixed(2)}`);
        return true;
      }
      if (code === "Equal" || code === "NumpadAdd") {
        sy = clampScale(sy + 0.05);
        applySurface({ throughWalls: true });
        status(`Высота ×${sy.toFixed(2)}`);
        return true;
      }
      if (code === "KeyH") {
        status("H — равная высота: только для группы");
        return true;
      }
      if (code === "KeyJ") {
        status("J — равная ширина: только для группы");
        return true;
      }
      if (code === "Escape") {
        const wasEdit = placeIntent === "edit" || !!editingRec;
        clearGhost();
        status(wasEdit ? "Отмена правки" : placeIntent === "copy" ? "Отмена копии" : "Отмена расстановки");
        return true;
      }
      return false;
    }

    if (!down) return false;

    // E / C / X / H / J — по текущему выделению
    if (code === "KeyE") { editSelection(); return true; }
    if (code === "KeyC") { copySelection(); return true; }
    if (code === "KeyX") { deleteSelection(); return true; }
    if (code === "KeyH") { equalHeightSelection(); return true; }
    if (code === "KeyJ") { equalWidthSelection(); return true; }

    if (code === "Tab" && event?.shiftKey) { cycleSelect(-1); return true; }
    if (code === "Tab") { cycleSelect(1); return true; }
    if (code === "Escape" && selectedUids.size) {
      exitSelectMode();
      status("Выделение снято");
      return true;
    }

    return false;
  }

  /** Масштаб «вширь» — ось предмета, ближе к горизонтали взгляда. Рост → в свободную сторону / стоп по проёму. */
  function scaleViewWidth(delta) {
    const axis = bracketViewAxis(yaw);
    const growing = delta > 0;
    if (!wallPassActive && growing) pushOutOfNearbyWalls();
    const rooms = growing ? [captureAxisRoom(localAxisWorld(axis))] : [];
    const prev = { sx, sy, sz };
    if (axis === "x") sx = clampScale(sx + delta);
    else sz = clampScale(sz + delta);
    applyGhostScale();
    ghostRoot.rotation.set(0, yaw, 0);
    if (growing) settleGrowthAgainstWalls(rooms, prev, applySinglePose);
    applySurface({ throughWalls: true });
  }

  /**
   * Группа [ ]: ghostRoot.scale по локальной оси (один объект).
   * Yaw на root (alignGroupYawToRoot) → нет shear/ромбов.
   */
  function scaleGroupViewWidth(delta) {
    if (!groupMembers?.length) return;
    const axis = bracketViewAxis(ghostRoot.rotation.y);
    const growing = delta > 0;
    if (!wallPassActive && growing) pushOutOfNearbyWalls();
    const rooms = growing ? [captureAxisRoom(localAxisWorld(axis))] : [];
    const prev = {
      sx: ghostRoot.scale.x,
      sy: ghostRoot.scale.y,
      sz: ghostRoot.scale.z,
    };
    const cur = ghostRoot.scale[axis];
    const sign = Math.sign(cur) || 1;
    ghostRoot.scale[axis] = clampScale(Math.abs(cur) + delta) * sign;
    invalidateLocalFurnBox();
    if (growing) settleGrowthAgainstWalls(rooms, prev, applyGroupPose);
    liftGhostOutOfFloor();
    updateProjections();
    status(`Ширина группы ×${Math.abs(ghostRoot.scale[axis]).toFixed(2)}`);
  }

  function onWheel(_deltaY) {
    // колесо для мебели отключено (в осмотре — зум орбиты)
    return false;
  }

  function onPointerMove(event) {
    updatePointerNdc(event);
    if (!canEditFurniture() || isTourActive()) return false;
    // Фаза aim: ghost за курсором. После Enter — мышь только ракурс.
    if (mode === "place" && ghost && !groupMembers && placeIntent === "insert" && insertPhase === "aim") {
      placeGhostAtPointer();
    }
    return false;
  }

  /**
   * ЛКМ: в aim — первая фиксация (съесть клик);
   * иначе выбор — клик НЕ глотаем, чтобы OrbitControls вращал сцену.
   * @returns {boolean} true = не передавать клик орбите
   */
  function onPointerDown(event) {
    if (!canEditFurniture()) return false;
    if (event.button !== 0) return false;
    updatePointerNdc(event);
    if (mode === "place") {
      // вставка: клик = первая фиксация (как Enter)
      if (!groupMembers && placeIntent === "insert" && insertPhase === "aim" && ghost) {
        placeGhostAtPointer();
        lockInsertToTune();
        return true;
      }
      return false;
    }

    const idx = pickSelectByPointer(event);
    const multi = !!(event.shiftKey || event.ctrlKey || event.metaKey);
    applyPointerSelection(idx, multi);
    // выбор не блокирует орбиту и зум колёсиком
    return false;
  }

  /** Орбиту не блокируем: выбор / правка / aim — можно крутить сцену и зумить. */
  function blocksOrbit() {
    return false;
  }

  /** Оси плана дома в мире (стены ∥ плану, не мировым X/Z). */
  function planWallAxes() {
    const o = planToWorld(0, 0);
    const e = planToWorld(1, 0);
    const n = planToWorld(0, 1);
    _wallAxisA.set(e[0] - o[0], 0, e[1] - o[1]);
    _wallAxisB.set(n[0] - o[0], 0, n[1] - o[1]);
    if (_wallAxisA.lengthSq() < 1e-8) _wallAxisA.set(1, 0, 0);
    else _wallAxisA.normalize();
    if (_wallAxisB.lengthSq() < 1e-8) _wallAxisB.set(0, 0, 1);
    else _wallAxisB.normalize();
  }

  /**
   * Две оси для стрелок: всегда оси плана дома (основные стены),
   * чтобы движение и курс не косило от foot-нормалей.
   */
  function wallMoveAxes() {
    planWallAxes();
  }

  /** Из четырёх направлений ±A/±B выбрать ближе всего к viewDir. */
  function snapDirToWallAxes(viewDir, out = _snapDir) {
    const ax = _wallAxisA.x;
    const az = _wallAxisA.z;
    const bx = _wallAxisB.x;
    const bz = _wallAxisB.z;
    const dots = [
      viewDir.x * ax + viewDir.z * az,
      -(viewDir.x * ax + viewDir.z * az),
      viewDir.x * bx + viewDir.z * bz,
      -(viewDir.x * bx + viewDir.z * bz),
    ];
    let best = 0;
    for (let i = 1; i < 4; i++) {
      if (dots[i] > dots[best]) best = i;
    }
    if (best === 0) out.set(ax, 0, az);
    else if (best === 1) out.set(-ax, 0, -az);
    else if (best === 2) out.set(bx, 0, bz);
    else out.set(-bx, 0, -bz);
    return out;
  }

  function viewMoveIntent() {
    // I/K/J/L от взгляда, шаг только вдоль осей стен (параллель / перпендикуляр).
    cameraFlatAxes();
    wallMoveAxes();
    const move = new THREE.Vector3();
    if (held.ArrowUp) move.add(snapDirToWallAxes(_fwd, _snapDir));
    if (held.ArrowDown) {
      _viewDir.copy(_fwd).negate();
      move.add(snapDirToWallAxes(_viewDir, _snapDir));
    }
    if (held.ArrowLeft) {
      _viewDir.copy(_right).negate();
      move.add(snapDirToWallAxes(_viewDir, _snapDir));
    }
    if (held.ArrowRight) move.add(snapDirToWallAxes(_right, _snapDir));
    move.y = 0;
    if (move.lengthSq() > 1e-8) move.normalize();
    return move;
  }

  function moveGhost(dt) {
    if (mode !== "place") return;
    if (!ghost && !groupMembers) return;
    // Вставка aim — только мышь, без стрелок.
    if (!groupMembers && placeIntent === "insert" && insertPhase === "aim") return;
    const dy = (held.PageUp ? 1 : 0) + (held.PageDown ? -1 : 0);
    const move = viewMoveIntent();

    if (groupMembers) {
      if (move.lengthSq() > 1e-8) {
        resolveMoveAgainstWalls(move, dt);
        alignFloorToNearbyWall(move);
        pushOutOfNearbyWalls();
      }
      if (dy !== 0) {
        ghostRoot.position.y += Math.sign(dy) * LIFT_STEP * dt;
        const found = findNearbyWallHit(furnitureRadiusXZ() + 0.55);
        if (found && Math.abs(found.gap) < 0.55) {
          pushOutOfPlane(found.hit.point, found.hit.normal);
          pullFlushToWall(found.hit.point, found.hit.normal, 0.5);
        }
      }
      ghostRoot.updateMatrixWorld(true);
      clampGhostToFloorAndCeiling();
      updateProjections();
      return;
    }

    // PgUp/PgDn у стены: если ещё на полу — автоприжим без телепорта.
    if (dy !== 0 && mount === "floor") {
      if (!ensureWallMountForLift()) return;
    }

    if (mount === "wall") {
      if (dy !== 0) {
        wallAnchor.y += Math.sign(dy) * LIFT_STEP * dt;
      }
      if (move.lengthSq() > 1e-8) {
        // Любая заметная составляющая «в комнату» — отрыв на пол (не во время прохода).
        const intoRoom = move.dot(wallNormal);
        if (intoRoom > 0.2 && !wallPassActive) {
          detachToFloor();
          ghostRoot.position.x += move.x * STEP * dt;
          ghostRoot.position.z += move.z * STEP * dt;
          applySurface();
          return;
        }
        // скольжение по стене: упор в боковые стены + 3 нажатия / удержание → проход
        // (как resolveMoveAgainstWalls на полу)
        _tangent.copy(move).addScaledVector(wallNormal, -move.dot(wallNormal));
        if (_tangent.lengthSq() > 1e-8) {
          _tangent.normalize();
          const keepY = ghostRoot.position.y;
          resolveMoveAgainstWalls(_tangent, dt);
          ghostRoot.position.y = keepY;
          wallAnchor.copy(ghostRoot.position);
          if (!wallPassActive) keepFlushToWall();
          wallAnchor.copy(ghostRoot.position);
        }
      } else if (!wallPassActive) {
        wallBumpTapArmed = true;
        wallBumpHold = 0;
      }
      // подтянуть плоскость рядом; чужую грань / разворот нормали — игнор
      const probe = wallAnchor.clone().addScaledVector(wallNormal, 0.25);
      const hit = findWallHit(probe, wallNormal.clone().negate(), 0.8);
      if (hit) adoptWallHit(hit);
      // касание стены + упор в пол (через applySurface)
      applySurface();
      return;
    }

    // пол: стрелки с упором; ~0.75с / 3 нажатия — проход 1 м
    if (move.lengthSq() > 1e-8) {
      resolveMoveAgainstWalls(move, dt);
    }
    applySurface();
  }

  // ── LOD мебели: near / mid / far (предметы не прячем целиком) ─────────
  // Вся мебель видна всегда — в том числе через окна. Удешевляем рендер:
  // near — полный PBR + тени; mid/far — Lambert (без normal/PBR-карт),
  // сильнее режем мелкие меши и castShadow. В экскурсии пороги жёстче.
  // Выбранную/редактируемую мебель не трогаем.
  const _lodCamPos = new THREE.Vector3();
  const _lodCenter = new THREE.Vector3();
  const _lodSize = new THREE.Vector3();
  const _lodScale = new THREE.Vector3();
  let _lodClock = 0;
  let _lodLastCamKey = "";

  /** Мировой габарит держателя + радиусы мешей; пересчёт только при сдвиге/повороте/масштабе. */
  function lodEnsureBox(rec) {
    const holder = rec.holder;
    const p = holder.position;
    const s = holder.scale;
    const key = `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)},${holder.rotation.y.toFixed(3)},${s.x.toFixed(3)},${s.y.toFixed(3)},${s.z.toFixed(3)}`;
    if (holder.userData._lodKey === key && holder.userData._lodBox) return holder.userData._lodBox;
    const box = new THREE.Box3().setFromObject(holder);
    if (box.isEmpty()) return null;
    holder.userData._lodBox = box;
    holder.userData._lodKey = key;
    holder.traverse((obj) => {
      if (!obj.isMesh) return;
      if (!obj.geometry.boundingSphere) obj.geometry.computeBoundingSphere();
      const bs = obj.geometry.boundingSphere;
      if (!bs) return;
      obj.getWorldScale(_lodScale);
      obj.userData._lodR = bs.radius * Math.max(Math.abs(_lodScale.x), Math.abs(_lodScale.y), Math.abs(_lodScale.z));
    });
    return box;
  }

  /** Дешёвый lit-материал: цвет + albedo. Не мутируем общий кэш GLB. */
  function lodMakeLambert(src) {
    const list = Array.isArray(src) ? src : [src];
    const out = list.map((m) => {
      if (!m) return m;
      const c = new THREE.MeshLambertMaterial({
        color: m.color?.isColor ? m.color.clone() : new THREE.Color(0x9a9a9a),
        map: m.map || null,
        lightMap: m.lightMap || null,
        transparent: !!m.transparent,
        opacity: m.opacity == null ? 1 : m.opacity,
        side: m.side != null ? m.side : THREE.FrontSide,
        alphaTest: m.alphaTest || 0,
        depthWrite: m.depthWrite !== false,
        fog: m.fog !== false,
        vertexColors: !!m.vertexColors,
      });
      if (m.alphaMap) c.alphaMap = m.alphaMap;
      c.userData._lodCheap = true;
      return c;
    });
    return out.length === 1 ? out[0] : out;
  }

  function lodCaptureFull(obj) {
    if (obj.userData._lodMatFull == null) obj.userData._lodMatFull = obj.material;
    return obj.userData._lodMatFull;
  }

  function lodEnsureCheap(obj) {
    if (obj.userData._lodMatCheap) return obj.userData._lodMatCheap;
    const full = lodCaptureFull(obj);
    obj.userData._lodMatCheap = lodMakeLambert(full);
    return obj.userData._lodMatCheap;
  }

  function lodSetMaterial(obj, next) {
    if (!next || obj.material === next) return;
    obj.material = next;
  }

  /** 0 near · 1 mid · 2 far; гистерезис, чтобы не мигало на границе. */
  function lodPickTier(dist, prev, tour) {
    // Экскурсия чуть раньше mid/far по теням; материалы дешевеют только на far.
    const nearIn = tour ? 6.5 : 10;
    const nearOut = tour ? 5.5 : 8.5;
    const farIn = tour ? 16 : 24;
    const farOut = tour ? 13 : 20;
    if (prev === 2) {
      if (dist < farOut) return dist < nearOut ? 0 : 1;
      return 2;
    }
    if (prev === 1) {
      if (dist < nearOut) return 0;
      if (dist > farIn) return 2;
      return 1;
    }
    if (dist > farIn) return 2;
    if (dist > nearIn) return 1;
    return 0;
  }

  function lodRestoreFull(holder) {
    holder.visible = true;
    holder.userData._lodTier = 0;
    holder.userData._lodFar = false;
    holder.traverse((obj) => {
      if (!obj.isMesh || obj.userData._furnMatBak != null) return;
      obj.visible = true;
      obj.castShadow = true;
      if (obj.userData._lodMatFull != null) lodSetMaterial(obj, obj.userData._lodMatFull);
    });
  }

  function updateFurnitureLod(dt) {
    if (!camera || !records.length) return;
    _lodClock += dt;
    camera.getWorldPosition(_lodCamPos);
    const camKey = `${_lodCamPos.x.toFixed(1)},${_lodCamPos.y.toFixed(1)},${_lodCamPos.z.toFixed(1)}`;
    const camMoved = camKey !== _lodLastCamKey;
    const tour = typeof isTourActive === "function" && isTourActive();
    if (!camMoved && _lodClock < 2) return;
    // в туре реже: полный traverse всех holders на ходу дорогой
    if (_lodClock < (tour ? 0.28 : 0.12)) return;
    _lodClock = 0;
    _lodLastCamKey = camKey;

    for (const rec of records) {
      const holder = rec.holder;
      if (!holder || holder.parent !== placed) continue;
      // До первого показа (пакетный reveal после загрузки) держатель не трогаем.
      if (!holder.visible && !holder.userData._lodManaged) continue;
      holder.userData._lodManaged = true;
      holder.visible = true; // предметы целиком не прячем никогда
      if (editingRec === rec || selectedUids.has(rec.data?.uid)
        || (groupMembers && groupMembers.some((m) => m.rec === rec))) {
        lodRestoreFull(holder);
        continue;
      }
      const box = lodEnsureBox(rec);
      if (!box) continue;
      box.getCenter(_lodCenter);
      box.getSize(_lodSize);
      const radius = _lodSize.length() / 2;
      const dist = Math.max(0, _lodCamPos.distanceTo(_lodCenter) - radius);

      const prev = holder.userData._lodTier | 0;
      // Вне экскурсии — только mid/far по теням и мелким мешам, материалы полные.
      const tier = tour ? lodPickTier(dist, prev, true) : (dist > 22 ? 2 : dist > 12 ? 1 : 0);
      holder.userData._lodTier = tier;
      holder.userData._lodFar = tier === 2;

      let hideBelow;
      let castMinR;
      if (tier === 0) {
        hideBelow = Math.min(0.035, dist * 0.0005);
        castMinR = 0.032;
      } else if (tier === 1) {
        hideBelow = Math.min(0.11, 0.04 + dist * 0.0035);
        castMinR = tour ? 0.22 : 0.12;
      } else {
        hideBelow = Math.min(0.22, 0.07 + dist * 0.006);
        castMinR = Infinity; // far — без castShadow
      }

      holder.traverse((obj) => {
        if (!obj.isMesh || obj.userData._furnMatBak != null) return;
        const r = obj.userData._lodR;
        obj.visible = !(r != null && r < hideBelow);
        const castHere = Number.isFinite(castMinR) && (r == null || r >= castMinR);
        if (obj.castShadow !== castHere) obj.castShadow = castHere;
        // receiveShadow не гасим: иначе mid/far «лысеют» на полу/соседях.

        // Материалы не подменяем ни в осмотре, ни в туре: Lambert на ходу
        // компилирует шейдеры → явные просадки FPS. Только cast/мелочь.
        if (obj.userData._lodMatFull != null) lodSetMaterial(obj, obj.userData._lodMatFull);
        else lodCaptureFull(obj);
      });
    }
  }

  function tick(dt = 0.016) {
    updateFurnitureLod(dt);
    tickTvCartoon(dt);
    tickMonitorCartoon(dt);
    if (!canEditFurniture()) {
      if (ghostRoot.visible) clearGhost();
      if (selectedUids.size) exitSelectMode();
      setHint(isTourActive() ? HINT_IDLE_TOUR : "", isTourActive() ? "idle" : "off");
      return;
    }
    publishHint();
    if (mode === "place" && (ghost || groupMembers)) {
      marchTime.value = (marchTime.value + Math.min(0.05, Math.max(0, dt)) * 0.42) % 1;
      moveGhost(Math.min(0.05, Math.max(0, dt)));
    }
  }

  /** Запасной список групп, если в каталоге ещё нет явного blockWalk. */
  const BLOCK_WALK_GROUPS = new Set(["W", "G", "H", "L"]);
  /** Раскладка с сервера — пятна для маски до готовности GLB/holder. */
  let layoutItemsCache = [];

  function furnitureBlocksWalk(recOrId, data) {
    const id = typeof recOrId === "string"
      ? recOrId
      : (recOrId?.data?.id || recOrId?.itemId || data?.id || "");
    const item = catalogById.get(id);
    if (item && Object.prototype.hasOwnProperty.call(item, "blockWalk")) {
      return !!item.blockWalk;
    }
    const g = item?.group || (typeof id === "string" && id.length ? id[0] : "");
    return BLOCK_WALK_GROUPS.has(g);
  }

  /** Каталог: сменить непроходимость и сбросить кэш пятна на holder. */
  function setItemBlockWalk(id, blockWalk) {
    const item = catalogById.get(id);
    if (!item) return false;
    if (blockWalk) item.blockWalk = true;
    else delete item.blockWalk;
    for (const rec of records) {
      if ((rec.data?.id || rec.itemId) !== id) continue;
      if (rec.holder) delete rec.holder.userData.furnWalk;
    }
    return true;
  }

  /**
   * Пятно по cmW/cmD × scale и world-матрице holder.
   * Без обхода вершин GLB — иначе после «Расставляем» главный поток мертво виснет.
   * PAD наружу небольшой: дверки внутри; стык зеркальных шкафов не должен
   * раздуваться в «упор» (клинил скольжение). Щели режет tour soft/GAP.
   * cmW — базовый габарит (fitted), sx/sz — инстанс. Если в layout cmW уже
   * ≈ fitted×sx (битое сохранение), не умножаем второй раз — иначе фантомный упор.
   */
  function dataWalkPoly(data, holder) {
    const PAD = 0.01;
    const sx = Math.abs(data.sx || 1);
    const sz = Math.abs(data.sz || 1);
    let baseW = data.cmW || 0.8;
    let baseD = data.cmD || 0.8;
    const fitted = metaEntry(data.id)?.fittedM;
    if (fitted?.w > 0.05 && fitted?.d > 0.05) {
      // раздут относительно bake: берём fitted
      if (baseW > fitted.w * 1.35) baseW = fitted.w;
      if (baseD > fitted.d * 1.35) baseD = fitted.d;
      // уже записан мир (fitted×sx): не множить sx ещё раз
      if (sx > 1.05 && baseW > fitted.w * sx * 0.88) baseW = fitted.w;
      if (sz > 1.05 && baseD > fitted.d * sz * 0.88) baseD = fitted.d;
    }
    const w = Math.max(0.25, baseW * sx + 2 * PAD);
    const d = Math.max(0.25, baseD * sz + 2 * PAD);
    const hw = w * 0.5;
    const hd = d * 0.5;
    holder.updateWorldMatrix(true, false);
    const e = holder.matrixWorld.elements;
    const cx = e[12];
    const cz = e[14];
    const yaw = Math.atan2(e[8], e[10]);
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const corners = [
      [-hw, -hd],
      [hw, -hd],
      [hw, hd],
      [-hw, hd],
    ].map(([lx, lz]) => [
      cx + lx * c + lz * s,
      cz - lx * s + lz * c,
    ]);
    let minEdge = Infinity;
    let maxEdge = 0;
    for (let i = 0; i < 4; i++) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < minEdge) minEdge = len;
      if (len > maxEdge) maxEdge = len;
    }
    corners.minEdge = minEdge;
    corners.maxEdge = maxEdge;
    corners.kind = "furn-wall";
    return corners;
  }

  function ensureHolderWalkPoly(rec) {
    const data = rec?.data;
    const holder = rec?.holder;
    // wall:true — навесные (проход под ними).
    if (!data || !holder || data.wall) {
      if (holder) delete holder.userData.furnWalk;
      return null;
    }
    if (!furnitureBlocksWalk(rec, data)) {
      delete holder.userData.furnWalk;
      return null;
    }
    const poly = dataWalkPoly(data, holder);
    if (poly) holder.userData.furnWalk = poly;
    else delete holder.userData.furnWalk;
    return poly;
  }

  /**
   * Пятно W/G/H/L из записи раскладки (plan x/y/yaw + cm), без holder/GLB.
   * Нужно для nav-mask сразу при старте тура, пока модели ещё грузятся.
   */
  function walkPolyFromLayoutData(data) {
    if (!data || data.wall) return null;
    if (!furnitureBlocksWalk(data.id, data)) return null;
    if (!Number.isFinite(data.x) || !Number.isFinite(data.y)) return null;
    const PAD = 0.01;
    const sx = Math.abs(data.sx || 1);
    const sz = Math.abs(data.sz || 1);
    let baseW = data.cmW || 0.8;
    let baseD = data.cmD || 0.8;
    const fitted = metaEntry(data.id)?.fittedM;
    if (fitted?.w > 0.05 && fitted?.d > 0.05) {
      if (baseW > fitted.w * 1.35) baseW = fitted.w;
      if (baseD > fitted.d * 1.35) baseD = fitted.d;
      if (sx > 1.05 && baseW > fitted.w * sx * 0.88) baseW = fitted.w;
      if (sz > 1.05 && baseD > fitted.d * sz * 0.88) baseD = fitted.d;
    }
    const w = Math.max(0.25, baseW * sx + 2 * PAD);
    const d = Math.max(0.25, baseD * sz + 2 * PAD);
    const hw = w * 0.5;
    const hd = d * 0.5;
    const [cx, cz] = planToWorld(data.x, data.y);
    const yaw = data.yaw || 0;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const corners = [
      [-hw, -hd],
      [hw, -hd],
      [hw, hd],
      [-hw, hd],
    ].map(([lx, lz]) => [
      cx + lx * c + lz * s,
      cz - lx * s + lz * c,
    ]);
    let minEdge = Infinity;
    let maxEdge = 0;
    for (let i = 0; i < 4; i++) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < minEdge) minEdge = len;
      if (len > maxEdge) maxEdge = len;
    }
    corners.minEdge = minEdge;
    corners.maxEdge = maxEdge;
    corners.kind = "furn-wall";
    corners.fromLayout = true;
    return corners;
  }

  function pointInFurnPoly(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0];
      const yi = poly[i][1];
      const xj = poly[j][0];
      const yj = poly[j][1];
      if (((yi > py) !== (yj > py))
        && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi)) {
        inside = !inside;
      }
    }
    return inside;
  }

  /** Два шкафа налазят / почти стык и смотрят в одну сторону — один объём. */
  function furnPolysShouldMerge(a, b) {
    if (!a?.length || !b?.length) return false;
    let overlap = false;
    for (const [x, y] of a) {
      if (pointInFurnPoly(x, y, b)) { overlap = true; break; }
    }
    if (!overlap) {
      for (const [x, y] of b) {
        if (pointInFurnPoly(x, y, a)) { overlap = true; break; }
      }
    }
    // центры
    let acx = 0;
    let acy = 0;
    let bcx = 0;
    let bcy = 0;
    for (const [x, y] of a) { acx += x; acy += y; }
    for (const [x, y] of b) { bcx += x; bcy += y; }
    acx /= a.length;
    acy /= a.length;
    bcx /= b.length;
    bcy /= b.length;
    const dist = Math.hypot(bcx - acx, bcy - acy);
    const near = dist < ((a.maxEdge || 1) + (b.maxEdge || 1)) * 0.55 + 0.12;
    if (!overlap && !near) return false;
    // длинные рёбра соосны (один ряд)
    const longDir = (poly) => {
      let best = 0;
      let tx = 1;
      let ty = 0;
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i];
        const q = poly[(i + 1) % poly.length];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (len > best) {
          best = len;
          tx = (q[0] - p[0]) / (len || 1);
          ty = (q[1] - p[1]) / (len || 1);
        }
      }
      return [tx, ty];
    };
    const [ax, ay] = longDir(a);
    const [bx, by] = longDir(b);
    if (Math.abs(ax * bx + ay * by) > 0.85) return true;
    // почти квадрат (кухня 0.6×0.7): longDir скачет между осями — ряд по
    // вектору центров, если у обоих есть ребро вдоль него
    const nearSquare = (p) => (p.maxEdge || 1) <= (p.minEdge || 1) * 1.4 + 0.05;
    if (!(nearSquare(a) || nearSquare(b)) || dist < 1e-6) return false;
    const ux = (bcx - acx) / dist;
    const uy = (bcy - acy) / dist;
    const hasEdgeAlong = (poly) => {
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i];
        const q = poly[(i + 1) % poly.length];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (len < 0.35) continue;
        const tx = (q[0] - p[0]) / len;
        const ty = (q[1] - p[1]) / len;
        if (Math.abs(tx * ux + ty * uy) > 0.85) return true;
      }
      return false;
    };
    return hasEdgeAlong(a) && hasEdgeAlong(b);
  }

  function unionFurnCluster(cluster) {
    // локальные оси по самому длинному ребру кластера
    let tx = 1;
    let ty = 0;
    let best = 0;
    for (const poly of cluster) {
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i];
        const q = poly[(i + 1) % poly.length];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (len > best) {
          best = len;
          tx = (q[0] - p[0]) / (len || 1);
          ty = (q[1] - p[1]) / (len || 1);
        }
      }
    }
    const nx = -ty;
    const ny = tx;
    let minT = Infinity;
    let maxT = -Infinity;
    let minN = Infinity;
    let maxN = -Infinity;
    let ox = cluster[0][0][0];
    let oy = cluster[0][0][1];
    for (const poly of cluster) {
      for (const [x, y] of poly) {
        const t = (x - ox) * tx + (y - oy) * ty;
        const n = (x - ox) * nx + (y - oy) * ny;
        if (t < minT) minT = t;
        if (t > maxT) maxT = t;
        if (n < minN) minN = n;
        if (n > maxN) maxN = n;
      }
    }
    const corners = [
      [ox + tx * minT + nx * minN, oy + ty * minT + ny * minN],
      [ox + tx * maxT + nx * minN, oy + ty * maxT + ny * minN],
      [ox + tx * maxT + nx * maxN, oy + ty * maxT + ny * maxN],
      [ox + tx * minT + nx * maxN, oy + ty * minT + ny * maxN],
    ];
    const w = maxT - minT;
    const d = maxN - minN;
    corners.minEdge = Math.min(w, d);
    corners.maxEdge = Math.max(w, d);
    corners.kind = "furn-wall";
    corners.merged = true;
    return corners;
  }

  /** Пятна непроходимой мебели (W/G/H/L). Пересекающиеся в ряду — один объём. */
  function collectWalkPolys() {
    // База — JSON раскладка (маска = стены + W/G/H/L сразу, не ждать GLB).
    // Holder с world-матрицей перекрывает ту же uid, когда модель уже на сцене.
    const byKey = new Map();
    for (const data of layoutItemsCache) {
      const poly = walkPolyFromLayoutData(data);
      if (!poly) continue;
      byKey.set(data.uid || `${data.id}:${data.x}:${data.y}`, poly);
    }
    for (const rec of records) {
      const poly = ensureHolderWalkPoly(rec);
      if (!poly) continue;
      const data = rec.data;
      byKey.set(data?.uid || `${data?.id}:${data?.x}:${data?.y}`, poly);
    }
    const raw = [...byKey.values()];
    // Стены: шкафы по разные стороны стены не сливаем, иначе общий
    // прямоугольник кластера перекрывает стену вместе с дверным проёмом.
    let walls = [];
    try { walls = getWallObstacles() || []; } catch { walls = []; }
    const centroidOf = (poly) => {
      let cx = 0;
      let cy = 0;
      for (const [x, y] of poly) { cx += x; cy += y; }
      return [cx / (poly.length || 1), cy / (poly.length || 1)];
    };
    const segIntersects = (ax, ay, bx, by, cx, cy, dx, dy) => {
      const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
      const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
      const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
      return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
    };
    const segCrossesPoly = (ax, ay, bx, by, poly) => {
      if (pointInFurnPoly(ax, ay, poly) || pointInFurnPoly(bx, by, poly)) return true;
      for (let i = 0; i < poly.length; i++) {
        const [cx, cy] = poly[i];
        const [dx, dy] = poly[(i + 1) % poly.length];
        if (segIntersects(ax, ay, bx, by, cx, cy, dx, dy)) return true;
      }
      return false;
    };
    const segCrossesWall = (ax, ay, bx, by) => {
      for (const w of walls) {
        if (w?.length >= 3 && segCrossesPoly(ax, ay, bx, by, w)) return true;
      }
      return false;
    };
    const polyCrossesWall = (poly) => {
      // чуть сжатый контур: мебель вплотную к стене — касание, не пересечение
      const [ccx, ccy] = centroidOf(poly);
      const shrunk = poly.map(([x, y]) => {
        const vx = ccx - x;
        const vy = ccy - y;
        const l = Math.hypot(vx, vy) || 1;
        const k = Math.min(0.04, l * 0.25);
        return [x + vx / l * k, y + vy / l * k];
      });
      for (const w of walls) {
        if (!w?.length) continue;
        for (const [x, y] of w) {
          if (pointInFurnPoly(x, y, shrunk)) return true;
        }
        for (const [x, y] of shrunk) {
          if (pointInFurnPoly(x, y, w)) return true;
        }
        for (let i = 0; i < shrunk.length; i++) {
          const [ax, ay] = shrunk[i];
          const [bx, by] = shrunk[(i + 1) % shrunk.length];
          if (segCrossesPoly(ax, ay, bx, by, w)) return true;
        }
      }
      return false;
    };
    // Дверные проёмы: зазоры между соосными стенами. Общий прямоугольник
    // кластера не должен перекрывать проём и полосу перед ним — иначе
    // шкафы по обе стороны двери «запечатывают» её одним пятном.
    const doorZones = [];
    {
      const infos = [];
      for (const w of walls) {
        if (!w || w.length < 3) continue;
        const [cx, cy] = centroidOf(w);
        let best = 0;
        let tx = 1;
        let ty = 0;
        for (let i = 0; i < w.length; i++) {
          const p = w[i];
          const q = w[(i + 1) % w.length];
          const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (len > best) {
            best = len;
            tx = (q[0] - p[0]) / (len || 1);
            ty = (q[1] - p[1]) / (len || 1);
          }
        }
        let halfT = 0;
        let halfN = 0;
        for (const [x, y] of w) {
          const t = Math.abs((x - cx) * tx + (y - cy) * ty);
          const n = Math.abs((x - cx) * -ty + (y - cy) * tx);
          if (t > halfT) halfT = t;
          if (n > halfN) halfN = n;
        }
        if (best >= 0.3) infos.push({ cx, cy, tx, ty, halfT, halfN });
      }
      const FRONT = 0.55;
      for (let i = 0; i < infos.length; i++) {
        for (let j = i + 1; j < infos.length; j++) {
          const A = infos[i];
          const B = infos[j];
          if (Math.abs(A.tx * B.tx + A.ty * B.ty) < 0.98) continue;
          const dx = B.cx - A.cx;
          const dy = B.cy - A.cy;
          const offN = dx * -A.ty + dy * A.tx;
          if (Math.abs(offN) > 0.08) continue;
          const tB = dx * A.tx + dy * A.ty;
          const ivA = [-A.halfT, A.halfT];
          const ivB = [tB - B.halfT, tB + B.halfT];
          const first = ivA[0] <= ivB[0] ? ivA : ivB;
          const second = first === ivA ? ivB : ivA;
          const gap = second[0] - first[1];
          if (gap <= 0.35 || gap >= 3.0) continue;
          // между стенами не должно быть третьей (иначе это не проём пары)
          let blocked = false;
          for (const K of infos) {
            if (K === A || K === B) continue;
            if (Math.abs(K.tx * A.tx + K.ty * A.ty) < 0.98) continue;
            const kx = K.cx - A.cx;
            const ky = K.cy - A.cy;
            if (Math.abs(kx * -A.ty + ky * A.tx) > 0.08) continue;
            const tK = kx * A.tx + ky * A.ty;
            if (tK - K.halfT > first[1] + 0.05 && tK + K.halfT < second[0] - 0.05) {
              blocked = true;
              break;
            }
          }
          if (blocked) continue;
          const gapMid = (first[1] + second[0]) / 2;
          const halfThick = Math.max(A.halfN, B.halfN) + FRONT;
          const mx = A.cx + A.tx * gapMid + -A.ty * (offN / 2);
          const my = A.cy + A.ty * gapMid + A.tx * (offN / 2);
          const hg = gap / 2;
          doorZones.push([
            [mx + A.tx * -hg + -A.ty * -halfThick, my + A.ty * -hg + A.tx * -halfThick],
            [mx + A.tx * hg + -A.ty * -halfThick, my + A.ty * hg + A.tx * -halfThick],
            [mx + A.tx * hg + -A.ty * halfThick, my + A.ty * hg + A.tx * halfThick],
            [mx + A.tx * -hg + -A.ty * halfThick, my + A.ty * -hg + A.tx * halfThick],
          ]);
        }
      }
    }
    const polysOverlap = (a, b) => {
      for (const [x, y] of a) if (pointInFurnPoly(x, y, b)) return true;
      for (const [x, y] of b) if (pointInFurnPoly(x, y, a)) return true;
      for (let i = 0; i < a.length; i++) {
        const [ax, ay] = a[i];
        const [bx, by] = a[(i + 1) % a.length];
        if (segCrossesPoly(ax, ay, bx, by, b)) return true;
      }
      return false;
    };
    const unionBlocksDoor = (union) => {
      if (!doorZones.length) return false;
      const [ccx, ccy] = centroidOf(union);
      const shrunk = union.map(([x, y]) => {
        const vx = ccx - x;
        const vy = ccy - y;
        const l = Math.hypot(vx, vy) || 1;
        const k = Math.min(0.03, l * 0.25);
        return [x + vx / l * k, y + vy / l * k];
      });
      return doorZones.some((z) => polysOverlap(shrunk, z));
    };
    const used = new Set();
    const out = [];
    for (let i = 0; i < raw.length; i++) {
      if (used.has(i)) continue;
      const cluster = [raw[i]];
      used.add(i);
      let grew = true;
      while (grew) {
        grew = false;
        for (let j = 0; j < raw.length; j++) {
          if (used.has(j)) continue;
          const cand = raw[j];
          const [jx, jy] = centroidOf(cand);
          const mergeOk = cluster.some((c) => {
            if (!furnPolysShouldMerge(c, cand)) return false;
            const [cx, cy] = centroidOf(c);
            return !segCrossesWall(cx, cy, jx, jy);
          });
          if (mergeOk) {
            cluster.push(cand);
            used.add(j);
            grew = true;
          }
        }
      }
      if (cluster.length === 1) {
        out.push(cluster[0]);
      } else {
        const union = unionFurnCluster(cluster);
        // Дверь/подход — не запечатывать общим пятном.
        // Ряд у стены: каждый шкаф уже касается стены, union тоже — это норма,
        // иначе остаются отдельные квадраты и экскурсия прыгает по швам.
        // Режем только если union врезался в стену сильнее, чем части.
        if (unionBlocksDoor(union)) out.push(...cluster);
        else if (polyCrossesWall(union)
          && !cluster.every((p) => polyCrossesWall(p))) out.push(...cluster);
        else out.push(union);
      }
    }
    return out;
  }

  function onTourStart() {
    clearGhost();
    exitSelectMode();
    setHint(HINT_IDLE_TOUR, "idle");
  }

  function onTourStop() {
    clearGhost();
    exitSelectMode();
    if (canEditFurniture()) publishHint();
    else setHint("", "off");
  }

  async function onVariantChange() {
    await loadVariant();
  }

  // Ранний прогрев пакета (параллельно со стартом дома) — иначе первая расстановка ждёт ~40 МБ.
  ensureFurnPack().catch(() => {});

  return {
    setCatalog,
    warmEntireCatalog,
    /** Общий воркерный кэш моделей — для превью каталога (без повторного разбора на главном потоке). */
    loadModelShared: (file, itemId) =>
      loadModel(file, itemId || null, { yieldBeforeClone: false, preview: true }),
    beginPlace,
    /** Совместимость: раньше откладывал прогрев при вводе — теперь no-op. */
    noteControlActivity,
    tick,
    onKey,
    onWheel,
    onPointerDown,
    onTourStart,
    onTourStop,
    onVariantChange,
    collectWalkPolys,
    setItemBlockWalk,
    loadVariant,
    isPlacing: () => mode === "place",
    blocksOrbit,
    isDeleting: () => false,
    isEditing: () => mode === "place" && (placeIntent === "edit" || !!editingRec || !!groupMembers),
    isCopying: () => mode === "place" && placeIntent === "copy",
    hasSelection: () => selectedUids.size > 0,
    mode: () => mode,
    onPointerMove,
    hints: {
      idle: HINT_IDLE_TOUR,
      idleView: HINT_IDLE_VIEW,
      place: HINT_PLACE_TOUR,
      placeAim: HINT_PLACE_AIM,
      placeView: HINT_PLACE_VIEW,
      delete: HINT_DELETE_TOUR,
      deleteView: HINT_DELETE_VIEW,
      edit: HINT_EDIT_TOUR,
      editView: HINT_EDIT_VIEW,
      copy: HINT_COPY_TOUR,
      copyView: HINT_COPY_VIEW,
    },
  };
}
