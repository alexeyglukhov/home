/**
 * Экраны мониторов/ноутбука (F10–F12): GIF из ./monitors/.
 * В расстановке — по одному ролику на экран (закрепление), круг без остановки.
 * F11: UV палитры → нормализуем в 0…1. Cover-crop 16:9; GIF через ImageDecoder.
 */
import * as THREE from "three";

const W = 640;
const H = 360;
const FRAME = 4;
const INNER_W = W - FRAME * 2;
const INNER_H = H - FRAME * 2;
const GIF_STATIC_FALLBACK_SEC = 12;
/** Крупный rw_att_inlining.gif (~56 МБ) тоже нужен на 5-й экран. */
const MAX_GIF_BYTES = 64 * 1024 * 1024;

const MONITOR_IDS = new Set(["F10", "F11", "F12"]);
const MEDIA_RE = /\.(gif|mp4|webm|mov|m4v)$/i;

function playPassesForDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return 1;
  return sec < 4 ? 2 : 1;
}

export function isMonitorCatalogId(id) {
  return MONITOR_IDS.has(String(id || ""));
}

let playlist = [];
let playlistReady = null;
/** name → ArrayBuffer | Promise<ArrayBuffer> */
const bufCache = new Map();
/** @type {Channel[]} */
const channels = [];
/** Закреплённые экраны расстановки (не превью каталога). */
let pinAssignIndex = 0;
let previewChannel = null;

function mediaUrl(name) {
  return new URL(`./monitors/${encodeURIComponent(name)}`, import.meta.url).href;
}

