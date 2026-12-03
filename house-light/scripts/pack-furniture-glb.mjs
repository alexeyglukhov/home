#!/usr/bin/env node
/**
 * Склеить все GLB из catalog.json в furniture/furn-pack.bin (HLFP v1)
 * + манифест furn-pack.json (count, bytes, sha256, glbV).
 *
 *   node house-light/scripts/pack-furniture-glb.mjs
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CATALOG = path.join(ROOT, "furniture", "catalog.json");
const FURN = path.join(ROOT, "furniture");
const OUT_BIN = path.join(FURN, "furn-pack.bin");
const OUT_JSON = path.join(FURN, "furn-pack.json");

/** Должен совпадать с FURN_GLB_V в furniture-tour-place.js (cache bust). */
const GLB_V = 16;

const MAGIC = Buffer.from("HLFP", "ascii");

function main() {
  const catalog = JSON.parse(fs.readFileSync(CATALOG, "utf8"));
  const items = Array.isArray(catalog.items) ? catalog.items : [];
  const seen = new Set();
  const entries = [];
  for (const it of items) {
    const file = it?.file;
    if (!file || seen.has(file)) continue;
    seen.add(file);
    const abs = path.join(FURN, file);
    if (!fs.existsSync(abs)) {
      console.warn("skip missing", file);
      continue;
    }
    const data = fs.readFileSync(abs);
    entries.push({ file, data });
  }

  const pathBufs = entries.map((e) => Buffer.from(e.file, "utf8"));
  // magic(4) + ver(4) + count(4) + entries(pathLen+path+size)
  let headerLen = 4 + 4 + 4;
  for (const pb of pathBufs) headerLen += 2 + pb.length + 4;

  const blobs = entries.map((e) => e.data);
  const dataLen = blobs.reduce((s, b) => s + b.length, 0);
  const total = headerLen + dataLen;
  const out = Buffer.allocUnsafe(total);
  let o = 0;
  MAGIC.copy(out, o); o += 4;
  out.writeUInt32LE(1, o); o += 4; // ver
  out.writeUInt32LE(entries.length, o); o += 4;
  for (let i = 0; i < entries.length; i++) {
    const pb = pathBufs[i];
    out.writeUInt16LE(pb.length, o); o += 2;
    pb.copy(out, o); o += pb.length;
    out.writeUInt32LE(blobs[i].length, o); o += 4;
  }
  for (const b of blobs) {
    b.copy(out, o);
    o += b.length;
  }
  if (o !== total) throw new Error(`pack size mismatch ${o} vs ${total}`);

  fs.writeFileSync(OUT_BIN, out);
  const sha256 = crypto.createHash("sha256").update(out).digest("hex");
  const man = {
    v: 1,
    format: "HLFP",
    glbV: GLB_V,
    count: entries.length,
    bytes: total,
    sha256,
    updated: new Date().toISOString(),
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(man, null, 2) + "\n");
  console.log(
    `furn-pack: ${entries.length} models, ${(total / (1024 * 1024)).toFixed(2)} MiB, sha256=${sha256.slice(0, 12)}… glbV=${GLB_V}`,
  );
}

main();
