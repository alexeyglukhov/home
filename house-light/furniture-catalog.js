import * as THREE from "three";
import { GLTFLoader } from "./vendor/GLTFLoader.js";
import { MeshoptDecoder } from "./vendor/meshopt_decoder.module.js";
import { prepareCarModel, isCarCatalogId } from "./car-prepare.js?v=7";
import { prepareMirrorFurniture, needsMirrorPrep, ensureMirrorEnvMap } from "./furniture-mirror-prep.js?v=2";
import { prepareTvModel, isTvCatalogId, tickTvCartoon } from "./tv-cartoon.js?v=8";
import {
  prepareMonitorModel,
  isMonitorCatalogId,
  tickMonitorCartoon,
} from "./monitor-cartoon.js?v=7";

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
const SPIN = 0.42;
const VIEW_KEY = "house-light-catalog-views";
const VIEW_TARGET = new THREE.Vector3(0, 0.5, 0);
const VIEW_RADIUS = 3.55;
const PHI_MIN = 0.28;
const PHI_MAX = Math.PI * 0.49;
const PHI_DEFAULT = 0.98;
const THETA_DEFAULT = 0.75;
const LOAD_CONCURRENCY = 1; // одна модель за раз — без фриза главного потока
const RENDER_BUDGET = 2; // сколько превью крутить за кадр
const modelCache = new Map(); // file -> Promise<THREE.Object3D>

function idle(cb, timeout = 800) {
  if (typeof requestIdleCallback === "function") {
    return requestIdleCallback(cb, { timeout });
  }
  return setTimeout(cb, 48);
}

