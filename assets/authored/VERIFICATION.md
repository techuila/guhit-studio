# Authored models: verification

State on 2026-12-22. Six catalog models are authored Blender scripts in this
folder, built with Blender 5.1.2 outside the Codex sandbox (Blender crashes
inside it) and optimized by `scripts/assets-build.mjs`.

## Built models

Figures are from `public/assets/pack/manifest.json` after the build.

| Key | Triangles | Bytes | Limit check |
|---|---|---|---|
| sofa-3 | 34,828 | 837,256 | Under 35,000 triangles and 1.2 MB |
| wc | 33,516 | 222,016 | Pass |
| refrigerator | 13,264 | 111,420 | Pass |
| washing-machine | 28,700 | 201,388 | Pass |
| range | 33,444 | 229,820 | Pass |
| lavatory | 20,344 | 137,168 | Pass |

## Checks

| Check | Result |
|---|---|
| `node scripts/assets-build.mjs --check` | Pass: 107 files, 111 catalog keys, 67 model entries |
| `node --test scripts/assets-build.nodetest.mjs` | 6 passed, 0 failed |
| Front, back and detail previews of the optimized pack GLB (`preview.mjs`) | Rendered for all six; sofa-3 and wc reviewed closely |
| Each model placed in the app's 3D view | Looked at from the front in the live view |
| Path traced render of each model | Not done |

## Changes made after authoring

- `range.py` and `washing-machine.py` first built at 44,500 and 42,428
  triangles, over the limit. Segment and vertex counts were lowered (burner and
  grate rings, deck bevel, flame ports, drum and its perforations) to reach the
  figures above. The previews were rendered again after that.

## Not covered

- The other 13 low-poly furniture blocks are still the old models.
- The preview PNGs and Blender's `__pycache__` are build output and are not
  kept in git. Regenerate previews with the commands in `README.md`.