async function loadPlaylist() {
  if (playlistReady) return playlistReady;
  playlistReady = (async () => {
    const files = [];
    try {
      const res = await fetch("/api/monitors");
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
        const res = await fetch(new URL("./monitors/manifest.json", import.meta.url).href);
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
    const kept = [];
    for (const name of files) {
      if (!/\.gif$/i.test(name)) {
        kept.push(name);
        continue;
      }
      try {
        const res = await fetch(mediaUrl(name), { method: "HEAD" });
        const len = Number(res.headers.get("content-length") || 0);
        if (len > MAX_GIF_BYTES) {
          console.warn(
            `monitors: пропуск ${name} (${(len / 1024 / 1024).toFixed(1)} МБ > ${MAX_GIF_BYTES / 1024 / 1024} МБ)`,
          );
          continue;
        }
      } catch {
        /* оставляем — размер неизвестен */
      }
      kept.push(name);
    }
    playlist = kept;
    return kept;
  })();
  return playlistReady;
}

function fetchBuf(name) {
  const hit = bufCache.get(name);
  if (hit) return Promise.resolve(hit).then((b) => b);
  const job = fetch(mediaUrl(name))
    .then((res) => {
      if (!res.ok) throw new Error(`monitors ${res.status}`);
      return res.arrayBuffer();
    })
    .then((buf) => {
      if (buf.byteLength > MAX_GIF_BYTES) {
        bufCache.delete(name);
        throw new Error(`monitors too large ${name}`);
      }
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

function closeFrame(frame) {
  try {
    frame?.close?.();
  } catch {
    /* ignore */
  }
}

function isScreenMesh(obj) {
  if (!obj?.isMesh) return false;
  const n = String(obj.name || "");
  if (/^screen$/i.test(n) || /\bscreen\b/i.test(n)) return true;
  const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
  return mats.some((m) => m && /screen/i.test(String(m.name || "")));
}

/** Палитра/атлас: UV не покрывают 0…1 — иначе оставляем авторские (F10/F12). */
function needsUvNormalize(mesh) {
  const uv = mesh.geometry?.attributes?.uv;
  if (!uv || uv.count < 3) return true;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i);
    const v = uv.getY(i);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const spanU = maxU - minU;
  const spanV = maxV - minV;
  return spanU < 0.45 || spanV < 0.45;
}

/**
 * UV палитры (F11) сжимают картинку в точку → 0…1 по плоскости экрана.
 * V снизу вверх инвертирован: canvas (GIF сверху) + flipY=false как у ТВ.
 */
function normalizeScreenUVs(mesh) {
  const geo = mesh.geometry;
  if (!geo?.attributes?.position) return;
  if (!needsUvNormalize(mesh)) return;
  const pos = geo.attributes.position;
  const n = pos.count;
  if (n < 3 || n > 64) return;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const dx = maxX - minX;
  const dy = maxY - minY;
  const dz = maxZ - minZ;
  // Две самые длинные оси — плоскость экрана; шире → U, вторая → V.
  const spans = [
    { axis: "x", span: dx },
    { axis: "y", span: dy },
    { axis: "z", span: dz },
  ].sort((a, b) => b.span - a.span);
  const a0 = spans[0].axis;
  const a1 = spans[1].axis;
  const min0 = a0 === "x" ? minX : a0 === "y" ? minY : minZ;
  const max0 = a0 === "x" ? maxX : a0 === "y" ? maxY : maxZ;
  const min1 = a1 === "x" ? minX : a1 === "y" ? minY : minZ;
  const max1 = a1 === "x" ? maxX : a1 === "y" ? maxY : maxZ;
  const s0 = Math.max(1e-9, max0 - min0);
  const s1 = Math.max(1e-9, max1 - min1);

  const uvs = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const v0 = a0 === "x" ? pos.getX(i) : a0 === "y" ? pos.getY(i) : pos.getZ(i);
    const v1 = a1 === "x" ? pos.getX(i) : a1 === "y" ? pos.getY(i) : pos.getZ(i);
    uvs[i * 2] = (v0 - min0) / s0;
    // Инверсия V: верх экрана (max) → низ текстуры canvas при flipY=false.
    uvs[i * 2 + 1] = 1 - (v1 - min1) / s1;
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.attributes.uv.needsUpdate = true;
}

class Channel {
  constructor({ pinnedName = null, startOffset = 0 } = {}) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = this.canvas.getContext("2d", { alpha: false });
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.flipY = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.texture.generateMipmaps = true;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.pinnedName = pinnedName;
    this.playlistIndex = startOffset - 1;
    this.mediaKind = "";
    this.mediaEl = null;
    this.gifPlayer = null;
    this.mediaStartedAt = 0;
    this.fallbackT = 0;
    this.clipGen = 0;
    this._drawnKey = null;
    this.started = false;
    this.paintLetterbox();
    this.texture.needsUpdate = true;
  }

  paintLetterbox() {
    this.ctx.fillStyle = "#050505";
    this.ctx.fillRect(0, 0, W, H);
  }

  drawFrameBorder() {
    const { ctx } = this;
    ctx.strokeStyle = "#0a0a0a";
    ctx.lineWidth = FRAME * 2;
    ctx.strokeRect(FRAME, FRAME, INNER_W, INNER_H);
    ctx.fillStyle = "#050505";
    ctx.fillRect(0, 0, W, FRAME);
    ctx.fillRect(0, H - FRAME, W, FRAME);
    ctx.fillRect(0, 0, FRAME, H);
    ctx.fillRect(W - FRAME, 0, FRAME, H);
  }

  drawCover(src, iw, ih) {
    if (!src || !iw || !ih) return false;
    const scale = Math.max(INNER_W / iw, INNER_H / ih);
    const sw = INNER_W / scale;
    const sh = INNER_H / scale;
    const sx = (iw - sw) * 0.5;
    const sy = (ih - sh) * 0.5;
    this.paintLetterbox();
    this.ctx.drawImage(src, sx, sy, sw, sh, FRAME, FRAME, INNER_W, INNER_H);
    this.drawFrameBorder();
    return true;
  }

  drawFallback(t) {
    this.paintLetterbox();
    const g = this.ctx.createLinearGradient(0, FRAME, 0, H - FRAME);
    g.addColorStop(0, "#1a2230");
    g.addColorStop(1, "#0d1218");
    this.ctx.fillStyle = g;
    this.ctx.fillRect(FRAME, FRAME, INNER_W, INNER_H);
    this.ctx.fillStyle = "#c8d4e0";
    this.ctx.font = "600 22px system-ui,sans-serif";
    this.ctx.textAlign = "center";
    this.ctx.fillText("MONITOR", W * 0.5, H * 0.48);
    this.ctx.fillStyle = "#6a7a8a";
    this.ctx.font = "13px system-ui,sans-serif";
    this.ctx.fillText(
      "нет роликов в /monitors",
      W * 0.5,
      H * 0.58 + Math.sin(t * 2) * 2,
    );
    this.drawFrameBorder();
  }

  pickNext() {
    if (this.pinnedName) return this.pinnedName;
    if (!playlist.length) return null;
    this.playlistIndex = (this.playlistIndex + 1) % playlist.length;
    return playlist[this.playlistIndex];
  }

  peekNextName() {
    if (this.pinnedName) return this.pinnedName;
    if (!playlist.length) return null;
    return playlist[(this.playlistIndex + 1) % playlist.length];
  }

  prefetchUpcoming() {
    const name = this.peekNextName();
    if (!name || !/\.gif$/i.test(name)) return;
    fetchBuf(name).catch(() => {});
  }

  disposeMedia() {
    this.clipGen += 1;
    if (this.gifPlayer) {
      closeFrame(this.gifPlayer.frame);
      try {
        this.gifPlayer.decoder?.close?.();
      } catch {
        /* ignore */
      }
      this.gifPlayer = null;
    }
    if (this.mediaEl) {
      try {
        if (this.mediaEl.tagName === "VIDEO") {
          this.mediaEl.pause();
          this.mediaEl.removeAttribute("src");
          this.mediaEl.load();
        } else {
          this.mediaEl.src = "";
        }
      } catch {
        /* ignore */
      }
      this.mediaEl = null;
    }
    this.mediaKind = "";
    this._drawnKey = null;
  }

  async advanceGif(player, gen) {
    if (!player || gen !== this.clipGen) return;
    const track = player.decoder.tracks.selectedTrack;
    if (!track) return;
    const count = Math.max(1, player.frameCount || track.frameCount || 1);
    const idx = player.frameIndex;
    if (idx >= count) {
      // Закреплённый ролик — бесконечный круг.
      if (this.pinnedName) {
        player.frameIndex = 0;
      } else {
        if (player.pass === 0) {
          player.passes = playPassesForDuration(player.elapsedUs / 1_000_000);
        }
        player.pass += 1;
        if (player.pass >= player.passes) {
          player.busy = false;
          this.playNext();
          return;
        }
        player.frameIndex = 0;
      }
    }
    const frameIdx = player.frameIndex;
    try {
      const result = await player.decoder.decode({
        frameIndex: frameIdx,
        completeFramesOnly: true,
      });
      if (gen !== this.clipGen || this.gifPlayer !== player) {
        closeFrame(result.image);
        return;
      }
      closeFrame(player.frame);
      player.frame = result.image;
      player.w = result.image.displayWidth || result.image.codedWidth;
      player.h = result.image.displayHeight || result.image.codedHeight;
      const durUs = result.image.duration || 80_000;
      if (player.pass === 0 && !this.pinnedName) player.elapsedUs += durUs;
      player.dueAt = performance.now() + Math.max(40, durUs / 1000);
      player.frameIndex = frameIdx + 1;
      player.busy = false;
    } catch (err) {
      if (gen !== this.clipGen) return;
      if (err instanceof RangeError) {
        player.dueAt = performance.now() + 50;
        player.busy = false;
        return;
      }
      console.warn("monitor gif frame", err);
      player.busy = false;
      player.dueAt = performance.now() + 200;
    }
  }

  async startGif(name, gen) {
    if (typeof ImageDecoder === "undefined") {
      console.warn("monitors: ImageDecoder недоступен — GIF будет статичным");
      const img = new Image();
      img.decoding = "async";
      img.src = mediaUrl(name);
      await img.decode().catch(() => {});
      if (gen !== this.clipGen) return;
      this.mediaEl = img;
      this.mediaKind = "gif-static";
      return;
    }
    const buf = await fetchBuf(name);
    if (gen !== this.clipGen) return;
    const decoder = new ImageDecoder({ data: buf.slice(0), type: "image/gif" });
    await decoder.tracks.ready;
    try {
      await decoder.completed;
    } catch {
      /* partial ok */
    }
    if (gen !== this.clipGen) {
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
    this.gifPlayer = player;
    this.mediaKind = "gif";
    this.prefetchUpcoming();
    player.busy = true;
    await this.advanceGif(player, gen);
  }

  async startClip(name) {
    if (!name) return;
    const isVid = /\.(mp4|webm|mov|m4v)$/i.test(name);
    if (!isVid) {
      try {
        await fetchBuf(name);
      } catch (err) {
        console.warn("monitor gif prefetch", err);
        if (!this.pinnedName) this.playNext();
        return;
      }
    }
    this.disposeMedia();
    this.mediaStartedAt = performance.now() / 1000;
    const gen = this.clipGen;
    if (isVid) {
      const v = document.createElement("video");
      v.muted = true;
      v.playsInline = true;
      v.preload = "auto";
      v.crossOrigin = "anonymous";
      v.loop = !!this.pinnedName;
      v.src = mediaUrl(name);
      let passes = 1;
      let pass = 0;
      const armPasses = () => {
        passes = playPassesForDuration(v.duration);
      };
      if (v.readyState >= 1) armPasses();
      else v.addEventListener("loadedmetadata", armPasses, { once: true });
      v.addEventListener("ended", () => {
        if (gen !== this.clipGen) return;
        if (this.pinnedName) {
          v.currentTime = 0;
          v.play().catch(() => {});
          return;
        }
        pass += 1;
        if (pass >= passes) {
          this.playNext();
          return;
        }
        v.currentTime = 0;
        v.play().catch(() => this.playNext());
      });
      v.play().catch(() => {});
      this.mediaEl = v;
      this.mediaKind = "video";
      this.prefetchUpcoming();
    } else {
      this.startGif(name, gen).catch((err) => {
        console.warn("monitor gif", err);
        if (gen === this.clipGen && !this.pinnedName) this.playNext();
      });
    }
  }

  async playNext() {
    const files = await loadPlaylist();
    if (this._pinKind) {
      resolvePinnedNames(files);
    } else if (this.pinnedName == null && this._pinSlot != null && files.length) {
      this.pinnedName = files[this._pinSlot % files.length];
    }
    if (!files.length && !this.pinnedName) {
      this.disposeMedia();
      return;
    }
    const name = this.pickNext();
    this._playingName = name;
    await this.startClip(name);
  }

  ensure() {
    if (!this.started) {
      this.started = true;
      this.playNext().catch((err) => console.warn("monitor playlist", err));
    }
    return this.texture;
  }

  tick(dt = 0.016) {
    if (!this.started) return;
    if (
      this.mediaKind === "gif-static" &&
      performance.now() / 1000 - this.mediaStartedAt >= GIF_STATIC_FALLBACK_SEC
    ) {
      // Статичный fallback: у закреплённого просто перезапуск, иначе смена.
      this.playNext();
    }

    if (this.gifPlayer && this.mediaKind === "gif") {
      const now = performance.now();
      if (!this.gifPlayer.busy && now >= this.gifPlayer.dueAt) {
        this.gifPlayer.busy = true;
        this.advanceGif(this.gifPlayer, this.clipGen);
      }
    }

    // GIF 5–25 кадр/с: не рисовать и не заливать текстуру на каждом кадре сцены.
    let key = null;
    if (this.mediaKind === "gif" && this.gifPlayer?.frame) key = this.gifPlayer.frame;
    else if (this.mediaKind === "video" && this.mediaEl) key = `v:${this.mediaEl.currentTime}`;
    else if (this.mediaKind === "gif-static" && this.mediaEl) key = this.mediaEl;
    if (key && key === this._drawnKey) return;

    let ok = false;
    if (this.mediaKind === "gif" && this.gifPlayer?.frame) {
      ok = this.drawCover(this.gifPlayer.frame, this.gifPlayer.w, this.gifPlayer.h);
    } else if (this.mediaKind === "video" && this.mediaEl) {
      ok = this.drawCover(
        this.mediaEl,
        this.mediaEl.videoWidth || 0,
        this.mediaEl.videoHeight || 0,
      );
    } else if (this.mediaKind === "gif-static" && this.mediaEl) {
      ok = this.drawCover(
        this.mediaEl,
        this.mediaEl.naturalWidth || 0,
        this.mediaEl.naturalHeight || 0,
      );
    }
    if (ok) {
      this._drawnKey = key;
      this.texture.needsUpdate = true;
    } else if (!playlist.length && !this.pinnedName) {
      this.fallbackT += Math.min(0.05, Math.max(0, dt));
      this.drawFallback(this.fallbackT);
      this.texture.needsUpdate = true;
    }
  }
}

/** Отдельно стоящий 24″ в кабинете (F12). */
const STANDALONE_MONITOR_GIF = "community_image_1410992725.gif";

function isLaptopId(idOrFile) {
  const s = String(idOrFile || "");
  return /\bF10\b/i.test(s) || /laptop|15-6-inch/i.test(s);
}

function isStandaloneMonitorId(idOrFile) {
  const s = String(idOrFile || "");
  return /\bF12\b/i.test(s) || /24-inch|desktop-monitor/i.test(s);
}

/**
 * База: мониторы → files[0..nM), ноутбуки → files[nM..).
 * Закрепление наоборот: ролики с ноутбуков на мониторы и наоборот.
 * F12 (отдельный) всегда — community_image_1410992725.gif.
 */
function resolvePinnedNames(files) {
  if (!files.length) return;
  const forced =
    files.find((f) => f === STANDALONE_MONITOR_GIF) || STANDALONE_MONITOR_GIF;
  const rest = files.filter((f) => f !== forced);
  const pool = rest.length ? rest : files;

  const mCh = channels.filter((c) => c._pinKind === "monitor");
  const lCh = channels.filter((c) => c._pinKind === "laptop");
  const sCh = channels.filter((c) => c._pinKind === "standalone");

  sCh.forEach((ch) => {
    ch.pinnedName = forced;
  });

  const nM = Math.max(1, mCh.length);
  const monPool = pool.slice(0, nM);
  const lapPool = pool.slice(nM);
  const forMonitors = lapPool.length ? lapPool : pool;
  const forLaptops = monPool.length ? monPool : pool;
  mCh.forEach((ch, i) => {
    ch.pinnedName = forMonitors[i % forMonitors.length];
  });
  lCh.forEach((ch, i) => {
    ch.pinnedName = forLaptops[i % forLaptops.length];
  });
}

function getPreviewChannel() {
  if (!previewChannel) {
    previewChannel = new Channel({ startOffset: 0 });
    channels.push(previewChannel);
    previewChannel.ensure();
  }
  return previewChannel;
}

function nextPinnedChannel(idOrFile = "") {
  const slot = pinAssignIndex;
  pinAssignIndex += 1;
  const ch = new Channel({ startOffset: slot });
  ch._pinSlot = slot;
  if (isStandaloneMonitorId(idOrFile)) ch._pinKind = "standalone";
  else if (isLaptopId(idOrFile)) ch._pinKind = "laptop";
  else ch._pinKind = "monitor";
  channels.push(ch);
  refreshPinnedChannels();
  return ch;
}

let refreshPinsTimer = null;
let refreshPinsEpoch = 0;
function refreshPinnedChannels() {
  refreshPinsEpoch += 1;
  const epoch = refreshPinsEpoch;
  clearTimeout(refreshPinsTimer);
  refreshPinsTimer = setTimeout(() => {
    loadPlaylist()
      .then((files) => {
        if (epoch !== refreshPinsEpoch) return;
        resolvePinnedNames(files);
        for (const c of channels) {
          if (!c._pinKind || !c.pinnedName) continue;
          if (!c.started) {
            c.ensure();
            continue;
          }
          if (c._playingName === c.pinnedName) continue;
          c._playingName = c.pinnedName;
          c.startClip(c.pinnedName).catch((err) => console.warn("monitor pin swap", err));
        }
      })
      .catch((err) => console.warn("monitor pins", err));
  }, 40);
}

/** Вызвать из игрового цикла (~каждый кадр). */
export function tickMonitorCartoon(dt = 0.016) {
  for (const ch of channels) ch.tick(dt);
}

/**
 * Повесить картинку на Screen-меш монитора/ноутбука.
 * opts.preview — каталог: общий канал, не занимает слоты расстановки.
 */
export function prepareMonitorModel(root, idOrFile = "", opts = {}) {
  if (!root) return;
  const id = String(idOrFile || "");
  if (
    id &&
    !isMonitorCatalogId(id) &&
    !/F1[012]|laptop|monitor|27-inch|24-inch|15-6-inch/i.test(id)
  ) {
    return;
  }

  const preview = !!opts.preview;
  root.traverse((obj) => {
    if (!isScreenMesh(obj)) return;
    if (obj.userData?.monitorScreen) return;
    normalizeScreenUVs(obj);
    const ch = preview ? getPreviewChannel() : nextPinnedChannel(id);
    const tex = ch.texture;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const next = mats.map((src) => {
      if (!src) return src;
      if (src.userData?.monitorCartoon) return src;
      const m = src.clone();
      m.userData = { ...(src.userData || {}), monitorCartoon: true };
      m.map = tex;
      m.emissiveMap = tex;
      m.emissive = new THREE.Color(0xffffff);
      m.emissiveIntensity = 0.95;
      m.color = new THREE.Color(0xffffff);
      m.roughness = 0.22;
      m.metalness = 0.05;
      if ("specularIntensity" in m) m.specularIntensity = 0.2;
      m.transparent = false;
      m.opacity = 1;
      m.needsUpdate = true;
      return m;
    });
    obj.material = Array.isArray(obj.material) ? next : next[0];
    obj.userData = { ...(obj.userData || {}), monitorScreen: true };
  });
}
