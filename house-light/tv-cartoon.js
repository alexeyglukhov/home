/**
 * Экран ТВ (E01–E03): ролики из ./tv/ (GIF/видео).
 * Cover-crop 16:9; алфавитный круг; GIF через ImageDecoder.
 * Повтор: только если длина < 4 с — дважды.
 */
import * as THREE from "three";

const W = 640;
const H = 360;
const FRAME = 6;
const INNER_W = W - FRAME * 2;
const INNER_H = H - FRAME * 2;
/** Без ImageDecoder длительность GIF неизвестна — запасной слот. */
const GIF_STATIC_FALLBACK_SEC = 12;

const TV_IDS = new Set(["E01", "E02", "E03"]);
const MEDIA_RE = /\.(gif|mp4|webm|mov|m4v)$/i;

/** <4с → 2 прохода, иначе 1. */
function playPassesForDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return 1;
  return sec < 4 ? 2 : 1;
}

export function isTvCatalogId(id) {
  return TV_IDS.has(String(id || ""));
}

let canvas = null;
let ctx = null;
let texture = null;
let started = false;
let playlist = [];
let playlistReady = null;
let playlistIndex = -1;
let mediaKind = ""; // gif | video | gif-static
let mediaEl = null;
let gifPlayer = null;
let drawnKey = null;
let mediaStartedAt = 0;
let fallbackT = 0;
let clipGen = 0;
/** name → ArrayBuffer | Promise<ArrayBuffer> */
const bufCache = new Map();

function ensureTexture() {
  if (texture) return texture;
  canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  ctx = canvas.getContext("2d", { alpha: false });
  texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  paintLetterbox();
  texture.needsUpdate = true;
  return texture;
}

function paintLetterbox() {
  ctx.fillStyle = "#050505";
  ctx.fillRect(0, 0, W, H);
}

function drawFrameBorder() {
  ctx.strokeStyle = "#0a0a0a";
  ctx.lineWidth = FRAME * 2;
  ctx.strokeRect(FRAME, FRAME, INNER_W, INNER_H);
  ctx.fillStyle = "#050505";
  ctx.fillRect(0, 0, W, FRAME);
  ctx.fillRect(0, H - FRAME, W, FRAME);
  ctx.fillRect(0, 0, FRAME, H);
  ctx.fillRect(W - FRAME, 0, FRAME, H);
}

/** Обрезка по центру (cover), без растягивания пропорций. */
function drawCover(src, iw, ih) {
  if (!src || !iw || !ih) return false;
  const scale = Math.max(INNER_W / iw, INNER_H / ih);
  const sw = INNER_W / scale;
  const sh = INNER_H / scale;
  const sx = (iw - sw) * 0.5;
  const sy = (ih - sh) * 0.5;
  paintLetterbox();
  ctx.drawImage(src, sx, sy, sw, sh, FRAME, FRAME, INNER_W, INNER_H);
  drawFrameBorder();
  return true;
}

function drawFallback(t) {
  paintLetterbox();
  const g = ctx.createLinearGradient(0, FRAME, 0, H - FRAME);
  g.addColorStop(0, "#1a2230");
  g.addColorStop(1, "#0d1218");
  ctx.fillStyle = g;
  ctx.fillRect(FRAME, FRAME, INNER_W, INNER_H);
  ctx.fillStyle = "#c8d4e0";
  ctx.font = "600 28px system-ui,sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("TV", W * 0.5, H * 0.48);
  ctx.fillStyle = "#6a7a8a";
  ctx.font = "14px system-ui,sans-serif";
  ctx.fillText("нет роликов в /tv", W * 0.5, H * 0.58 + Math.sin(t * 2) * 2);
  drawFrameBorder();
}

async function loadPlaylist() {
  if (playlistReady) return playlistReady;
  playlistReady = (async () => {
    const files = [];
    try {
      const res = await fetch("/api/tv");
      if (res.ok) {
        const data = await res.json();
        for (const f of data.files || []) {
          if (MEDIA_RE.test(f)) files.push(f);
        }
      }
    } catch {
      /* ignore */
    }
    if (!files.length) {
      try {
        const res = await fetch(new URL("./tv/manifest.json", import.meta.url).href);
        if (res.ok) {
          const data = await res.json();
          for (const f of data.files || []) {
            if (MEDIA_RE.test(f)) files.push(f);
          }
        }
      } catch {
        /* ignore */
      }
    }
    files.sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
    playlist = files;
    playlistIndex = -1;
    return files;
  })();
  return playlistReady;
}

