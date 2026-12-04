/**
 * CDP: три URL-позы → живое SDF-поле + шаги debugSlide → JSON.
 * node scripts/dump-nav-pose-maps.mjs
 */
import WebSocket from "../node_modules/ws/index.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "nav-maps");

function connect(u) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(u);
    ws.once("open", () => res(ws));
    ws.once("error", rej);
  });
}
function rpc(ws) {
  let id = 0;
  const pending = new Map();
  ws.on("message", (m) => {
    const msg = JSON.parse(m);
    if (msg.id != null && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });
  return (method, params = {}) =>
    new Promise((res) => {
      const mid = ++id;
      pending.set(mid, res);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const poses = [
  {
    id: "A",
    pose: "12.094,4.018 yaw=-71.58",
    url: "http://127.0.0.1:8766/?variants=v31d&tour=1&pose=12.094%2C4.018%2C1.815%2C-71.58%2C-3.50%2C5&fov=66&date=2026-09-23&time=18%3A07&style=roof-d",
  },
  {
    id: "B",
    pose: "7.116,6.065 yaw=12.25",
    url: "http://127.0.0.1:8766/?variants=v31d&tour=1&pose=7.116%2C6.065%2C1.815%2C12.25%2C-13.71%2C5&fov=66&date=2026-09-23&time=18%3A32&style=roof-d",
  },
  {
    id: "C",
    pose: "8.173,6.565 yaw=-145.06",
    url: "http://127.0.0.1:8766/?variants=v31d&tour=1&pose=8.173%2C6.565%2C1.815%2C-145.06%2C-14.34%2C5&fov=66&date=2026-09-23&time=18%3A56&style=roof-d",
  },
];

const list = await (await fetch("http://127.0.0.1:9225/json/list")).json();
const page = list.find((t) => t.type === "page" && t.url.includes("8766"));
if (!page) throw new Error("no CDP page on :9225");
const ws = await connect(page.webSocketDebuggerUrl);
const send = rpc(ws);
await send("Runtime.enable");
await send("Page.enable");

async function ev(expr) {
  const r = await send("Runtime.evaluate", {
    expression: expr,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.result?.exceptionDetails) {
    throw new Error(JSON.stringify(r.result.exceptionDetails));
  }
  return r.result?.result?.value;
}

fs.mkdirSync(OUT, { recursive: true });

for (const pose of poses) {
  await send("Page.navigate", { url: `${pose.url}&_navmap=${Date.now()}` });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    const s = await ev(`(() => {
      const t = window.__house && window.__house.tour && window.__house.tour();
      if (!t || !t.active) return null;
      if (typeof t.debugSampleSdf !== "function") return { wait: "no-sdf-api" };
      return { furn: window.__house.tourFurnObstacleCount?.() ?? -1, ok: true };
    })()`);
    if (s?.wait) {
      if (i === 25) console.log(pose.id, s.wait);
      continue;
    }
    if (s?.ok && (s.furn > 0 || i > 40)) {
      ready = true;
      console.log(pose.id, "ready furn=", s.furn);
      break;
    }
  }
  if (!ready) {
    console.log(pose.id, "NOT READY");
    continue;
  }

  const idLit = JSON.stringify(pose.id);
  const poseLit = JSON.stringify(pose.pose);
  const data = await ev(`(() => {
    const t = window.__house.tour();
    const p = t.getPose();
    const yaw = p.yaw;
    const fx = Math.sin(yaw), fy = Math.cos(yaw);
    const step = 0.08;
    const steps = [];
    let x = p.east, y = p.north;
    for (let i = 0; i < 60; i++) {
      const wx = fx * step, wy = fy * step;
      const sdf0 = t.debugSampleSdf(x, y);
      const g = t.debugSampleGrad(x, y);
      const r = t.debugSlide(x, y, wx, wy);
      steps.push({
        i,
        x: +x.toFixed(4), y: +y.toFixed(4),
        sdf: +sdf0.toFixed(4),
        grad: [+g[0].toFixed(4), +g[1].toFixed(4)],
        wish: [+wx.toFixed(4), +wy.toFixed(4)],
        move: [+(r.x - x).toFixed(4), +(r.y - y).toFixed(4)],
        slid: !!r.slid,
        moved: +r.moved.toFixed(4),
        nx: +r.x.toFixed(4), ny: +r.y.toFixed(4),
      });
      x = r.x; y = r.y;
      if (i > 10 && r.moved < 0.0015) break;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const s of steps) {
      minX = Math.min(minX, s.x, s.nx); maxX = Math.max(maxX, s.x, s.nx);
      minY = Math.min(minY, s.y, s.ny); maxY = Math.max(maxY, s.y, s.ny);
    }
    const pad = 1.2;
    minX -= pad; maxX += pad; minY -= pad; maxY += pad;
    const res = 0.02;
    const cols = Math.ceil((maxX - minX) / res) + 1;
    const rows = Math.ceil((maxY - minY) / res) + 1;
    const sdf = new Array(rows * cols);
    for (let iy = 0; iy < rows; iy++) {
      for (let ix = 0; ix < cols; ix++) {
        sdf[iy * cols + ix] = +t.debugSampleSdf(minX + ix * res, minY + iy * res).toFixed(4);
      }
    }
    const snap = t.debugNavMask();
    return {
      id: ${idLit},
      urlPose: ${poseLit},
      start: { e: p.east, n: p.north, yaw, fx, fy },
      step, res, minX, minY, maxX, maxY, cols, rows, sdf, steps,
      mask: { cell: snap.cell, radiusM: snap.radiusM },
      furn: window.__house.tourFurnObstacleCount(),
      skin: snap.radiusM,
    };
  })()`);

  const outPath = path.join(OUT, `${pose.id}-live.json`);
  fs.writeFileSync(outPath, JSON.stringify(data));
  console.log(
    "wrote",
    outPath,
    "steps",
    data.steps.length,
    "grid",
    data.cols,
    "x",
    data.rows,
    "start",
    data.start.e.toFixed(3),
    data.start.n.toFixed(3),
  );
}

ws.close();
console.log("done");
