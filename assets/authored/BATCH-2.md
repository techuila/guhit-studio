# Hard surface batch

| Order | ID | Catalog W x D x H | Deliverable |
|---|---|---|---|
| 1 | refrigerator | 700 x 700 x 1750 mm | Two-door top-freezer cabinet, brushed doors and hardware |
| 2 | washing-machine | 600 x 600 x 850 mm | Top loader, glazed lid and visible drum, rear controls |
| 3 | range | 600 x 600 x 900 mm | Four gas burners, grates, oven glazing and controls |
| 4 | lavatory | 500 x 420 x 200 mm | Shallow wall-hung basin, low mixer and compact P-trap |

- Complete sources in order. No Blender execution in the sandbox.
- Only edit the user-allowed asset, pipeline and notice paths.
- Keep original +Y back, Z up; floor-center normalization is unchanged.
- Flat panels get edge bevels, never subdivision. Each new model <=35000 triangles and <1.2 MiB.
- Deterministic local 512px maps, AGPL-3.0-only. No downloaded textures.
- Review helper signatures, source topology, dimensions and registrations before handoff.
- Actual GLB sizes, applied modifier counts and appearance await the user's build.

## Source review

| ID | Conservative source triangle estimate | Inspect in previews |
|---|---|---|
| refrigerator | 11856 | Door split, recessed pulls, champagne grain, hinge caps, rear condenser |
| washing-machine | 22428 | Tinted lid transmission, visible drum rim, controls, rear hose stubs |
| range | 32644 | Burners and separate cast supports, oven glass, knobs and handle clearance |
| lavatory | 19544 | Curved bowl, glaze, mixer, overflow, exposed compact P-trap and supply stops |

- Source audit checks bevel radius bounds, closed edge incidence and winding,
  positive mesh volume, curve segments and conservative helper triangle counts.
- All four registrations use their exact script paths, AGPL-3.0-only and -Z
  exported back direction. Shared normalization enforces the catalog envelope.
- Lavatory's 200mm height is for the complete assembly, including fittings.
  The basin is shallow, the mixer is low and the trap uses an 18mm outside
  diameter tube. These are visual compromises for the fixed catalog envelope,
  not construction dimensions or a conventional full-size plumbing specification.
- Existing pack files and images still represent the previous build.

## External build and review

```sh
node scripts/assets-build.mjs --only refrigerator,washing-machine,range,lavatory
node scripts/assets-build.mjs --check
node assets/authored/preview.mjs refrigerator washing-machine range lavatory
```

Each key produces `assets/authored/preview/<key>-front.png`, `<key>-back.png`
and `<key>-detail.png` from the optimized pack GLB. The preview command refuses
to use an old Kenney model. No Blender process was launched for source validation.