function mediaUrl(name) {
  return new URL(`./tv/${encodeURIComponent(name)}`, import.meta.url).href;
}

function pickNext() {
  if (!playlist.length) return null;
  playlistIndex = (playlistIndex + 1) % playlist.length;
  return playlist[playlistIndex];
}

function peekNextName() {
  if (!playlist.length) return null;
  return playlist[(playlistIndex + 1) % playlist.length];
}

function fetchBuf(name) {
  const hit = bufCache.get(name);
  if (hit) return Promise.resolve(hit).then((b) => b);
  const job = fetch(mediaUrl(name))
    .then((res) => {
      if (!res.ok) throw new Error(`tv ${res.status}`);
      return res.arrayBuffer();
    })
    .then((buf) => {
      bufCache.set(name, buf);
      return buf;
    })
    .catch((err) => {
      bufCache.delete(name);
      throw err;
    });
  bufCache.set(name, job);
  return job;
}

function prefetchUpcoming() {
  const name = peekNextName();
  if (!name || !/\.gif$/i.test(name)) return;
  fetchBuf(name).catch(() => {});
}

function closeFrame(frame) {
  try {
    frame?.close?.();
  } catch {
    /* ignore */
  }
}

function disposeMedia() {
  clipGen += 1;
  // Канвас не чистим — последний кадр до готовности следующего.
  if (gifPlayer) {
    closeFrame(gifPlayer.frame);
    try {
      gifPlayer.decoder?.close?.();
    } catch {
      /* ignore */
    }
    gifPlayer = null;
  }
  if (mediaEl) {
    try {
      if (mediaEl.tagName === "VIDEO") {
        mediaEl.pause();
        mediaEl.removeAttribute("src");
        mediaEl.load();
      } else {
        mediaEl.src = "";
      }
    } catch {
      /* ignore */
    }
    mediaEl = null;
  }
  mediaKind = "";
  drawnKey = null;
}

async function advanceGif(player, gen) {
  if (!player || gen !== clipGen) return;
  const track = player.decoder.tracks.selectedTrack;
  if (!track) return;
  const count = Math.max(1, player.frameCount || track.frameCount || 1);
  const idx = player.frameIndex;
  if (idx >= count) {
    // После 1-го прохода решаем, нужен ли повтор (<4 с).
    if (player.pass === 0) {
      player.passes = playPassesForDuration(player.elapsedUs / 1_000_000);
    }
    player.pass += 1;
    if (player.pass >= player.passes) {
      player.busy = false;
      playNext();
      return;
    }
    player.frameIndex = 0;
  }
  const frameIdx = player.frameIndex;
  try {
    const result = await player.decoder.decode({
      frameIndex: frameIdx,
      completeFramesOnly: true,
    });
    if (gen !== clipGen || gifPlayer !== player) {
      closeFrame(result.image);
      return;
    }
    closeFrame(player.frame);
    player.frame = result.image;
    player.w = result.image.displayWidth || result.image.codedWidth;
    player.h = result.image.displayHeight || result.image.codedHeight;
    const durUs = result.image.duration || 80_000;
    if (player.pass === 0) player.elapsedUs += durUs;
    player.dueAt = performance.now() + Math.max(40, durUs / 1000);
    player.frameIndex = frameIdx + 1;
    player.busy = false;
  } catch (err) {
    if (gen !== clipGen) return;
    if (err instanceof RangeError) {
      player.dueAt = performance.now() + 50;
      player.busy = false;
      return;
    }
    console.warn("tv gif frame", err);
    player.busy = false;
    player.dueAt = performance.now() + 200;
  }
}

async function startGif(name, gen) {
  if (typeof ImageDecoder === "undefined") {
    console.warn("tv: ImageDecoder недоступен — GIF будет статичным");
    const img = new Image();
    img.decoding = "async";
    img.src = mediaUrl(name);
    await img.decode().catch(() => {});
    if (gen !== clipGen) return;
    mediaEl = img;
    mediaKind = "gif-static";
    return;
  }
  const buf = await fetchBuf(name);
  if (gen !== clipGen) return;
  const decoder = new ImageDecoder({ data: buf.slice(0), type: "image/gif" });
  await decoder.tracks.ready;
  try {
    await decoder.completed;
  } catch {
    /* partial ok */
  }
  if (gen !== clipGen) {
    decoder.close();
    return;
  }
  const track = decoder.tracks.selectedTrack;
  const player = {
    decoder,
    frameIndex: 0,
    frameCount: Math.max(1, track?.frameCount || 1),
    pass: 0,
    passes: 1,
    elapsedUs: 0,
    dueAt: 0,
    frame: null,
    w: 0,
    h: 0,
    busy: false,
  };
  gifPlayer = player;
  mediaKind = "gif";
  prefetchUpcoming();
  player.busy = true;
  await advanceGif(player, gen);
}

