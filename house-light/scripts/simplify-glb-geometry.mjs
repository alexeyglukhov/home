#!/usr/bin/env node
/**
 * Geometry-only simplify для тяжёлых GLB (экскурсия FPS).
 * Материалы/текстуры не трогаем (важно для машин PBR SpecGloss).
 * join/instance не используем.
 *
 *   node house-light/scripts/simplify-glb-geometry.mjs
 *   node house-light/scripts/simplify-glb-geometry.mjs --dry-run
 *   node house-light/scripts/simplify-glb-geometry.mjs --only=Y01,F22
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// createRequire: запасной путь к CLI, если /tmp/gltf-turtle недоступен
const ROOT = path.resolve(__dirname, "..");
const FURN_MODELS = path.join(ROOT, "furniture", "models");
const CARS = [
  path.join(ROOT, "models", "geely-coolray.glb"),
  path.join(ROOT, "models", "mazda-cx5.glb"),
];

const dryRun = process.argv.includes("--dry-run");
const onlyArg = process.argv.find((a) => a.startsWith("--only="));
const only = onlyArg
  ? new Set(onlyArg.slice("--only=".length).split(",").map((s) => s.trim()).filter(Boolean))
  : null;

/** Порог: кандидаты из аудита / явный список. */
const FURN_CANDIDATES = [
  "F22", "F03", "F09", "D01", "A01", "F05", "D07", "F08", "D04", "X03",
];

function isCarId(id) {
  return /^(Y0\d|geely|mazda)/i.test(id);
}

function ratioForId(id) {
  // Машины — умеренно (до проверки G/W: иначе «geely» ловится как G).
  if (isCarId(id)) return 0.60;
  // Шкафы/стеллажи каталога — мягче (полки): только короткие ID вроде G07, W04.
  if (/^[GWL]\d/i.test(id)) return 0.75;
  return 0.50;
}

function errorForId(id) {
  if (isCarId(id)) return 0.001;
  if (/^[GWL]\d/i.test(id)) return 0.0005;
  return 0.001;
}

function fmt(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function findCli() {
  const require = createRequire(import.meta.url);
  const tryPaths = [
    "/tmp/gltf-turtle/node_modules/@gltf-transform/cli/bin/cli.js",
    path.join(ROOT, "node_modules/@gltf-transform/cli/bin/cli.js"),
  ];
  for (const p of tryPaths) {
    if (fs.existsSync(p)) return ["node", p];
  }
  return ["npx", "--yes", "@gltf-transform/cli@4.2.1"];
}

const CLI = findCli();

function runCli(args) {
  if (dryRun) {
    console.log(`[dry-run] ${CLI.concat(args).join(" ")}`);
    return true;
  }
  const r = spawnSync(CLI[0], CLI.slice(1).concat(args), { stdio: "inherit", shell: false });
  return r.status === 0;
}

async function countTris(file) {
  let NodeIO, ALL_EXTENSIONS, MeshoptDecoder;
  try {
    ({ NodeIO } = await import("/tmp/gltf-turtle/node_modules/@gltf-transform/core/dist/index.modern.js"));
    ({ ALL_EXTENSIONS } = await import("/tmp/gltf-turtle/node_modules/@gltf-transform/extensions/dist/index.modern.js"));
    ({ MeshoptDecoder } = await import("/tmp/gltf-turtle/node_modules/meshoptimizer/meshopt_decoder.mjs"));
  } catch {
    try {
      ({ NodeIO } = await import("@gltf-transform/core"));
      ({ ALL_EXTENSIONS } = await import("@gltf-transform/extensions"));
      ({ MeshoptDecoder } = await import("meshoptimizer"));
    } catch (err) {
      console.warn("countTris skip", err.message);
      return null;
    }
  }
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
    "meshopt.decoder": MeshoptDecoder,
  });
  const doc = await io.read(file);
  let tris = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      const pos = prim.getAttribute("POSITION");
      if (idx) tris += idx.getCount() / 3;
      else if (pos) tris += pos.getCount() / 3;
    }
  }
  return Math.round(tris);
}

