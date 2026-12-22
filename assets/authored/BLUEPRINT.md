# Authored furniture pilot

| Lane | Ownership | Deliverable |
|---|---|---|
| Orchestrator | shared.py, sofa-3.py, previews, verification | Deterministic upholstery model and reusable Blender tooling |
| Model builder | wc.py | Sculpted ceramic toilet with seat, lid and fittings |
| Pipeline builder | scripts/assets-build.mjs, NOTICE, pipeline tests | Authored source route, strict license validation and generated docs |

## Contract

- Pilot only: sofa-3 2100 x 900 x 800 mm; wc 400 x 700 x 780 mm.
- Blender coordinates: +Y back, +Z up. glTF export maps back to -Z.
- Closed floor-contact geometry; footprint centered by existing normalization.
- AGPL-3.0-only for authored work, per NOTICE; downloaded assets stay CC0.
- 15k to 40k triangles, below 1.2 MiB after meshopt optimization.
- Deterministic small image textures, no network texture dependencies.
- Two render reviews and geometry/material refinement rounds per model.
- Final preview from optimized GLB, decoded losslessly if Blender lacks meshopt.

## Review gates

1. Confirm Blender starts and repo constraints; preserve existing pack on failure.
2. Review geometry, silhouette, scale, upholstery/ceramic materials in studio renders.
3. Review exported result, strict asset checks and relevant catalog tests.

## Initial blockers

- git fetch denied access to shared .git/FETCH_HEAD outside the worktree.
- Blender 5.1.2 crashes during Metal device detection before Python starts.

## Revision after first render review

All four user-generated previews were opened and inspected before changes.

| Lane | Ownership | Revision |
|---|---|---|
| Sofa builder | sofa-3.py | Settled foam, asymmetric back cushions, raised welts, arm panels and real leg hardware |
| Toilet builder | wc.py | Broad pan shelf, fuller skirt/trapway, closed lid, contact details and supply fitting |
| Orchestrator | shared.py, preview.mjs, docs | Physical weave and grain maps, glaze, grey AgX studio, fitted perspective cameras and close-ups |

- User will execute Blender after this turn; do not launch it in the sandbox.
- Keep prior exported GLBs and previews as the review baseline.
- Source/API and geometry checks now; actual final counts and appearance after user rebuild.