async function startClip(name) {
  if (!name) return;
  const isVid = /\.(mp4|webm|mov|m4v)$/i.test(name);
  // GIF: байты заранее (prefetch) — смена без паузы на fetch+замер.
  if (!isVid) {
    try {
      await fetchBuf(name);
    } catch (err) {
      console.warn("tv gif prefetch", err);
    }
  }
  disposeMedia();
  mediaStartedAt = performance.now() / 1000;
  const gen = clipGen;
  if (isVid) {
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.crossOrigin = "anonymous";
    v.src = mediaUrl(name);
    let passes = 1;
    let pass = 0;
    const armPasses = () => {
      passes = playPassesForDuration(v.duration);
    };
    if (v.readyState >= 1) armPasses();
    else v.addEventListener("loadedmetadata", armPasses, { once: true });
    v.addEventListener("ended", () => {
      if (gen !== clipGen) return;
      pass += 1;
      if (pass >= passes) {
        playNext();
        return;
      }
      v.currentTime = 0;
      v.play().catch(() => playNext());
    });
    v.play().catch(() => {});
    mediaEl = v;
    mediaKind = "video";
    prefetchUpcoming();
  } else {
    startGif(name, gen).catch((err) => {
      console.warn("tv gif", err);
      if (gen === clipGen) playNext();
    });
  }
}

async function playNext() {
  const files = await loadPlaylist();
  if (!files.length) {
    disposeMedia();
    return;
  }
  await startClip(pickNext());
}

function ensure() {
  ensureTexture();
  if (!started) {
    started = true;
    playNext().catch((err) => console.warn("tv playlist", err));
  }
  return texture;
}

/** Вызвать из игрового цикла (~каждый кадр). */
export function tickTvCartoon(dt = 0.016) {
  if (!started) return;
  ensureTexture();
  if (mediaKind === "gif-static" && performance.now() / 1000 - mediaStartedAt >= GIF_STATIC_FALLBACK_SEC) {
    playNext();
  }

  if (gifPlayer && mediaKind === "gif") {
    const now = performance.now();
    if (!gifPlayer.busy && now >= gifPlayer.dueAt) {
      gifPlayer.busy = true;
      advanceGif(gifPlayer, clipGen);
    }
  }

  // GIF не перерисовывать и не заливать в GPU на каждом кадре сцены.
  let key = null;
  if (mediaKind === "gif" && gifPlayer?.frame) key = gifPlayer.frame;
  else if (mediaKind === "video" && mediaEl) key = `v:${mediaEl.currentTime}`;
  else if (mediaKind === "gif-static" && mediaEl) key = mediaEl;
  if (key && key === drawnKey) return;

  let ok = false;
  if (mediaKind === "gif" && gifPlayer?.frame) {
    ok = drawCover(gifPlayer.frame, gifPlayer.w, gifPlayer.h);
  } else if (mediaKind === "video" && mediaEl) {
    ok = drawCover(
      mediaEl,
      mediaEl.videoWidth || 0,
      mediaEl.videoHeight || 0,
    );
  } else if (mediaKind === "gif-static" && mediaEl) {
    ok = drawCover(
      mediaEl,
      mediaEl.naturalWidth || 0,
      mediaEl.naturalHeight || 0,
    );
  }
  if (ok) {
    drawnKey = key;
    if (texture) texture.needsUpdate = true;
  } else if (!playlist.length) {
    fallbackT += Math.min(0.05, Math.max(0, dt));
    drawFallback(fallbackT);
    if (texture) texture.needsUpdate = true;
  }
}

function isScreenMesh(obj) {
  if (!obj?.isMesh) return false;
  const n = String(obj.name || "");
  if (/^screen$/i.test(n) || /\bscreen\b/i.test(n)) return true;
  const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
  return mats.some((m) => m && /screen/i.test(String(m.name || "")));
}

/**
 * Повесить картинку на Screen-меш ТВ (клон сцены после loadModel).
 */
export function prepareTvModel(root, idOrFile = "") {
  if (!root) return;
  const id = String(idOrFile || "");
  if (id && !isTvCatalogId(id) && !/E0[123]|flat-screen-tv/i.test(id)) return;

  const tex = ensure();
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
