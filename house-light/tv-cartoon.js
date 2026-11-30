/**
 * Мультяшный «кот и мышь» на экране ТВ (E01–E03).
 * Оригинальные персонажи, не чужой бренд. Общая CanvasTexture на все ТВ.
 */
import * as THREE from "three";

const W = 640;
const H = 360;
const FRAME = 6; // тонкая внутренняя рамка экрана, px

const TV_IDS = new Set(["E01", "E02", "E03"]);

export function isTvCatalogId(id) {
  return TV_IDS.has(String(id || ""));
}

let canvas = null;
let ctx = null;
let texture = null;
let tSec = 0;
let started = false;

function ensure() {
  if (texture) return texture;
  canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  ctx = canvas.getContext("2d", { alpha: false });
  texture = new THREE.CanvasTexture(canvas);
  // Screen из GLB: UV как у glTF (flipY=false). Иначе canvas вверх ногами.
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  drawFrame(0);
  texture.needsUpdate = true;
  return texture;
}

function roundRect(x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawBg(phase) {
  const g = ctx.createLinearGradient(0, FRAME, 0, H - FRAME);
  // комнатка / коридор — тёплый фон
  const flash = phase > 0.72 && phase < 0.78 ? 1 : 0;
  g.addColorStop(0, flash ? "#fff6d0" : "#9fd6ff");
  g.addColorStop(0.55, flash ? "#ffe08a" : "#c8eef0");
  g.addColorStop(1, "#8bc27a");
  ctx.fillStyle = g;
  ctx.fillRect(FRAME, FRAME, W - FRAME * 2, H - FRAME * 2);

  // плинтус / пол
  ctx.fillStyle = "#c4a574";
  ctx.fillRect(FRAME, H * 0.72, W - FRAME * 2, H * 0.28 - FRAME);
  ctx.fillStyle = "#a88855";
  ctx.fillRect(FRAME, H * 0.72, W - FRAME * 2, 6);

  // дверь / стена
  ctx.fillStyle = "#f2e6d4";
  ctx.fillRect(FRAME, FRAME, W - FRAME * 2, H * 0.72 - FRAME);
  ctx.strokeStyle = "#d8c4a8";
  ctx.lineWidth = 3;
  for (let x = 80; x < W - FRAME; x += 90) {
    ctx.beginPath();
    ctx.moveTo(x, FRAME);
    ctx.lineTo(x, H * 0.72);
    ctx.stroke();
  }
}

function drawCheese(x, y, s = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.fillStyle = "#f5d547";
  ctx.beginPath();
  ctx.moveTo(-18, 10);
  ctx.lineTo(18, 10);
  ctx.lineTo(8, -14);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "#c49a20";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "#e0b030";
  for (const [cx, cy, r] of [[-4, 2, 3], [6, 0, 2.5], [0, -6, 2]]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawMouse(x, y, face = 1, run = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(face, 1);
  const leg = Math.sin(run * 14) * 6;
  // хвост
  ctx.strokeStyle = "#8a5a3a";
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-16, 4);
  ctx.quadraticCurveTo(-34, -10 + Math.sin(run * 10) * 4, -46, 2);
  ctx.stroke();
  // тело
  ctx.fillStyle = "#b87848";
  roundRect(-14, -10, 28, 20, 9);
  ctx.fill();
  // голова
  ctx.beginPath();
  ctx.ellipse(12, -6, 11, 10, 0, 0, Math.PI * 2);
  ctx.fill();
  // уши
  ctx.fillStyle = "#d4a070";
  ctx.beginPath();
  ctx.ellipse(8, -18, 6, 7, -0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(16, -17, 5.5, 6.5, 0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#f0c0a0";
  ctx.beginPath();
  ctx.ellipse(8, -18, 3, 3.5, -0.3, 0, Math.PI * 2);
  ctx.fill();
  // глаз / нос
  ctx.fillStyle = "#1a120c";
  ctx.beginPath();
  ctx.arc(16, -7, 2.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(16.6, -7.5, 0.7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#2a1810";
  ctx.beginPath();
  ctx.ellipse(21, -4, 2.2, 1.6, 0, 0, Math.PI * 2);
  ctx.fill();
  // лапы
  ctx.fillStyle = "#a06838";
  ctx.fillRect(-8, 8, 6, 8 + leg);
  ctx.fillRect(2, 8, 6, 8 - leg);
  ctx.restore();
}

function drawCat(x, y, face = 1, run = 0, mad = false) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(face, 1);
  const leg = Math.sin(run * 12) * 8;
  // хвост
  ctx.strokeStyle = "#6a6e74";
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-28, 0);
  ctx.quadraticCurveTo(-48, -18 + Math.sin(run * 8) * 6, -58, 6);
  ctx.stroke();
  // тело
  ctx.fillStyle = "#8a9098";
  roundRect(-28, -18, 50, 34, 14);
  ctx.fill();
  // полоски
  ctx.strokeStyle = "#6e747c";
  ctx.lineWidth = 3;
  for (const ox of [-10, 0, 10]) {
    ctx.beginPath();
    ctx.moveTo(ox, -14);
    ctx.lineTo(ox - 4, 12);
    ctx.stroke();
  }
  // голова
  ctx.fillStyle = "#949aa2";
  ctx.beginPath();
  ctx.ellipse(22, -22, 18, 16, 0, 0, Math.PI * 2);
  ctx.fill();
  // уши
  ctx.fillStyle = "#7a8088";
  ctx.beginPath();
  ctx.moveTo(8, -34);
  ctx.lineTo(14, -52);
  ctx.lineTo(22, -34);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(24, -34);
  ctx.lineTo(32, -52);
  ctx.lineTo(38, -32);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#e8a090";
  ctx.beginPath();
  ctx.moveTo(12, -36);
  ctx.lineTo(15, -46);
  ctx.lineTo(20, -36);
  ctx.fill();
  // глаза
  if (mad) {
    ctx.strokeStyle = "#1a1010";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(18, -26);
    ctx.lineTo(26, -20);
    ctx.moveTo(18, -20);
    ctx.lineTo(26, -26);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(28, -26);
    ctx.lineTo(36, -20);
    ctx.moveTo(28, -20);
    ctx.lineTo(36, -26);
    ctx.stroke();
  } else {
    ctx.fillStyle = "#f5e070";
    ctx.beginPath();
    ctx.ellipse(22, -24, 5, 6, 0, 0, Math.PI * 2);
    ctx.ellipse(32, -24, 5, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#1a1010";
    ctx.beginPath();
    ctx.ellipse(23, -24, 1.6, 4, 0, 0, Math.PI * 2);
    ctx.ellipse(33, -24, 1.6, 4, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // нос / пасть
  ctx.fillStyle = "#e09090";
  ctx.beginPath();
  ctx.moveTo(28, -16);
  ctx.lineTo(32, -16);
  ctx.lineTo(30, -13);
  ctx.fill();
  ctx.strokeStyle = "#3a3030";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(30, -10, 5, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.stroke();
  // лапы
  ctx.fillStyle = "#7a8088";
  ctx.fillRect(-18, 14, 10, 12 + leg);
  ctx.fillRect(2, 14, 10, 12 - leg);
  ctx.restore();
}

function drawMallet(x, y, ang) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.fillStyle = "#8b5a2b";
  ctx.fillRect(-4, 0, 8, 42);
  ctx.fillStyle = "#c0392b";
  roundRect(-18, -18, 36, 22, 4);
  ctx.fill();
  ctx.restore();
}

function drawBucket(x, y, spill = false) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = "#3a7bd5";
  roundRect(-16, -8, 32, 28, 4);
  ctx.fill();
  ctx.fillStyle = "#2a5a9a";
  ctx.fillRect(-18, -12, 36, 8);
  if (spill) {
    ctx.fillStyle = "#4a90e8";
    ctx.beginPath();
    ctx.ellipse(0, 28, 28, 10, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawTitle(alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.fillRect(FRAME, H * 0.38, W - FRAME * 2, 56);
  ctx.fillStyle = "#fff8e0";
  ctx.font = "bold 34px Georgia, serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("Кот и Мышь", W / 2, H * 0.38 + 28);
  ctx.restore();
}

function drawFrame(t) {
  const cycle = 8.5;
  const phase = (t % cycle) / cycle;

  drawBg(phase);

  // сцена по фазам
  if (phase < 0.18) {
    // мышь ест сыр
    const p = phase / 0.18;
    drawCheese(W * 0.55, H * 0.62, 1.2);
    drawMouse(W * 0.42 + p * 40, H * 0.64, 1, p * 3);
    drawTitle(Math.max(0, 1 - p * 2));
  } else if (phase < 0.38) {
    // кот подкрадывается
    const p = (phase - 0.18) / 0.2;
    drawCheese(W * 0.62, H * 0.62, 1.1);
    drawMouse(W * 0.55, H * 0.64, 1, 0.2);
    drawCat(W * 0.12 + p * 180, H * 0.58, 1, p * 2, false);
  } else if (phase < 0.55) {
    // погоня вправо
    const p = (phase - 0.38) / 0.17;
    const mx = W * 0.2 + p * 420;
    const cx = mx - 90;
    drawMouse(mx, H * 0.64, 1, p * 8);
    drawCat(cx, H * 0.58, 1, p * 8, true);
  } else if (phase < 0.68) {
    // кувалда / кот под потолком
    const p = (phase - 0.55) / 0.13;
    drawMouse(W * 0.72, H * 0.64, -1, 0);
    drawCat(W * 0.48, H * 0.55, 1, 0, true);
    drawMallet(W * 0.48, H * 0.22 + p * 120, -0.4 + p * 0.9);
  } else if (phase < 0.82) {
    // ведро краски
    const p = (phase - 0.68) / 0.14;
    const tip = p > 0.45;
    drawMouse(W * 0.28, H * 0.64, 1, tip ? 4 : 0);
    drawCat(W * 0.55, H * 0.58, -1, 0, tip);
    drawBucket(W * 0.55, H * 0.18 + Math.min(p, 0.5) * 160, tip);
    if (tip) {
      ctx.fillStyle = "rgba(58,123,213,0.55)";
      ctx.beginPath();
      ctx.ellipse(W * 0.55, H * 0.7, 70, 18, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // финал: мышь машет, кот в синяках уходит
    const p = (phase - 0.82) / 0.18;
    drawMouse(W * 0.35, H * 0.64, 1, 1);
    drawCheese(W * 0.42, H * 0.5, 0.9);
    drawCat(W * 0.75 + p * 80, H * 0.6, -1, p * 2, true);
    // звёздочки над котом
    ctx.fillStyle = "#ffd24a";
    for (let i = 0; i < 3; i++) {
      const a = t * 6 + i * 2.1;
      const sx = W * 0.75 + p * 80 + Math.cos(a) * 22;
      const sy = H * 0.42 + Math.sin(a * 1.3) * 10;
      ctx.beginPath();
      ctx.arc(sx, sy, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // тонкая рамка экрана (поверх картинки)
  ctx.strokeStyle = "#0a0a0a";
  ctx.lineWidth = FRAME * 2;
  ctx.strokeRect(FRAME, FRAME, W - FRAME * 2, H - FRAME * 2);
  ctx.fillStyle = "#050505";
  ctx.fillRect(0, 0, W, FRAME);
  ctx.fillRect(0, H - FRAME, W, FRAME);
  ctx.fillRect(0, 0, FRAME, H);
  ctx.fillRect(W - FRAME, 0, FRAME, H);
}

/** Вызвать из игрового цикла (~каждый кадр). */
export function tickTvCartoon(dt = 0.016) {
  if (!started) return;
  tSec += Math.min(0.05, Math.max(0, dt));
  drawFrame(tSec);
  if (texture) texture.needsUpdate = true;
}

function isScreenMesh(obj) {
  if (!obj?.isMesh) return false;
  const n = String(obj.name || "");
  if (/^screen$/i.test(n) || /\bscreen\b/i.test(n)) return true;
  const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
  return mats.some((m) => m && /screen/i.test(String(m.name || "")));
}

/**
 * Повесить мульт на Screen-меш ТВ (клон сцены после loadModel).
 */
export function prepareTvModel(root, idOrFile = "") {
  if (!root) return;
  const id = String(idOrFile || "");
  if (id && !isTvCatalogId(id) && !/E0[123]|flat-screen-tv/i.test(id)) return;

  const tex = ensure();
  started = true;
  root.traverse((obj) => {
    if (!isScreenMesh(obj)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const next = mats.map((src) => {
      if (!src) return src;
      if (src.userData?.tvCartoon) return src;
      const m = src.clone();
      m.userData = { ...(src.userData || {}), tvCartoon: true };
      m.map = tex;
      m.emissiveMap = tex;
      m.emissive = new THREE.Color(0xffffff);
      m.emissiveIntensity = 0.85;
      m.color = new THREE.Color(0xffffff);
      m.roughness = 0.22;
      m.metalness = 0.05;
      m.transparent = false;
      m.opacity = 1;
      m.needsUpdate = true;
      return m;
    });
    obj.material = Array.isArray(obj.material) ? next : next[0];
    obj.userData = { ...(obj.userData || {}), tvScreen: true };
  });
}
