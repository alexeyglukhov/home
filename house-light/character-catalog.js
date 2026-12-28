/**
 * Каталог персонажей экскурсии. Карточки крутятся мышью, как у мебели.
 * Выбор пишется в localStorage и сразу ставит человека в экскурсию.
 */
import * as THREE from "three";
import { GLTFLoader } from "./vendor/GLTFLoader.js";
import { MeshoptDecoder } from "./vendor/meshopt_decoder.module.js";
import { ensureMirrorEnvMap } from "./furniture-mirror-prep.js?v=4";
import { orientCharacterModel, paintSkin, sanitizeSkinWeights } from "./tour-girl.js?v=134";

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);

const SPIN = 0.42;
const VIEW_KEY = "house-light-character-views";
const VIEW_TARGET = new THREE.Vector3(0, 0.82, 0);
const VIEW_RADIUS = 2.85;
const PHI_MIN = 0.28;
const PHI_MAX = Math.PI * 0.49;
const PHI_DEFAULT = 1.18;
const THETA_DEFAULT = 0.35;
const RENDER_BUDGET = 4;

export function mountCharacterCatalog({
  sharedRenderer = null,
  characters = [],
  getSelected = () => "sophie",
  onPick = null,
  onOpenChange = null,
} = {}) {
  const openButton = document.getElementById("character-catalog-btn");
  const root = document.getElementById("character-catalog");
  const grid = document.getElementById("character-catalog-grid");
  const status = document.getElementById("character-catalog-status");
  const closeButton = document.getElementById("character-catalog-close");
  if (!openButton || !root || !grid) {
    return { setOpen() {}, isOpen: () => false };
  }

  const PREVIEW_W = 280;
  const PREVIEW_H = 320;
  let renderer = null;
  let previewRT = null;
  let previewPixels = null;
  let previewImageData = null;
  let stage = null;
  let camera = null;
  const _prevClear = new THREE.Color();
  const _axisX = new THREE.Vector3();
  const _axisY = new THREE.Vector3();
  const cards = [];
  const entryByCanvas = new WeakMap();
  const catalogViews = loadCatalogViews();
  let open = false;
  let running = false;
  let last = 0;
  let loadChain = Promise.resolve();
  let spinCursor = 0;
  let orbitDrag = null;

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

  function panEntry(entry, dx, dy, height) {
    placeEntryCamera(entry);
    const dist = camera.position.distanceTo(entry.target) * Math.tan((camera.fov / 2) * Math.PI / 180);
    const h = height || 220;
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
    const h = orbitDrag.canvas.clientHeight || 220;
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
  }

  function ensureRenderer() {
    if (stage) return !!renderer;
    renderer = sharedRenderer;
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
      stage.environment = ensureMirrorEnvMap(renderer);
    }
    stage.add(new THREE.HemisphereLight(0xfff8ee, 0xd0d6da, 2.25));
    const key = new THREE.DirectionalLight(0xfffaf2, 3.35);
    key.position.set(2.4, 3.6, 2.1);
    stage.add(key);
    const fill = new THREE.DirectionalLight(0xe4eef8, 1.75);
    fill.position.set(-2.2, 1.6, -1.2);
    stage.add(fill);
    const rim = new THREE.DirectionalLight(0xfff4e4, 1.05);
    rim.position.set(0.2, 2.2, -2.4);
    stage.add(rim);
    camera = new THREE.PerspectiveCamera(32, PREVIEW_W / PREVIEW_H, 0.05, 20);
    placeEntryCamera({
      theta: THETA_DEFAULT,
      phi: PHI_DEFAULT,
      target: VIEW_TARGET,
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

  function markPicked() {
    const selected = getSelected();
    for (const entry of cards) entry.card.classList.toggle("picked", entry.item.id === selected);
  }

  function buildCards() {
    if (cards.length) return;
    for (const item of characters) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "catalog-card";
      card.dataset.id = item.id;
      const canvas = document.createElement("canvas");
      canvas.width = PREVIEW_W;
      canvas.height = PREVIEW_H;
      const name = document.createElement("div");
      name.className = "catalog-name";
      name.textContent = item.name;
      card.append(canvas, name);
      grid.append(card);
      const view = viewForItem(item);
      const entry = {
        item,
        card,
        canvas,
        ctx: canvas.getContext("2d"),
        pivot: null,
        ready: false,
        failed: false,
        queued: false,
        theta: view.theta,
        phi: view.phi,
        target: view.target,
      };
      canvas.addEventListener("pointerdown", onPreviewPointerDown);
      canvas.addEventListener("pointermove", onPreviewPointerMove);
      canvas.addEventListener("pointerup", onPreviewPointerUp);
      canvas.addEventListener("pointercancel", onPreviewPointerUp);
      canvas.addEventListener("click", onPreviewClick, true);
      canvas.addEventListener("contextmenu", onPreviewContextMenu);
      card.addEventListener("click", () => {
        if (performance.now() <= (entry.suppressPickUntil || 0)) return;
        if (typeof onPick === "function") onPick(item);
        markPicked();
        if (status) status.textContent = `Выбран персонаж: ${item.name}. В экскурсии будет он.`;
      });
      entryByCanvas.set(canvas, entry);
      cards.push(entry);
    }
    markPicked();
  }

  function loadEntry(entry) {
    return new Promise((resolve) => {
      loader.load(entry.item.file, (gltf) => {
        try {
          const model = gltf.scene;
          sanitizeSkinWeights(model);
          orientCharacterModel(model);
          paintSkin(model, entry.item.kind);
          model.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(model);
          const size = box.getSize(new THREE.Vector3());
          const tall = Number.isFinite(size.y) && size.y > 0.05 ? size.y : 1.55;
          const scale = 1.55 / tall;
          model.scale.setScalar(scale);
          model.updateMatrixWorld(true);
          const fitted = new THREE.Box3().setFromObject(model);
          const center = fitted.getCenter(new THREE.Vector3());
          if (Number.isFinite(center.x)) model.position.x -= center.x;
          if (Number.isFinite(center.z)) model.position.z -= center.z;
          if (Number.isFinite(fitted.min.y)) model.position.y -= fitted.min.y;
          const pivot = new THREE.Group();
          pivot.add(model);
          entry.pivot = pivot;
          entry.ready = true;
        } catch {
          entry.failed = true;
          entry.card.classList.add("failed");
        }
        resolve();
      }, undefined, () => {
        entry.failed = true;
        entry.card.classList.add("failed");
        resolve();
      });
    });
  }

  function queueLoads() {
    const pending = cards.filter((entry) => !entry.ready && !entry.failed && !entry.queued);
    for (const entry of pending) entry.queued = true;
    let cursor = 0;
    const worker = () => {
      if (cursor >= pending.length) return Promise.resolve();
      const entry = pending[cursor];
      cursor += 1;
      return loadEntry(entry).then(worker);
    };
    loadChain = Promise.all([worker(), worker(), worker()]);
  }

  function renderEntry(entry) {
    placeEntryCamera(entry);
    stage.add(entry.pivot);
    const prevTarget = renderer.getRenderTarget();
    const prevTone = renderer.toneMapping;
    const prevExposure = renderer.toneMappingExposure;
    const prevShadow = renderer.shadowMap.enabled;
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(_prevClear);
    try {
      renderer.setRenderTarget(previewRT);
      renderer.setClearColor(0xf7f3ea, 1);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.82;
      renderer.shadowMap.enabled = false;
      renderer.clear();
      renderer.render(stage, camera);
      blitPreview(entry);
      entry._rendered = true;
    } catch {
      entry.failed = true;
    }
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(_prevClear, prevAlpha);
    renderer.toneMapping = prevTone;
    renderer.toneMappingExposure = prevExposure;
    renderer.shadowMap.enabled = prevShadow;
    stage.remove(entry.pivot);
  }

  function frame(now) {
    if (!open) {
      running = false;
      return;
    }
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
    last = now;
    if (ensureRenderer()) {
      for (const entry of cards) {
        if (!entry.ready || entry === orbitDrag?.entry) continue;
        entry.theta += SPIN * dt;
      }
      const ready = cards.filter((entry) => entry.ready && entry.pivot);
      const dragged = orbitDrag?.entry;
      const batch = [];
      if (dragged?.ready && dragged.pivot) batch.push(dragged);
      let guard = 0;
      while (batch.length < RENDER_BUDGET && ready.length && guard < ready.length + 2) {
        const entry = ready[spinCursor % ready.length];
        spinCursor += 1;
        guard += 1;
        if (batch.includes(entry)) continue;
        if (!entry._rendered && batch.some((item) => !item._rendered)) continue;
        batch.push(entry);
      }
      for (const entry of batch) renderEntry(entry);
    }
    requestAnimationFrame(frame);
  }

  function setOpen(next) {
    const want = !!next;
    if (open === want) return;
    open = want;
    root.hidden = !open;
    openButton.hidden = open;
    if (open) {
      buildCards();
      markPicked();
      queueLoads();
      if (status && !status.textContent) {
        status.textContent = "Левой кнопкой крутите фигуру, клик выбирает персонажа.";
      }
      if (!running) {
        running = true;
        last = 0;
        requestAnimationFrame(frame);
      }
    } else {
      running = false;
      orbitDrag = null;
    }
    if (typeof onOpenChange === "function") onOpenChange(open);
  }

  openButton.addEventListener("click", () => setOpen(true));
  closeButton?.addEventListener("click", () => setOpen(false));
  root.addEventListener("click", (event) => {
    if (event.target === root) setOpen(false);
  });
  window.addEventListener("keydown", (event) => {
    if (!open) return;
    if (event.key === "Escape" || (event.code === "KeyP" && !event.ctrlKey && !event.altKey && !event.metaKey)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
    }
  }, true);

  return {
    setOpen,
    isOpen: () => open,
    markPicked,
  };
}
