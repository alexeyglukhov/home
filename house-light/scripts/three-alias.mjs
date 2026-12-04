/** Node loader: resolve bare "three" to vendor build. */
import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const threeUrl = pathToFileURL(join(root, "vendor/three.module.js")).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "three") {
    return nextResolve(threeUrl, context);
  }
  // browser cache-bust ?v=N — в Node убрать query
  const q = specifier.indexOf("?");
  if (q > 0 && /\.\w+$/.test(specifier.slice(0, q))) {
    return nextResolve(specifier.slice(0, q), context);
  }
  return nextResolve(specifier, context);
}
