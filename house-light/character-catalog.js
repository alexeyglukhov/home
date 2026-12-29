/**
 * Каталог персонажей экскурсии. Слева карточки с фильтрами, справа
 * живой просмотр: персонажа можно повернуть и посмотреть в движении.
 * Выбор пишется в localStorage и сразу ставит человека в экскурсию.
 */
import * as THREE from "three";
import { loadCharacterRig, disposeCharacterRig } from "./tour-girl.js?v=135";
import { createMotion } from "./character-motion.js?v=1";

const FILTERS = [
  ["all", "Все", () => true],
  ["f", "Женщины", (c) => c.sex === "f"],
  ["m", "Мужчины", (c) => c.sex === "m"],
  ["casual", "Повседневные", (c) => c.style === "casual"],
  ["smart", "Деловые", (c) => c.style === "smart"],
  ["sport", "Спортивные", (c) => c.style === "sport"],
];
const MOVES = [
  ["idle", "Стоит", 0, 0, ""],
  ["walk", "Шаг", 0, 1.3, "forward"],
  ["run", "Бег", 0, 3.4, "forward"],
  ["side", "Вбок", 1.4, 0, "side"],
  ["back", "Назад", 0, -1.2, "back"],
];

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

function button(text, cls) {
  const b = el("button", cls, text);
  b.type = "button";
  return b;
}

function floorTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  g.fillStyle = "#d9d2c3";
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = "#cfc7b6";
  g.fillRect(0, 0, 64, 64);
  g.fillRect(64, 64, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(24, 24);
  t.anisotropy = 4;
  return t;
}

function shadowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(40,30,20,0.45)");
  grad.addColorStop(1, "rgba(40,30,20,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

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
  const filters = document.getElementById("character-catalog-filters");
  const view = document.getElementById("character-view");
  const title = document.getElementById("character-view-name");
  const note = document.getElementById("character-view-note");
  const movesBar = document.getElementById("character-view-moves");
  const zoomButton = document.getElementById("character-view-zoom");
  if (!openButton || !root || !grid || !view) {
    return { setOpen() {}, isOpen: () => false };
  }

  const cards = new Map();
  let open = false;
  let built = false;
  let filter = "all";
  let move = MOVES[0];
  let renderer = null;
  let stage = null;
  let camera = null;
  let floor = null;
  let current = null;
  let motion = null;
  let token = 0;
  let shownId = null;
  let theta = 0.4;
  let zoom = 0;
  let zoomTo = 0;
  let drag = null;
  let last = 0;
  let raf = 0;
  const size = new THREE.Vector2();
  let sideClock = 0;
  const input = { x: 0, z: 0, yaw: 0, moveX: 0, moveZ: 0, intent: "", side: 0 };

  const setStatus = (text) => { if (status) status.textContent = text; };

  let canvas = null;
  let ctx = null;
  let target = null;
  let pixels = null;
  let image = null;
  const prevClear = new THREE.Color();

  function ensureStage() {
    if (renderer) return true;
    // Один WebGL-контекст на страницу, как у каталога мебели.
    if (!sharedRenderer) return false;
    renderer = sharedRenderer;
    canvas = el("canvas");
    ctx = canvas.getContext("2d");
    view.append(canvas);
    stage = new THREE.Scene();
    stage.background = new THREE.Color(0xe9e3d6);
    stage.fog = new THREE.Fog(0xe9e3d6, 4, 10);
    stage.add(new THREE.HemisphereLight(0xffffff, 0x8a8070, 2.0));
    const key = new THREE.DirectionalLight(0xfff4e6, 1.7);
    key.position.set(2, 3.5, 3);
    const rim = new THREE.DirectionalLight(0xe6eeff, 0.9);
    rim.position.set(-2.5, 2.5, -2.5);
    stage.add(key, rim);
    floor = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), new THREE.MeshBasicMaterial({ map: floorTexture() }));
    floor.rotation.x = -Math.PI / 2;
    const blob = new THREE.Mesh(
      new THREE.PlaneGeometry(0.9, 0.9),
      new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false }),
    );
    blob.rotation.x = -Math.PI / 2;
    blob.position.y = 0.004;
    stage.add(floor, blob);
    camera = new THREE.PerspectiveCamera(30, 0.75, 0.05, 40);
    return true;
  }

  function resize() {
    const k = Math.min(1.5, window.devicePixelRatio || 1);
    const w = Math.round((view.clientWidth || 360) * k);
    const h = Math.round((view.clientHeight || 480) * k);
    if (target && size.x === w && size.y === h) return;
    size.set(w, h);
    target?.dispose();
    target = new THREE.WebGLRenderTarget(w, h, { samples: 4, stencilBuffer: false });
    // Обычный буфер отдаёт линейный цвет. С этой пометкой шейдер пишет sRGB.
    target.texture.colorSpace = THREE.SRGBColorSpace;
    target.texture.internalFormat = "RGBA8";
    target.isXRRenderTarget = true;
    canvas.width = w;
    canvas.height = h;
    pixels = new Uint8Array(w * h * 4);
    image = ctx.createImageData(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  function draw() {
    const prevTarget = renderer.getRenderTarget();
    const prevShadow = renderer.shadowMap.enabled;
    const prevTone = renderer.toneMapping;
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(prevClear);
    try {
      renderer.shadowMap.enabled = false;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setRenderTarget(target);
      renderer.render(stage, camera);
      renderer.readRenderTargetPixels(target, 0, 0, size.x, size.y, pixels);
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.setClearColor(prevClear, prevAlpha);
      renderer.toneMapping = prevTone;
      renderer.shadowMap.enabled = prevShadow;
    }
    const row = size.x * 4;
    for (let y = 0; y < size.y; y += 1) {
      const src = (size.y - 1 - y) * row;
      image.data.set(pixels.subarray(src, src + row), y * row);
    }
    ctx.putImageData(image, 0, 0);
  }

  function show(item) {
    if (!item || item.id === shownId) return;
    shownId = item.id;
    title.textContent = item.name;
    note.textContent = item.note;
    if (!ensureStage()) return;
    const my = ++token;
    // Пока модель грузится, на её месте стоит картинка с карточки.
    view.style.backgroundImage = `url("${item.thumb}")`;
    view.classList.add("loading");
    loadCharacterRig(item).then((ch) => {
      if (my !== token) { disposeCharacterRig(ch); return; }
      disposeCharacterRig(current);
      current = ch;
      motion = createMotion(ch.rig, ch.moves, ch.scale);
      input.x = input.z = 0;
      motion.reset(0, 0, 0);
      stage.add(ch.holder);
      view.classList.remove("loading");
    }).catch((err) => {
      console.warn("character preview", err);
      if (my !== token) return;
      shownId = null;
      view.classList.remove("loading");
      setStatus(`Не удалось загрузить персонажа: ${item.name}.`);
    });
  }

  function markPicked() {
    const id = getSelected();
    for (const [cid, card] of cards) {
      card.classList.toggle("picked", cid === id);
      card.setAttribute("aria-pressed", String(cid === id));
    }
  }

  function applyFilter(id) {
    filter = id;
    const test = FILTERS.find((f) => f[0] === id)[2];
    for (const b of filters.children) b.classList.toggle("active", b.dataset.f === id);
    for (const item of characters) cards.get(item.id).hidden = !test(item);
    grid.scrollTop = 0;
  }

  function setMove(m) {
    move = m;
    sideClock = 0;
    for (const b of movesBar.children) b.classList.toggle("active", b.dataset.m === m[0]);
  }

  function build() {
    if (built) return;
    built = true;
    for (const [id, label, test] of FILTERS) {
      const b = button(`${label} (${characters.filter(test).length})`);
      b.dataset.f = id;
      b.addEventListener("click", () => applyFilter(id));
      filters.append(b);
    }
    for (const m of MOVES) {
      const b = button(m[1]);
      b.dataset.m = m[0];
      b.addEventListener("click", () => setMove(m));
      movesBar.append(b);
    }
    for (const item of characters) {
      const card = button("", "catalog-card");
      card.dataset.id = item.id;
      const img = el("img");
      img.src = item.thumb;
      img.alt = "";
      img.loading = "lazy";
      img.draggable = false;
      card.append(img, el("div", "catalog-name", item.name), el("div", "catalog-meta", item.note));
      card.addEventListener("click", () => {
        if (typeof onPick === "function") onPick(item);
        markPicked();
        show(item);
        setStatus(`Выбран персонаж: ${item.name}.`);
      });
      cards.set(item.id, card);
      grid.append(card);
    }
    applyFilter(filter);
    setMove(move);
  }

  function frame(now) {
    if (!open) return;
    raf = requestAnimationFrame(frame);
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
    last = now;
    if (!renderer) return;
    resize();
    if (current) {
      let [, , vx, vz, intent] = move;
      if (intent === "side") {
        sideClock += dt;
        if (Math.floor(sideClock / 2.4) % 2) vx = -vx;
      }
      input.moveX = vx * dt;
      input.moveZ = vz * dt;
      input.x += input.moveX;
      input.z += input.moveZ;
      input.intent = intent;
      input.side = Math.sign(vx);
      current.holder.rotation.y = motion.update(dt, input);
      // Пол едет под персонажем, сам он остаётся в центре.
      floor.material.map.offset.set(input.x % 1, input.z % 1);
    }
    zoom += (zoomTo - zoom) * (1 - Math.exp(-8 * dt));
    const tall = current?.spec.height || 1.58;
    const fit = Math.max(1, 0.62 / camera.aspect);
    const dist = (3.7 * fit) * (1 - zoom) + 0.95 * zoom;
    const ty = tall * 0.52 * (1 - zoom) + (tall - 0.12) * zoom;
    camera.position.set(Math.sin(theta) * dist, ty + 0.25 * (1 - zoom) + 0.03, Math.cos(theta) * dist);
    camera.lookAt(0, ty, 0);
    draw();
  }

  view.addEventListener("pointerdown", (e) => {
    drag = { id: e.pointerId, x: e.clientX };
    view.setPointerCapture(e.pointerId);
  });
  view.addEventListener("pointermove", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    theta -= (e.clientX - drag.x) * 0.012;
    drag.x = e.clientX;
  });
  const endDrag = () => { drag = null; };
  view.addEventListener("pointerup", endDrag);
  view.addEventListener("pointercancel", endDrag);
  function setZoom(z) {
    zoomTo = Math.min(1, Math.max(0, z));
    zoomButton.textContent = zoomTo > 0.5 ? "В полный рост" : "Лицо крупно";
  }
  view.addEventListener("wheel", (e) => {
    e.preventDefault();
    setZoom(zoomTo - Math.sign(e.deltaY) * 0.2);
  }, { passive: false });
  zoomButton.addEventListener("click", () => setZoom(zoomTo > 0.5 ? 0 : 1));

  function setOpen(next) {
    const want = !!next;
    if (open === want) return;
    open = want;
    root.hidden = !open;
    openButton.hidden = open;
    if (open) {
      build();
      markPicked();
      const item = characters.find((c) => c.id === getSelected()) || characters[0];
      if (!item) setStatus("На этом устройстве персонажи в экскурсии отключены.");
      else {
        if (!status?.textContent) setStatus("Клик по карточке выбирает персонажа. Справа фигуру можно повернуть мышью.");
        show(item);
        cards.get(item.id)?.scrollIntoView({ block: "nearest" });
      }
      last = 0;
      raf = requestAnimationFrame(frame);
    } else {
      cancelAnimationFrame(raf);
      drag = null;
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
