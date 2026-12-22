#!/usr/bin/env node
// Render front, back and detail views of the shipping GLB.
// Meshopt is decoded for Blender interoperability; shared.py names all views.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require_ = createRequire(import.meta.url);
function resolvePnpm(pkg) {
  const store = path.join(ROOT, "node_modules", ".pnpm");
  const prefix = pkg.replace("/", "+") + "@";
  const dir = fs.readdirSync(store).find((name) => name.startsWith(prefix));
  if (!dir) throw new Error(`Cannot find ${pkg}; run pnpm install first.`);
  return import(pathToFileURL(require_.resolve(pkg, { paths: [path.join(store, dir, "node_modules")] })).href);
}

const keys = process.argv.slice(2);
if (!keys.length) keys.push("sofa-3", "wc");
const supported = ["sofa-3", "wc", "refrigerator", "washing-machine", "range", "lavatory"];
if (keys.some((key) => !supported.includes(key))) throw new Error(`Preview keys must be one of ${supported.join(", ")}.`);
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "public/assets/pack/manifest.json"), "utf8"));
for (const key of keys) {
  if (manifest.models[key]?.source !== "authored") throw new Error(`${key}: pack still contains ${manifest.models[key]?.source}; build the authored model before previewing.`);
}
const [{ NodeIO }, { ALL_EXTENSIONS }, { dequantize }, { MeshoptDecoder }] = await Promise.all([
  resolvePnpm("@gltf-transform/core"), resolvePnpm("@gltf-transform/extensions"),
  resolvePnpm("@gltf-transform/functions"), resolvePnpm("meshoptimizer"),
]);
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
const temp = path.join(ROOT, "assets/raw/authored/preview");
fs.mkdirSync(temp, { recursive: true });
for (const key of keys) {
  const source = path.join(ROOT, "public/assets/pack", manifest.models[key].file);
  const doc = await io.read(source);
  // Lossless meshopt decode has already happened in NodeIO. Dequantize only
  // expands the shipping integer attributes to floats, with no remeshing.
  for (const ext of doc.getRoot().listExtensionsUsed()) {
    if (ext.extensionName === "EXT_meshopt_compression") ext.dispose();
  }
  await doc.transform(dequantize());
  const decoded = path.join(temp, `${key}.glb`);
  await io.write(decoded, doc);
  try {
    execFileSync(process.env.GUHIT_BLENDER ?? "/Applications/Blender.app/Contents/MacOS/Blender", [
      "-b", "--factory-startup", "--python-exit-code", "1",
      "--python", path.join(ROOT, "assets/authored/shared.py"), "--",
      "--import-glb", decoded, "--key", key,
      "--preview-dir", path.join(ROOT, "assets/authored/preview"),
    ], { cwd: ROOT, stdio: "inherit" });
    for (const view of ["front", "back", "detail"]) {
      const output = path.join(ROOT, "assets/authored/preview", `${key}-${view}.png`);
      if (!fs.existsSync(output)) throw new Error(`Blender did not create ${output}`);
    }
  } finally {
    fs.rmSync(decoded, { force: true });
  }
}