function realPath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * weld → simplify → meshopt (без webp).
 * Исходник сохраняется в /tmp/glb-simplify-bak/ на случай отката.
 */
async function simplifyFile(filePath, id) {
  const abs = realPath(filePath);
  if (!fs.existsSync(abs)) {
    console.warn("missing", filePath);
    return { ok: false };
  }
  const beforeSize = fs.statSync(abs).size;
  const beforeTris = await countTris(abs);
  const ratio = ratioForId(id);
  const error = errorForId(id);

  const bakDir = path.join(os.tmpdir(), "glb-simplify-bak");
  fs.mkdirSync(bakDir, { recursive: true });
  const bak = path.join(bakDir, path.basename(abs));
  if (!dryRun && !fs.existsSync(bak)) {
    fs.copyFileSync(abs, bak);
  }

  const mid = path.join(os.tmpdir(), `glb-simp-mid-${process.pid}-${path.basename(abs)}`);
  const out = path.join(os.tmpdir(), `glb-simp-out-${process.pid}-${path.basename(abs)}`);
  try {
    console.log(`\n=== ${id}  ratio=${ratio} error=${error}  ${fmt(beforeSize)}  tris=${beforeTris ?? "?"}`);
    if (!runCli(["weld", abs, mid])) return { ok: false, beforeSize, beforeTris };
    if (!runCli(["simplify", mid, mid, "--ratio", String(ratio), "--error", String(error)])) {
      return { ok: false, beforeSize, beforeTris };
    }
    // Снова meshopt (геометрия изменилась; материалы не трогаем).
    if (!runCli(["meshopt", mid, out, "--level", "medium"])) {
      return { ok: false, beforeSize, beforeTris };
    }
    if (dryRun) return { ok: true, beforeSize, beforeTris, afterSize: beforeSize, afterTris: beforeTris };
    const afterSize = fs.statSync(out).size;
    fs.renameSync(out, abs);
    const afterTris = await countTris(abs);
    console.log(
      `OK  ${fmt(beforeSize)} → ${fmt(afterSize)}  tris ${beforeTris ?? "?"} → ${afterTris ?? "?"}  bak=${bak}`,
    );
    return { ok: true, beforeSize, afterSize, beforeTris, afterTris, bak };
  } finally {
    for (const p of [mid, out]) {
      try { fs.unlinkSync(p); } catch { /* ignore */ }
    }
  }
}

async function main() {
  const jobs = [];
  // Машины (Y01/Y02 — symlink на эти файлы).
  for (const car of CARS) {
    const id = path.basename(car, ".glb");
    if (only && !only.has(id) && !only.has(id === "geely-coolray" ? "Y01" : "Y02")) continue;
    jobs.push({ file: car, id });
  }
  for (const id of FURN_CANDIDATES) {
    if (only && !only.has(id)) continue;
    jobs.push({ file: path.join(FURN_MODELS, `${id}.glb`), id });
  }

  // Dedup по realpath (Y01 → geely).
  const seen = new Set();
  const uniq = [];
  for (const j of jobs) {
    const rp = realPath(j.file);
    if (seen.has(rp)) continue;
    seen.add(rp);
    uniq.push(j);
  }

  console.log(`simplify-glb-geometry: ${uniq.length} files${dryRun ? " (dry-run)" : ""}`);
  const results = [];
  for (const j of uniq) {
    results.push({ ...j, ...(await simplifyFile(j.file, j.id)) });
  }
  const ok = results.filter((r) => r.ok);
  const fail = results.filter((r) => !r.ok);
  console.log(`\nDone: ${ok.length} ok, ${fail.length} fail`);
  if (fail.length) {
    for (const f of fail) console.warn("FAIL", f.id, f.file);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
