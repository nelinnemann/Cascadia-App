# acadrust 0.6.9 (vendored, patched) — PATCHES

This directory is a **full copy of the crates.io `acadrust` 0.6.9 crate** with one
Cascadia patch applied. It is wired through `[patch.crates-io]` in
`cascadia-workers-dwg/Cargo.toml`; no other dependency is changed.

| item | value |
|---|---|
| upstream crate | `acadrust` 0.6.9, <https://crates.io/crates/acadrust/0.6.9> |
| upstream crate file | `acadrust-0.6.9.crate` (4,393,179 B), SHA-256 `A0DCAB7F550953DFF02252A0B941A47918142097D50071311135253F0C5FD84F` |
| patch file | [`../acadrust-0.6.9-tee-fix.patch`](../acadrust-0.6.9-tee-fix.patch) (8,730 B), SHA-256 `EF0975D489751B4C8F7F0A39442CA975E78E62B1A60A5F4C1A8734349C11EEF5` |
| modified file | `src/render/tess.rs` only (applies clean with `git apply -p1`) |
| licence | MPL-2.0 (upstream `LICENSE` and `THIRD_PARTY_NOTICES.md` are kept verbatim in this directory) |

## What the patch fixes

`src/render/tess.rs::facet_cone` ruled only the first two boundary rings of a
periodic band (`push_ruled(&rings[0], &rings[1], …)`). A butt-weld tee's run
faces have three loops (two end circles plus the branch intersection loop), so
the extra loop was silently dropped and the run was faceted as funnel-shaped
half-tubes. The patch decodes every loop into cone `(angle, height)` parameters,
opens the two winding end rings at a seam that misses the holes, and
triangulates the periodic band with its trim holes
(`facet_trimmed_cone_band`, new). For the EN 10253 DN80x50 tee at tolerance
0.5 mm this changes the exported mesh from 895 triangles / 137 open boundary
edges / 54.63 cm³ to 3315 triangles / 3 open edges / 102.08 cm³, and it renders
as a tee. A Monte-Carlo volume of the intended solid is 102.54 cm³ (±0.25%).

## Blast radius (validated by `acadrust-tess-1`)

13 STD-LIB parts were converted with the deployed (unpatched) image and with the
patched crate: only the three tee drawings change; the other ten are
byte-for-byte identical in triangle count, open boundary edges and signed
volume. The patch also applies to a newer acadrust git revision but that
revision was checked to carry the same `894 → 895` defect; 0.6.9 is the pinned
dependency, hence this vendored copy.

## Updating

Regenerate this directory from the pinned crate file, re-apply the patch, and
update the two digests above; `cargo build --locked` (the worker image build)
proves the vendored path resolves. The regression script
[`cascadia-workers-dwg/scripts/check-regressions.sh`](../../scripts/check-regressions.sh)
asserts the tee triangle count and the layer-colour material values.

## Upstream PR status (2026-12-09)

* Upstream repository: <https://github.com/hakanaktt/acadrust>, default branch `main`,
  base commit `bced2a1a2a0ec0ca84bbf026a0a8f1cc295d08f9` (verified 2026-12-09).
* The tee patch is upstream-ready as a **two-commit series** on branch
  `fix/trimmed-cone-third-loop` (base `bced2a1a`):
  `4bc4994` tests(render): cover a trimmed cone band with an end-to-end trim hole (red on base),
  `5b7fa36` fix(render): tessellate trimmed cone bands with every boundary loop (green:
  `cargo test --release --features export --lib trimmed_cone_band`; whole lib suite
  2631 passed / 0 failed / 3 ignored). `git format-patch` exports:
  `%TEMP%\CascadiaPdm\agents\acadrust-tess-1\upstream-proof\patches\0001-tests-*.patch` and
  `0002-fix-*.patch`; both `git apply --check` clean on `bced2a1a`. Upstream issue draft:
  `...\upstream-proof\issues\tee-third-loop.md`; proof: `...\upstream-proof\PROOF.md`.
* U-bolt / ACIS placement composition was investigated and **does not reproduce** on
  `bced2a1a` or 0.6.9: structured and flat exports match point-for-point (ICP residual 0.0),
  and a synthetic non-identity placement composition matches the flat semantics (1e-9).
  No upstream issue. See `...\upstream-proof\issues\ubolt-placement-investigation.md`.
* A second defect is confirmed on `bced2a1a` and is **not fixed**: trimmed torus/cone faces
  emit coincident sub-micron sliver triangles, producing 312 duplicate directed welded edges
  on the LooseFlange solid, 175 on Nut-ISO-4033-M10, 176 on Collar-EN-1092-1-33 and 40 on the
  U-bolt bend (studs 0). Issue draft:
  `...\upstream-proof\issues\looseflange-seam-folding.md`; proof pack
  `...\upstream-proof\PROOF.md`.
* This vendored copy stays at the tee patch only; the winding/seam fix is not vendored or
  claimed.
* Task 4 seam-folding follow-up (duplicate directed welded edges on LooseFlange 312, Nut 175,
  Collar 176, U-bolt bend 40 at 1 µm weld) was investigated further: the duplicates are
  cross-face seam folds with exactly two incident triangles; `angled_ring` near-duplicate
  sample cleanup was tried and did not change them. No code change is vendored; the required
  fix is a tessellator seam-weld/fold repair with a synthetic non-watertight SAT fixture and
  remains open (see REPORT.md Task 4).

### 3. Trimmed torus half-band emitted on the mirrored half (0.1.2, 2026-12-09)