export function mountFurnitureCatalog(hooks = {}) {
  const openButton = document.getElementById("furniture-catalog-btn");
  const root = document.getElementById("furniture-catalog");
  const filters = document.getElementById("furniture-catalog-filters");
  const grid = document.getElementById("furniture-catalog-grid");
  const search = document.getElementById("furniture-catalog-search");
  const status = document.getElementById("furniture-catalog-status");
  if (!openButton || !root || !filters || !grid) {
    return { setOnPick() {}, getItems: () => [], setOnReady() {}, setOpen() {}, isOpen: () => false, toggle() {} };
  }
  let onPick = hooks.onPick || null;
  const loadModelScene = hooks.loadModelScene || null;
  let onReady = hooks.onReady || null;
  let onOpenChange = hooks.onOpenChange || null;
  let onBlockWalkChange = hooks.onBlockWalkChange || null;
  let itemsRef = [];
  const CATALOG_API = "/api/furniture-catalog";

  const PREVIEW_W = 400;
  const PREVIEW_H = 280;
  /** Только общий renderer сцены — второй WebGLContext на телефоне даёт context loss + block. */
  let renderer = null;
  let previewRT = null;
  let previewPixels = null;
  let previewImageData = null;
  let stage = null;
  let camera = null;
  const _prevClear = new THREE.Color();

  function ensureRenderer() {
    if (stage) return !!renderer;
    renderer = hooks.sharedRenderer || null;
    if (!renderer) return false;
    previewRT = new THREE.WebGLRenderTarget(PREVIEW_W, PREVIEW_H, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      depthBuffer: true,
      stencilBuffer: false,
    });
    previewPixels = new Uint8Array(PREVIEW_W * PREVIEW_H * 4);
    stage = new THREE.Scene();
    if (!(typeof window !== "undefined" && window.__houseIsLite)) {
      ensureMirrorEnvMap(renderer);
    }
    stage.add(new THREE.HemisphereLight(0xfff6ea, 0x9aa3aa, 1.15));
    const key = new THREE.DirectionalLight(0xfffaf2, 1.7);
    key.position.set(2.4, 3.6, 2.1);
    stage.add(key);
    const fill = new THREE.DirectionalLight(0xd7e6f6, 0.55);
    fill.position.set(-2.2, 1.4, -1.2);
    stage.add(fill);
    camera = new THREE.PerspectiveCamera(32, PREVIEW_W / PREVIEW_H, 0.02, 40);
    camera.position.set(
      VIEW_TARGET.x + VIEW_RADIUS * Math.sin(PHI_DEFAULT) * Math.sin(THETA_DEFAULT),
      VIEW_TARGET.y + VIEW_RADIUS * Math.cos(PHI_DEFAULT),
      VIEW_TARGET.z + VIEW_RADIUS * Math.sin(PHI_DEFAULT) * Math.cos(THETA_DEFAULT),
    );
    camera.lookAt(VIEW_TARGET);
    window.addEventListener("pagehide", () => {
      running = false;
      warmStop = true;
    });
    return true;
  }

  function blitPreview(entry) {
    renderer.readRenderTargetPixels(previewRT, 0, 0, PREVIEW_W, PREVIEW_H, previewPixels);
    if (!previewImageData || previewImageData.width !== PREVIEW_W) {
      previewImageData = entry.ctx.createImageData(PREVIEW_W, PREVIEW_H);
    }
    const dst = previewImageData.data;
    const row = PREVIEW_W * 4;
    for (let y = 0; y < PREVIEW_H; y++) {
      const src = (PREVIEW_H - 1 - y) * row;
      dst.set(previewPixels.subarray(src, src + row), y * row);
    }
    entry.ctx.putImageData(previewImageData, 0, 0);
  }

  const cards = [];
  let catalog = null;
  let activeGroup = "all";
  let query = "";
  let open = false;
  let running = false;
  let last = 0;
  const queue = [];
  let loading = 0;
  let warmIndex = 0;
  let warmStop = false;
  let warmScheduled = false;
  let spinCursor = 0;
  let readyCount = 0;
  let orbitDrag = null;
  const entryByCanvas = new WeakMap();
  const catalogViews = loadCatalogViews();
  const _axisX = new THREE.Vector3();
  const _axisY = new THREE.Vector3();

  function clampPhi(phi) {
    return Math.min(PHI_MAX, Math.max(PHI_MIN, phi));
  }

  function loadCatalogViews() {
    const map = new Map();
    try {
      const raw = localStorage.getItem(VIEW_KEY);
      if (!raw) return map;
      const data = JSON.parse(raw);
      if (!data || typeof data !== "object" || Number.isFinite(data.theta)) return map;
      for (const [id, view] of Object.entries(data)) {
        if (!view || !Number.isFinite(view.theta) || !Number.isFinite(view.phi)) continue;
        map.set(id, view);
      }
    } catch {
      /* нет сохранённых ракурсов */
    }
    return map;
  }

  function rememberEntryView(entry) {
    catalogViews.set(entry.item.id, {
      theta: entry.theta,
      phi: entry.phi,
      tx: entry.target.x,
      ty: entry.target.y,
      tz: entry.target.z,
    });
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(Object.fromEntries(catalogViews)));
    } catch {
      /* приватный режим */
    }
  }

  function viewForItem(item) {
    const saved = catalogViews.get(item.id);
    const target = new THREE.Vector3(
      Number.isFinite(saved?.tx) ? saved.tx : VIEW_TARGET.x,
      Number.isFinite(saved?.ty) ? saved.ty : VIEW_TARGET.y,
      Number.isFinite(saved?.tz) ? saved.tz : VIEW_TARGET.z,
    );
    return {
      theta: Number.isFinite(saved?.theta) ? saved.theta : THETA_DEFAULT,
      phi: clampPhi(Number.isFinite(saved?.phi) ? saved.phi : PHI_DEFAULT),
      target,
    };
  }

  /** Камера одной карточки: орбита вокруг её цели. */
  function placeEntryCamera(entry) {
    if (!camera) return;
    const sinPhi = Math.sin(entry.phi);
    const target = entry.target;
    camera.position.set(
      target.x + VIEW_RADIUS * sinPhi * Math.sin(entry.theta),
      target.y + VIEW_RADIUS * Math.cos(entry.phi),
      target.z + VIEW_RADIUS * sinPhi * Math.cos(entry.theta),
    );
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
  }

  /** Сдвиг правой кнопкой, как pan у дома: сцена едет за курсором в плоскости экрана. */
  function panEntry(entry, dx, dy, height) {
    placeEntryCamera(entry);
    const dist = camera.position.distanceTo(entry.target) * Math.tan((camera.fov / 2) * Math.PI / 180);
    const h = height || 148;
    const left = (2 * dx * dist) / h;
    const up = (2 * dy * dist) / h;
    _axisX.setFromMatrixColumn(camera.matrixWorld, 0);
    _axisY.setFromMatrixColumn(camera.matrixWorld, 1);
    entry.target.addScaledVector(_axisX, -left);
    entry.target.addScaledVector(_axisY, up);
    placeEntryCamera(entry);
  }

  function onPreviewPointerDown(event) {
    if (event.button !== 0 && event.button !== 2) return;
    const canvas = event.currentTarget;
    const entry = entryByCanvas.get(canvas);
    if (!entry) return;
    orbitDrag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      canvas,
      entry,
      mode: event.button === 2 ? "pan" : "rotate",
    };
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  }

  function onPreviewPointerMove(event) {
    if (!orbitDrag || event.pointerId !== orbitDrag.id) return;
    const dx = event.clientX - orbitDrag.x;
    const dy = event.clientY - orbitDrag.y;
    if (dx * dx + dy * dy > 16) orbitDrag.moved = true;
    const h = orbitDrag.canvas.clientHeight || 148;
    const entry = orbitDrag.entry;
    if (orbitDrag.mode === "pan") panEntry(entry, dx, dy, h);
    else {
      entry.theta -= (2 * Math.PI * dx) / h;
      entry.phi = clampPhi(entry.phi - (2 * Math.PI * dy) / h);
      placeEntryCamera(entry);
    }
    orbitDrag.x = event.clientX;
    orbitDrag.y = event.clientY;
    event.preventDefault();
  }

  function onPreviewPointerUp(event) {
    if (!orbitDrag || event.pointerId !== orbitDrag.id) return;
    if (orbitDrag.moved) {
      orbitDrag.entry.suppressPickUntil = performance.now() + 450;
      rememberEntryView(orbitDrag.entry);
    }
    orbitDrag = null;
  }

  function onPreviewClick(event) {
    const entry = entryByCanvas.get(event.currentTarget);
    if (!entry || performance.now() > (entry.suppressPickUntil || 0)) return;
    event.preventDefault();
    event.stopPropagation();
  }

  function onPreviewContextMenu(event) {
    event.preventDefault();
    event.stopPropagation();
  }

  function fileUrl(file) {
    const u = new URL("./furniture/" + file, import.meta.url);
    u.searchParams.set("v", "16");
    return u.href;
  }

  function sizeLabel(cm) {
    if (!cm || cm.length < 3) return "";
    return `${cm[0]}×${cm[1]}×${cm[2]} см`;
  }

  function paintPlaceholder(entry, label = "…") {
    const { ctx, canvas } = entry;
    ctx.fillStyle = "#e7e0d2";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#8a8070";
    ctx.font = "28px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, canvas.width / 2, canvas.height / 2);
  }

  function loadScene(file, itemId = "") {
    // Общий путь: разбор в воркерах и кэш расстановки. Иначе каталог разбирал
    // каждый GLB второй раз синхронно на главном потоке (meshopt + GLTFLoader)
    // и вешал UI на всё время «прогрева» превью.
    if (loadModelScene) return Promise.resolve(loadModelScene(file, itemId));
    const hit = modelCache.get(file);
    const after = (scene) => {
      const clone = scene.clone(true);
      if (isCarCatalogId(itemId) || /Y01|Y02|geely|coolray|mazda/i.test(file + itemId)) {
        prepareCarModel(clone, itemId || file);
      }
      if (isTvCatalogId(itemId) || /E0[123]|flat-screen-tv/i.test(file + itemId)) {
        prepareTvModel(clone, itemId || file);
      }
      if (
        isMonitorCatalogId(itemId) ||
        /F1[012]|laptop|monitor|27-inch|24-inch|15-6-inch/i.test(file + itemId)
      ) {
        prepareMonitorModel(clone, itemId || file, { preview: true });
      }
      if (needsMirrorPrep(itemId || file)) prepareMirrorFurniture(clone, renderer);
      return clone;
    };
    if (hit) return hit.then(after);
    const job = new Promise((resolve, reject) => {
      loader.load(fileUrl(file), (gltf) => resolve(gltf.scene), undefined, reject);
    });
    modelCache.set(file, job);
    return job.then(after);
  }

  /** Карточка в фильтре группы: поле group или префикс id (H04 → H). */
  function itemInGroup(item, groupId) {
    if (!groupId || groupId === "all") return true;
    const g = String(item.group || "").trim();
    if (g === groupId) return true;
    const id = String(item.id || "");
    return id.length > 1 && id.startsWith(groupId) && /[0-9]/.test(id[groupId.length]);
  }

  function groupItemCount(items, groupId) {
    return items.filter((item) => itemInGroup(item, groupId)).length;
  }

  /** Телефон: 136 canvas 400×280 на старте → OOM / WebGL context lost. */
  const IS_LITE_UI = !!(hooks.lite || (typeof window !== "undefined" && window.__houseIsLite)
    || (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches)
    || /Android|Mobi|iPhone|iPad/i.test(navigator.userAgent || ""));
  const PREVIEW_CANVAS_W = IS_LITE_UI ? 200 : PREVIEW_W;
  const PREVIEW_CANVAS_H = IS_LITE_UI ? 140 : PREVIEW_H;
  let cardsBuilt = false;
  let pendingCatalogData = null;

  function buildFilters(data) {
    filters.replaceChildren();
    const all = document.createElement("button");
    all.type = "button";
    all.textContent = "Все";
    all.dataset.group = "all";
    all.className = "active";
    filters.append(all);
    for (const group of data.groups) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.group = group.id;
      const count = groupItemCount(data.items, group.id);
      button.textContent = `${group.title} ${group.id}`;
      button.title = `${count}`;
      filters.append(button);
    }
  }

  function buildCards(data) {
    if (cardsBuilt) return;
    cardsBuilt = true;
    cards.length = 0;
    readyCount = 0;
    warmIndex = 0;
    queue.length = 0;
    grid.replaceChildren();
    // Сортировка: группа как в catalog.groups, внутри — по id (H01…H21).
    const groupOrder = new Map(data.groups.map((g, i) => [g.id, i]));
    const sorted = data.items.slice().sort((a, b) => {
      const ga = groupOrder.has(a.group) ? groupOrder.get(a.group) : 999;
      const gb = groupOrder.has(b.group) ? groupOrder.get(b.group) : 999;
      if (ga !== gb) return ga - gb;
      return String(a.id).localeCompare(String(b.id), "en", { numeric: true });
    });
    for (const item of sorted) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "catalog-card";
      card.dataset.group = item.group;
      card.dataset.id = item.id;
      card.dataset.name = item.name;
      const canvas = document.createElement("canvas");
      canvas.width = PREVIEW_CANVAS_W;
      canvas.height = PREVIEW_CANVAS_H;
      const ctx = canvas.getContext("2d");
      const caption = document.createElement("span");
      caption.className = "catalog-id";
      caption.textContent = item.id;
      const name = document.createElement("span");
      name.className = "catalog-name";
      name.textContent = item.name;
      const meta = document.createElement("span");
      meta.className = "catalog-meta";
      meta.textContent = sizeLabel(item.cm);
      const walkLab = document.createElement("label");
      walkLab.className = "catalog-walk";
      const walkCb = document.createElement("input");
      walkCb.type = "checkbox";
      walkCb.className = "catalog-block-walk";
      walkCb.checked = !!item.blockWalk;
      walkCb.title = "Непроходимый в экскурсии (в маске со стенами)";
      walkCb.setAttribute("aria-label", `Непроходимый ${item.id}`);
      const walkTxt = document.createElement("span");
      walkTxt.textContent = "Непроходимый";
      walkLab.append(walkCb, walkTxt);
      // checkbox внутри button — стопим, чтобы не срабатывал pick/dblclick
      walkLab.addEventListener("click", (ev) => ev.stopPropagation());
      walkLab.addEventListener("pointerdown", (ev) => ev.stopPropagation());
      walkLab.addEventListener("dblclick", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      });
      canvas.addEventListener("pointerdown", onPreviewPointerDown);
      canvas.addEventListener("pointermove", onPreviewPointerMove);
      canvas.addEventListener("pointerup", onPreviewPointerUp);
      canvas.addEventListener("pointercancel", onPreviewPointerUp);
      canvas.addEventListener("click", onPreviewClick, true);
      canvas.addEventListener("dblclick", onPreviewClick, true);
      canvas.addEventListener("contextmenu", onPreviewContextMenu);
      card.append(canvas, caption, name, meta, walkLab);
      grid.append(card);
      const view = viewForItem(item);
      const entry = {
        item, card, canvas, ctx, walkCb, pivot: null, ready: false, failed: false, queued: false,
        theta: view.theta, phi: view.phi, target: view.target,
      };
      walkCb.addEventListener("change", () => {
        void applyBlockWalk(entry, walkCb.checked);
      });
      entryByCanvas.set(canvas, entry);
      paintPlaceholder(entry);
      cards.push(entry);
    }
    syncBlockWalkEditable();
    activeGroup = "all";
  }

  function build(data) {
    catalog = data;
    itemsRef = data.items || [];
    pendingCatalogData = data;
    if (typeof onReady === "function") onReady(itemsRef);
    buildFilters(data);
    // На телефоне карточки+canvas — только при первом открытии каталога.
    if (!IS_LITE_UI) buildCards(data);
    // Превью не греем на старте страницы — иначе тихий parse дублирует
    // warmEntireCatalog и фризит UI без scene-busy. Прогрев при открытии (M).
  }

  function isAuthor() {
    return !!(window.houseAuthor && window.houseAuthor.isAuthor);
  }

  function syncBlockWalkEditable() {
    const ok = isAuthor();
    for (const entry of cards) {
      if (!entry.walkCb) continue;
      entry.walkCb.disabled = !ok;
      entry.walkCb.title = ok
        ? "Непроходимый в экскурсии (в маске со стенами)"
        : "Только автор может менять непроходимость";
    }
  }

  async function applyBlockWalk(entry, blockWalk) {
    const item = entry.item;
    const prev = !!item.blockWalk;
    if (!isAuthor()) {
      entry.walkCb.checked = prev;
      if (status) status.textContent = "Непроходимость меняет только автор.";
      return;
    }
    if (blockWalk) item.blockWalk = true;
    else delete item.blockWalk;
    entry.walkCb.checked = !!item.blockWalk;
    if (typeof onBlockWalkChange === "function") {
      try { onBlockWalkChange(item.id, !!item.blockWalk, item); } catch (err) { console.warn(err); }
    }
    try {
      const res = await fetch(CATALOG_API, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, blockWalk: !!item.blockWalk }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      if (status) {
        status.textContent = item.blockWalk
          ? `${item.id}: непроходимый · маска обновлена`
          : `${item.id}: проходимый · маска обновлена`;
      }
    } catch (err) {
      console.warn("blockWalk save", err);
      if (prev) item.blockWalk = true;
      else delete item.blockWalk;
      entry.walkCb.checked = !!item.blockWalk;
      if (typeof onBlockWalkChange === "function") {
        try { onBlockWalkChange(item.id, !!item.blockWalk, item); } catch { /* ignore */ }
      }
      if (status) status.textContent = `Не сохранилось ${item.id}: ${err.message || err}`;
    }
  }

  function applyFilter() {
    const q = query.trim().toLowerCase();
    let shown = 0;
    for (const entry of cards) {
      const groupOk = itemInGroup(entry.item, activeGroup);
      const text = `${entry.item.id} ${entry.item.name}`.toLowerCase();
      const textOk = !q || text.includes(q);
      const ok = groupOk && textOk;
      entry.card.hidden = !ok;
      if (ok) shown += 1;
    }
    if (status && open) {
      const gLabel = activeGroup === "all" ? "Все" : activeGroup;
      status.textContent = q
        ? `Фильтр ${gLabel}: ${shown} шт. (поиск «${query.trim()}»)`
        : `Фильтр ${gLabel}: ${shown} шт.`;
    }
    pump();
  }

  function visibleEntries() {
    const view = grid.getBoundingClientRect();
    return cards.filter((entry) => {
      if (entry.card.hidden) return false;
      const rect = entry.card.getBoundingClientRect();
      return rect.bottom > view.top - 80 && rect.top < view.bottom + 80;
    });
  }

  function updateStatus() {
    if (!status || !open) return;
    const total = cards.length;
    const left = total - readyCount - cards.filter((c) => c.failed).length;
    if (left > 0) {
      status.textContent = `Подгрузка превью в фоне… ${readyCount}/${total}. Можно выбирать уже готовые.`;
    } else {
      status.textContent = "Экскурсия: M — каталог · клик — вставка · Esc — закрыть.";
    }
  }

  function finishLoad(entry, ok, scene) {
    loading = Math.max(0, loading - 1);
    entry.queued = false;
    if (!ok) {
      entry.failed = true;
      entry.card.classList.add("failed");
      paintPlaceholder(entry, "!");
      schedulePump();
      return;
    }
    // fit чуть отложить — не парсить bbox в том же тике, что decode
    idle(() => {
      try {
        entry.pivot = fit(scene);
        entry.ready = true;
        readyCount += 1;
        updateStatus();
      } catch {
        entry.failed = true;
        entry.card.classList.add("failed");
        paintPlaceholder(entry, "!");
      }
      schedulePump();
    }, 120);
  }

  function startLoad(entry, priority) {
    if (entry.ready || entry.failed || entry.loading) return;
    entry.loading = true;
    entry.queued = true;
    loading += 1;
    if (!entry.failed) paintPlaceholder(entry, "…");
    loadScene(entry.item.file, entry.item.id)
      .then((scene) => {
        entry.loading = false;
        finishLoad(entry, true, scene);
      })
      .catch(() => {
        entry.loading = false;
        finishLoad(entry, false);
      });
    if (priority && status && open) updateStatus();
  }

  let pumpTimer = 0;
  function schedulePump() {
    if (pumpTimer) return;
    pumpTimer = setTimeout(() => {
      pumpTimer = 0;
      pump();
    }, 32);
  }

  function pump() {
    // Сначала видимые (если каталог открыт), затем очередь.
    if (open) {
      for (const entry of visibleEntries()) {
        if (entry.ready || entry.failed || entry.queued || entry.loading) continue;
        queue.push(entry);
        entry.queued = true;
      }
    }
    while (loading < LOAD_CONCURRENCY && queue.length) {
      const entry = queue.shift();
      if (!entry || entry.ready || entry.failed || entry.loading) {
        if (entry) entry.queued = false;
        continue;
      }
      if (open && entry.card.hidden && visibleEntries().some((e) => !e.ready && !e.failed && !e.loading)) {
        // скрытую отложить, пока есть видимые
        entry.queued = false;
        continue;
      }
      startLoad(entry, true);
    }
  }

  function startWarm() {
    if (warmScheduled) return;
    if (!ensureRenderer()) return;
    warmScheduled = true;
    warmStop = false;
    const step = () => {
      if (warmStop) return;
      // пока каталог открыт и грузит видимое — подождать
      if (loading >= LOAD_CONCURRENCY || (open && queue.length > 0)) {
        idle(step, 600);
        return;
      }
      while (warmIndex < cards.length) {
        const entry = cards[warmIndex++];
        if (entry.ready || entry.failed || entry.queued || entry.loading) continue;
        startLoad(entry, false);
        idle(step, 900);
        return;
      }
      if (status && !open) {
        /* тихий прогрев закончен */
      }
    };
    idle(step, 1200);
  }

  function fit(scene) {
    const pivot = new THREE.Group();
    const model = scene;
    pivot.add(model);
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1e-4);
    const scale = 1.45 / maxDim;
    model.scale.setScalar(scale);
    model.updateMatrixWorld(true);
    const fitted = new THREE.Box3().setFromObject(model);
    const center = fitted.getCenter(new THREE.Vector3());
    model.position.x -= center.x;
    model.position.z -= center.z;
    model.position.y -= fitted.min.y;
    model.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.castShadow = false;
      obj.receiveShadow = false;
    });
    return pivot;
  }

  function frame(now) {
    if (!running) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    tickTvCartoon(dt);
    tickMonitorCartoon(dt);
    for (const entry of cards) {
      if (!entry.ready || entry === orbitDrag?.entry) continue;
      entry.theta += SPIN * dt;
    }
    const shown = visibleEntries().filter((entry) => entry.ready && entry.pivot);
    const dragged = orbitDrag?.entry;
    if (shown.length || (dragged?.ready && dragged.pivot && !dragged.card.hidden)) {
      const budget = Math.min(RENDER_BUDGET, Math.max(shown.length, 1));
      const batch = [];
      if (dragged?.ready && dragged.pivot && !dragged.card.hidden) batch.push(dragged);
      let guard = 0;
      while (batch.length < budget && shown.length && guard < shown.length + 2) {
        const entry = shown[spinCursor % shown.length];
        spinCursor += 1;
        guard += 1;
        if (batch.includes(entry)) continue;
        // Первая отрисовка карточки — загрузка её текстур в GPU, дорогая.
        // Не больше одной такой за кадр, иначе превью висят пачками.
        if (!entry._rendered && batch.some((b) => !b._rendered)) continue;
        batch.push(entry);
      }
      for (const entry of batch) {
        try {
          placeEntryCamera(entry);
          stage.add(entry.pivot);
          const prevTarget = renderer.getRenderTarget();
          const prevShadow = renderer.shadowMap.enabled;
          const prevAlpha = renderer.getClearAlpha();
          const prevTone = renderer.toneMapping;
          const prevExposure = renderer.toneMappingExposure;
          renderer.getClearColor(_prevClear);
          renderer.shadowMap.enabled = false;
          renderer.toneMapping = THREE.ACESFilmicToneMapping;
          renderer.toneMappingExposure = 1.05;
          renderer.setClearColor(0xe7e0d2, 1);
          renderer.setRenderTarget(previewRT);
          renderer.clear();
          renderer.render(stage, camera);
          blitPreview(entry);
          renderer.setRenderTarget(prevTarget);
          renderer.setClearColor(_prevClear, prevAlpha);
          renderer.toneMapping = prevTone;
          renderer.toneMappingExposure = prevExposure;
          renderer.shadowMap.enabled = prevShadow;
          entry._rendered = true;
          stage.remove(entry.pivot);
        } catch {
          try { renderer.setRenderTarget(null); } catch { /* ignore */ }
          if (entry.pivot.parent) entry.pivot.parent.remove(entry.pivot);
          entry.ready = false;
          entry.failed = true;
        }
      }
    }
    requestAnimationFrame(frame);
  }

  function setOpen(next) {
    const want = !!next;
    if (open === want) return;
    open = want;
    root.hidden = !open;
    openButton.hidden = open;
    document.body.classList.toggle("catalog-open", open);
    if (open) {
      if (pendingCatalogData && !cardsBuilt) buildCards(pendingCatalogData);
      if (!ensureRenderer()) {
        if (status) status.textContent = "Превью 3D недоступно (нет WebGL). Список позиций работает.";
      } else if (!running) {
        running = true;
        last = 0;
        requestAnimationFrame(frame);
      }
      syncBlockWalkEditable();
      applyFilter();
      search.focus();
      updateStatus();
      if (renderer) startWarm();
    } else {
      running = false;
    }
    if (typeof onOpenChange === "function") onOpenChange(open);
  }

  filters.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-group]");
    if (!button || !filters.contains(button)) return;
    activeGroup = button.dataset.group || "all";
    // Сброс поиска при смене группы — иначе старый текст прячет карточки.
    if (search && search.value) {
      search.value = "";
      query = "";
    }
    for (const node of filters.querySelectorAll("button[data-group]")) {
      node.classList.toggle("active", node === button);
    }
    applyFilter();
  });
  search.addEventListener("input", () => {
    query = search.value;
    applyFilter();
  });
  grid.addEventListener("scroll", () => schedulePump(), { passive: true });
  grid.addEventListener("dblclick", async (event) => {
    const card = event.target.closest(".catalog-card");
    if (!card) return;
    const picked = cards.find((entry) => entry.card === card);
    if (picked && performance.now() <= (picked.suppressPickUntil || 0)) return;
    const id = card.dataset.id;
    const item = itemsRef.find((it) => it.id === id) || null;
    for (const node of grid.querySelectorAll(".catalog-card")) node.classList.toggle("picked", node === card);
    try {
      await navigator.clipboard.writeText(id);
    } catch {
      /* ignore */
    }
    if (typeof onPick === "function" && item) {
      status.textContent = `Вставка ${id}…`;
      onPick(item);
      setOpen(false);
      return;
    }
    status.textContent = `Скопировано ${id}. Для вставки: осмотр без крыши, каталог (M).`;
  });
  openButton.addEventListener("click", () => setOpen(true));
  document.getElementById("furniture-catalog-close").addEventListener("click", () => setOpen(false));
  root.addEventListener("click", (event) => {
    if (event.target === root) setOpen(false);
  });
  window.addEventListener("keydown", (event) => {
    if (!open) return;
    if (event.key === "Escape" || (event.code === "KeyM" && !event.ctrlKey && !event.altKey && !event.metaKey)) {
      if (event.code === "KeyM" && event.target instanceof Element && event.target.closest("input, textarea")) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  }, true);

  fetch(fileUrl("catalog.json") + "?v=32")
    .then((response) => response.json())
    .then(build)
    .catch(() => {
      status.textContent = "Каталог не загрузился.";
    });

  return {
    setOnPick(fn) { onPick = fn; },
    setOnReady(fn) { onReady = fn; },
    setOnOpenChange(fn) { onOpenChange = fn; },
    setOnBlockWalkChange(fn) { onBlockWalkChange = fn; },
    syncBlockWalkEditable,
    setOpen,
    isOpen: () => open,
    toggle() { setOpen(!open); },
    getItems: () => itemsRef.slice(),
  };
}
