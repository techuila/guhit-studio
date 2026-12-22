# Authored furniture pilot

The next four hard-surface sources and their build/preview commands are documented
in [BATCH-2.md](BATCH-2.md): `refrigerator`, `washing-machine`, `range`, `lavatory`.
They use the same helpers and pipeline, with a 35000-triangle ceiling per model.

| Model | Contract | Status |
|---|---|---|
| sofa-3 | 2100 x 900 x 800 mm, back -Z | Revision 2 source; awaiting user build and renders |
| wc | 400 x 700 x 780 mm, back -Z | Revision 2 source; awaiting user build and renders |

The user built the initial sources outside the sandbox and supplied all four
front/back previews. They were opened and reviewed. The current scripts address
that review; existing GLBs and PNGs remain the previous build until the user
reruns the commands below. Blender is not launched in the sandbox.

## Sources

- `sofa-3.py`: welded sculpted surface grids, compressed seat foam, localized
  wrinkles, sewn piping, padded arms, rear cover seam and splayed timber legs.
- `wc.py`: subdivided continuous ceramic shell, bowl cavity and rim, moulded
  seat, closed lid, broad integrated pan shelf, fuller skirt/trapway, gaskets and supply valve.
- `shared.py`: materials, bevel/subdivision helpers, deterministic raster texture
  baking, applied modifiers, floor/size normalization, GLB export and studio.
- `preview.mjs`: reads the optimized pack GLB, decodes meshopt and expands
  quantized attributes for Blender without remeshing, then renders front, back and detail views.

Original work uses AGPL-3.0-only under the repository LICENSE and NOTICE.
Downloaded pack assets keep their CC0 terms.

## Rebuild

```sh
node scripts/assets-build.mjs --only sofa-3,wc
node scripts/assets-build.mjs --check
```

The pipeline invokes Blender if the raw GLB or its fingerprint is absent, or
when its model script or `shared.py` changes. Raw GLBs and raster textures live
under ignored `assets/raw/authored/`. `GUHIT_BLENDER` overrides the executable.
The existing scaling and meshopt stages run after export. Authored meshes keep
their topology through optimization; the build rejects models outside 15k to
40k triangles or over 1.2 MiB. Final counts and sizes require a successful build.

## Source render and visual review

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python-exit-code 1 --python assets/authored/sofa-3.py -- --preview-dir assets/authored/preview/source
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python-exit-code 1 --python assets/authored/wc.py -- --preview-dir assets/authored/preview/source
```

- Inspect front and back silhouette, upholstery sag, seams, ceramic lips,
  hardware contact and floor contact.
- Make geometry/material changes and repeat twice per model. Preserve review
  images in iteration subfolders when running these commands.
- Check the closed toilet lid gaps, broad tank shelf and varied back-cushion lean.
- Rebuild the pack after every source change.

## Render what ships

```sh
node assets/authored/preview.mjs sofa-3 wc
```

This refuses to render a Kenney entry under the authored name. It re-imports
the final optimized pack geometry, rather than rendering the authoring scene.
CPU Cycles is preferred, with Eevee fallback. Images are 1400 x 1050 in an
AgX grey studio. Full views fit the complete bounds with 12% margin; detail
views intentionally crop for surface inspection:

- `assets/authored/preview/sofa-3-front.png`
- `assets/authored/preview/sofa-3-back.png`
- `assets/authored/preview/sofa-3-detail.png`
- `assets/authored/preview/wc-front.png`
- `assets/authored/preview/wc-back.png`
- `assets/authored/preview/wc-detail.png`

The four front/back PNGs are the previous build; the two detail views will be
created by the next preview run.

## Textures

Both fabric and ceramic use deterministic 512px raster-baked base color,
roughness and tangent normal maps. The weave and glaze height fields are
sampled directly into pixels with fixed seeds. Only image texture nodes and
Principled values remain; no Blender procedural shader graph is exported.
Color and roughness use JPEG, normals PNG. Upholstery uses a 96mm tile with 3mm yarns; wood has longitudinal cylinder UVs.
The glaze remains subtle, with roughness near 0.095. Metal fittings use scalar
metalness and roughness. No textures are downloaded.

## Checks

```sh
node --test scripts/assets-build.nodetest.mjs
npm test -- src/viewer3d/scene/assets.test.ts src/viewer3d/scene/builtins.test.ts src/viewer3d/render/renderScene.test.ts src/editor2d/symbols.test.ts
cargo test -p guhit-model --offline
```
