import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { authoredTriangleRange, entrySourceProblems } from "./assets-build.mjs";

const batch = ["refrigerator", "washing-machine", "range", "lavatory"];

const authored = (key = "sofa-3", overrides = {}) => ({
  label: `model ${key}`,
  modelKey: key,
  entry: {
    file: `models/${key}.glb`,
    source: "authored",
    source_file: `assets/authored/${key}.py`,
    license: "AGPL-3.0-only",
    back_axis: "-z",
    ...overrides,
  },
});
const exists = () => true;

test("only mapped original models can use the repository license", () => {
  assert.deepEqual(entrySourceProblems(authored(), exists), []);
  assert.deepEqual(entrySourceProblems(authored("wc"), exists), []);
  assert.match(entrySourceProblems(authored("sofa-2"), exists).join("\n"), /not an approved authored model key/);
  assert.match(entrySourceProblems(authored("constructor"), exists).join("\n"), /not an approved authored model key/);
});

test("all four hard-surface IDs have exact authored paths and existing scripts", () => {
  for (const key of batch) {
    assert.deepEqual(entrySourceProblems(authored(key), (file) => fs.existsSync(new URL(`../${file}`, import.meta.url))), []);
    assert.match(entrySourceProblems(authored(key, { source_file: "assets/authored/wc.py" }), exists).join("\n"), /source_file/);
  }
});

test("hard surfaces enforce 35000 triangles while pilot limits stay unchanged", () => {
  for (const key of batch) assert.deepEqual(authoredTriangleRange(key), [1, 35000]);
  for (const key of ["sofa-3", "wc"]) assert.deepEqual(authoredTriangleRange(key), [15000, 40000]);
});

test("authored provenance requires the exact existing model script and pack path", () => {
  assert.match(entrySourceProblems(authored("wc", { source_file: "assets/authored/sofa-3.py" }), exists).join("\n"), /source_file/);
  assert.match(entrySourceProblems(authored("wc"), () => false).join("\n"), /missing authored source script/);
  assert.match(entrySourceProblems(authored("wc", { file: "models/sofa-3.glb" }), exists).join("\n"), /authored file must be/);
  assert.match(entrySourceProblems(authored("wc", { license: "CC0 1.0" }), exists).join("\n"), /not AGPL-3.0-only/);
  assert.match(entrySourceProblems(authored("wc", { back_axis: "+z" }), exists).join("\n"), /back_axis must be -z/);
});

test("HDRI, materials and downloaded components cannot use authored provenance", () => {
  const { entry } = authored();
  assert.match(entrySourceProblems({ label: "hdri", entry }, exists).join("\n"), /not an approved authored model key/);
  assert.match(entrySourceProblems({ label: "material mat-test", entry }, exists).join("\n"), /not an approved authored model key/);
  assert.match(entrySourceProblems(authored("wc", { source_url: "https://example.com/model" }), exists).join("\n"), /cannot claim downloaded sources/);
  assert.match(entrySourceProblems(authored("wc", { composed_from: [] }), exists).join("\n"), /cannot claim downloaded sources/);
});

test("downloaded entries still require CC0 and approved hosts", () => {
  const downloaded = (overrides = {}) => ({
    label: "model sofa-2",
    modelKey: "sofa-2",
    entry: { source: "kenney", license: "CC0 1.0", source_url: "https://kenney.nl/assets/furniture-kit", ...overrides },
  });
  assert.deepEqual(entrySourceProblems(downloaded()), []);
  assert.deepEqual(entrySourceProblems(downloaded({ source_url: "https://dl.polyhaven.com/model.glb" })), []);
  assert.match(entrySourceProblems(downloaded({ license: "AGPL-3.0-only" })).join("\n"), /not CC0 1.0/);
  assert.match(entrySourceProblems(downloaded({ source_url: "https://kenney.nl.example.com/model.glb" })).join("\n"), /not on/);
  assert.match(entrySourceProblems(downloaded({ source_url: "assets/authored/sofa-2.py" })).join("\n"), /not on/);
  assert.match(entrySourceProblems(downloaded({ composed_from: [{ source_url: "https://example.com/model.glb" }] })).join("\n"), /part source URL/);
});