`facet_trimmed_torus` aligned a periodic two-ring band's second ring by rounding the
parameter difference to a whole turn (`((left[0].1 - right[0].1)/TAU).round()*TAU`), which
keeps the +pi/-pi representations distinct and can mesh the mirrored half of the band. For a
half-turn ring pair the stored loop direction now selects the neighbouring turn (same width,
opposite side); narrow bands are untouched.

Upstream branch `fix/trimmed-torus-half-band` (based on `bced2a1a`): `97abca6`
tests(render): cover the half-band side of a trimmed torus (red), `2b02fff`
fix(render): tessellate a trimmed torus half-band on the side its loops bound (green; full lib
suite 2631 passed / 0 failed / 3 ignored). Patch here:
`vendor/acadrust-0.6.9-torus-half-band.patch`; upstream patches
`.../upstream-proof/patches/0003-tests-torus-half-band.patch` and `0004-fix-*.patch`.

Effect: U-bolt DIN 3570 DN80 bend bbox becomes 118 x 12 x 87.86 mm with centroid Z +21.30
vs BricsCAD STEP +21.34, bend->stud centroid 92.08 vs 92.12 mm; duplicate directed weld
edges on the bend 40 -> 0; culled == two-sided. Tee unchanged (3,315 / 3 open edges).


### 4. Signed surface orientations for negative torus minor radius / reversed cone (0.1.3, 2026-12-09)

Two ACIS orientation sign conventions were dropped by `abs()`/an ignored flag, producing
whole-face inward normals and wrong signed volumes on several purchased parts (LooseFlange,
Collar, Nut, Elbow). Every inverted face has a **negative torus minor radius** or a cone
`cos_half_angle = -1` (all face `sense` flags are `forward`):

* `facet_torus` / `facet_trimmed_torus` use `|minor|` for geometry (correct) but the ACIS
  oriented normal scales with `sign(r)`. Restore the sign on the normal only; the loop `v`
  values are decoded from the same point set, so geometry is unchanged.
* `ConeFrame::normal_at`: a cone/cylinder whose `cos_half_angle` is -1 stores its
  parameterisation along -axis; flip the normal for those faces.

Effect on PN-010328 (mm): LooseFlange signed volume 691,362 -> 127,884 (BricsCAD STEP
127,584-127,984), Collar 260,346 -> 25,011 (STEP 25,055), Nut 635 -> 1,291 (STEP 1,293),
elbow 1,696,193 -> 97,848; all faces now point outward (material-side test 0/32 inverted),
culled vs two-sided renders match to 6 px for LooseFlange and 21 px for Collar (silhouette
rasterisation). Tee 3,315 tris/102,080 mm3 and U-bolt 25,302 mm3 unchanged.

Patch: `vendor/acadrust-0.6.9-signed-surface-normals.patch` (applies on top of patches 1-3).


### 5. Face loop / coedge chains truncated at a fixed cap (0.1.4, 2026-12-11)

The topology walkers carried hard caps that silently truncated valid chains:
`face_loops` stopped after 64 loops per face, and `loop_polyline` /
`spline_face_parameters` after 256 coedges per loop. A perforated plate's planar
face can carry more trim loops than that (63 holes plus the outer boundary), and
the outer boundary is not guaranteed to be first in the chain. When the cap cut
the outer loop, earcut received holes without their outer ring: it emitted only
62 / 341 triangles instead of ~4,000, so the whole flat face disappeared from
the mesh (a single-sided viewer then culls it), the shell stayed open, and
`orient_closed_shell` could not vote it back outward. This is the reported
`10272.dwg` defect on `Sideplade Bund f. 3MW` (handle B9B1, exported a negative
signed volume of -80.99e6 mm3) and `Sideplade Top Gear` (handle 74B, 8,151 open
welded edges: the flat faces were simply missing).

The walks now follow the complete chain and stop only on a null link or a
repeated pointer (cycle), so no legal topology is truncated:

* `face_loops`: `guard < 64` -> cycle-detected walk over the loop chain.
* `loop_polyline`: `guard < 256` -> cycle-detected walk over the coedge chain.
* `spline_face_parameters`: same coedge cap -> cycle-detected walk.

Effect on `10272.dwg` (tolerance 0.5, GLB node extras handle), before -> after:

| body | triangles | signed volume (mm3) | open welded edges |
|---|---|---|---|
| B9B1 Sideplade Bund f. 3MW | 10,380 -> 14,557 | -80,992,235 -> +7,508,691 | 4,000 -> 31 |
| 74B Sideplade Top Gear | 9,027 -> 17,451 | +4,001,942 -> +4,995,271 | 8,151 -> 19 |
| 10D21 Sideplade Top Chock (same plate, duplicated) | 18,022 -> 18,987 | +3,803,494 -> +5,037,783 | 934 -> 23 |

The two large face loops of each plate are ~4.07 mm apart (the parts are formed
sheet bodies; the 24 mm bbox includes the edge flanges), so the signed volume now
equals big-face area x sheet separation: 74B 1,225,549 mm2 x 4.07 mm = 4.99e6,
B9B1 1,848,053 mm2 x 4.07 mm = 7.52e6. The remaining 82 mesh leaves of the
drawing are unchanged in triangle count; the tee regression fixture is still
3,315 triangles / 3 open edges / 102.08 cm3.

Patch: `vendor/acadrust-0.6.9-face-loop-chain.patch` (applies on top of patches
1-4; `src/render/tess.rs` only), SHA-256
`2D887583B9BC14559ECE682239A507210A6F71B3D95434C945E70E000B5C38EC`.
Regression: `cascadia-workers-dwg/scripts/check-regressions.sh` pins the patch
digest and, with `PLATE_FIXTURE_DWG=10272.dwg`, asserts the per-handle triangle
counts, signed-volume sign/size and open-edge limits of the three plates.
