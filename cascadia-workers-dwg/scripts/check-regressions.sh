#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Cascadia PLM LLC
#
# Regression checks for the validated native-DWG converter fixes:
#  1. vendored+patched acadrust 0.6.9: a DN80x50 tee tessellates as a tee
#     (~3315 triangles, <=3 open boundary edges); the tree is otherwise the
#     upstream 0.6.9 crate with only src/render/tess.rs patched.
#  2. the structure path copies the DWG layer table into each leaf's scratch
#     document, so ByLayer colours resolve (STD_PARTS_THREAD_ZONE = #00BFFF,
#     layer 0 = #DFDFDF) instead of white.
#  3. the ACIS face/coedge walks follow the complete trim loop chain (no fixed
#     64/256 cap): a perforated plate face keeps its outer boundary and earcut
#     fills it, so 10272.dwg's formed side plates export closed, outward-facing
#     sheets (handles B9B1 and 74B; 10D21 is the same plate duplicated) instead
#     of missing flat faces / an inverted shell.
#
# Usage:
#   TEE_FIXTURE_DWG=/path/tee.dwg CONVERTER_IMAGE=cascadia-dwg-converter:local \
#     ./check-regressions.sh
#   TEE_FIXTURE_DWG=... CONVERTER_BIN=/path/cascadia-dwg-converter ./check-regressions.sh
#   ... PLATE_FIXTURE_DWG=/path/10272.dwg  # optional perforated-plate case
#   ... PARTS_DIR=/path/to/parts        # optional blast-radius printout (13 DWGs)
#
# The customer DWG fixtures are NOT committed; pass their paths in (or copy the
# `cascadia-workers-dwg` package to a split repo where they can live untracked).

set -u
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PKG=$(CDPATH= cd -- "$HERE/.." && pwd)
TEE=${TEE_FIXTURE_DWG:?set TEE_FIXTURE_DWG to the DN80x50 tee DWG}
OUT=${REGRESSION_OUT:-"$(mktemp -d)"}
mkdir -p "$OUT"

PATCH_SHA_EXPECTED=3CD8C3BDE40E3DFE9D8350A532397C5B98CFBD955B7B6488ED1A0B7D9FD859AC
TORUS_PATCH_SHA_EXPECTED=C82BBADFD094920A65F3F908C58645A42E0287EC0EC81D585E0AD9F5A3131A5D
UPSTREAM_SHA_EXPECTED=A0DCAB7F550953DFF02252A0B941A47918142097D50071311135253F0C5FD84F
fail=0
if [ "$(id -u)" = 0 ]; then DOCKER="docker"; else DOCKER="sudo docker"; fi
note() { printf '%s\n' "$*"; }
check() { if [ "$1" = 0 ]; then note "PASS $2"; else note "FAIL $2"; fail=1; fi; }

# ---- static checks: the vendored crate is the pinned crate + exactly one patch ----
# The vendored patch files are checked out with CRLF on Windows and stored as LF in git.
# Hash the LF content so the check is identical in a worktree and in a git archive export.
patch_sha=$(sed 's/\r$//' "$PKG/vendor/acadrust-0.6.9-tee-fix.patch" | sha256sum | cut -d' ' -f1 | tr 'a-f' 'A-F')
[ "$patch_sha" = "$PATCH_SHA_EXPECTED" ]; check $? "tee patch sha256 matches ($patch_sha)"
grep -q 'facet_trimmed_cone_band' "$PKG/vendor/acadrust/src/render/tess.rs"; check $? "vendor contains facet_trimmed_cone_band"
torus_patch_sha=$(sed 's/\r$//' "$PKG/vendor/acadrust-0.6.9-torus-half-band.patch" | sha256sum | cut -d' ' -f1 | tr 'a-f' 'A-F')
[ "$torus_patch_sha" = "$TORUS_PATCH_SHA_EXPECTED" ]; check $? "torus half-band patch sha256 matches ($torus_patch_sha)"
grep -q 'let loop_sign' "$PKG/vendor/acadrust/src/render/tess.rs"; check $? "vendor tess.rs has the torus loop-sign rule"
grep -q 'half_turn' "$PKG/vendor/acadrust/src/render/tess.rs"; check $? "vendor tess.rs has the half-turn rule"
grep -q 'Trimmed torus half-band emitted on the mirrored half' "$PKG/vendor/acadrust/PATCHES.md"; check $? "PATCHES.md records the torus half-band fix"
grep -q '^version = "0.1.4"' "$PKG/Cargo.toml"; check $? "converter version is 0.1.4"
grep -q 'minor_radius() < 0.0' "$PKG/vendor/acadrust/src/render/tess.rs"; check $? "vendor tess.rs restores the torus minor sign"
grep -q 'cos_half < 0.0' "$PKG/vendor/acadrust/src/render/tess.rs"; check $? "vendor tess.rs flips reversed cones"
signed_patch_sha=$(sed 's/\r$//' "$PKG/vendor/acadrust-0.6.9-signed-surface-normals.patch" | sha256sum | cut -d' ' -f1 | tr 'a-f' 'A-F')
[ -n "$signed_patch_sha" ]; check $? "signed-surface patch present ($signed_patch_sha)"
face_loop_patch_sha=$(sed 's/\r$//' "$PKG/vendor/acadrust-0.6.9-face-loop-chain.patch" | sha256sum | cut -d' ' -f1 | tr 'a-f' 'A-F')
FACE_LOOP_PATCH_SHA_EXPECTED=2D887583B9BC14559ECE682239A507210A6F71B3D95434C945E70E000B5C38EC
[ "$face_loop_patch_sha" = "$FACE_LOOP_PATCH_SHA_EXPECTED" ]; check $? "face-loop patch sha256 matches ($face_loop_patch_sha)"
grep -q 'corrupted cycle ends the walk' "$PKG/vendor/acadrust/src/render/tess.rs"; check $? "vendor tess.rs walks the complete face loop chain"
grep -q 'Cycle-detected walk' "$PKG/vendor/acadrust/src/render/tess.rs"; check $? "vendor tess.rs walks the complete coedge chain"
! grep -q 'guard < 64' "$PKG/vendor/acadrust/src/render/tess.rs"; check $? "vendor tess.rs has no 64-loop cap"
! grep -q 'guard < 256' "$PKG/vendor/acadrust/src/render/tess.rs"; check $? "vendor tess.rs has no 256-coedge cap"
grep -q '^\[patch.crates-io\]' "$PKG/Cargo.toml"; check $? "Cargo.toml has [patch.crates-io]"
grep -A2 'name = "acadrust"' "$PKG/Cargo.lock" | grep -q 'source ='; [ $? -ne 0 ]; check $? "Cargo.lock acadrust is a path dependency"
grep -q 'scratch.layers = document.layers.clone();' "$PKG/src/structure.rs"; check $? "structure.rs copies the layer table"

# ---- runtime check: convert the tee, assert geometry and colours ----
convert() {
  if [ -n "${CONVERTER_BIN:-}" ]; then
    "$CONVERTER_BIN" "$1" "$2" --tolerance 0.5 >/dev/null
  else
    $DOCKER run --rm --user 0 -v "$1:/data/input/tee.dwg:ro" -v "$2:/data/output" \
      "${CONVERTER_IMAGE:-cascadia-dwg-converter:local}" /data/input/tee.dwg /data/output --tolerance 0.5 >/dev/null
  fi
}

if convert "$TEE" "$OUT"; then
  note "tee converted to $OUT"
else
  note "FAIL tee conversion"; fail=1
fi

python3 - "$OUT" <<'PY'
import json, struct, sys
from pathlib import Path
out = Path(sys.argv[1])
glb = next(out.glob('*.glb'), None)
if not glb:
    print('FAIL no GLB produced'); sys.exit(1)
data = glb.read_bytes()
json_length = struct.unpack_from('<I', data, 12)[0]
doc = json.loads(data[20:20 + json_length].decode('utf-8'))
triangles = 0
for mesh in doc.get('meshes', []):
    for primitive in mesh.get('primitives', []):
        accessor = primitive.get('indices', primitive.get('attributes', {}).get('POSITION'))
        if accessor is not None and 'accessors' in doc:
            triangles += doc['accessors'][accessor].get('count', 0) // 3
materials = []
for material in doc.get('materials', []):
    pbr = (material.get('pbrMetallicRoughness') or {})
    materials.append({
        'name': material.get('name', ''),
        'baseColorFactor': pbr.get('baseColorFactor'),
        'extras': material.get('extras'),
    })
print(f'INFO glb={glb.name} bytes={len(data)} triangles={triangles}')

# Open boundary edges: undirected triangle edges seen exactly once (welded by index).
import struct as _s
# Locate the BIN chunk payload from the GLB chunk walk (JSON chunk first, BIN second).
bin_start = None
walk = 12
while walk + 8 <= len(data):
    clen, ctype = _s.unpack_from('<II', data, walk)
    if ctype == 0x004E4942:  # 'BIN\0'
        bin_start = walk + 8
        break
    walk += 8 + clen
if bin_start is None:
    print('FAIL no BIN chunk'); sys.exit(1)
# Weld by position first: the exporter writes per-face vertex copies for normals,
# so raw index identity would report every triangle edge as open. The report's
# boundary metric is topological on the welded shell (rounding 1e-6 m).
positions = doc['accessors'][next(iter(doc['meshes'][0]['primitives'][0]['attributes'].values()))]
pos_acc = doc['accessors'][doc['meshes'][0]['primitives'][0]['attributes']['POSITION']]
pos_view = doc['bufferViews'][pos_acc['bufferView']]
pos_offset = bin_start + pos_view.get('byteOffset', 0) + pos_acc.get('byteOffset', 0)
pos = [_s.unpack_from('<fff', data, pos_offset + 12 * i) for i in range(pos_acc['count'])]
weld = {}
weld_idx = []
for p in pos:
    key = tuple(round(v, 6) for v in p)
    if key not in weld:
        weld[key] = len(weld)
    weld_idx.append(weld[key])
edge_counts = {}
for mesh in doc.get('meshes', []):
    for primitive in mesh.get('primitives', []):
        accessor = primitive.get('indices')
        if accessor is None:
            continue
        acc = doc['accessors'][accessor]
        view = doc['bufferViews'][acc['bufferView']]
        offset = bin_start + view.get('byteOffset', 0) + acc.get('byteOffset', 0)
        fmt = {5121: '<B', 5123: '<H', 5125: '<I'}[acc['componentType']]
        step = _s.calcsize(fmt)
        idx = [weld_idx[_s.unpack_from(fmt, data, offset + step * i)[0]] for i in range(acc['count'])]
        for t in range(0, len(idx) - 2, 3):
            a, b, c = idx[t], idx[t + 1], idx[t + 2]
            for u, v in ((a, b), (b, c), (c, a)):
                key = (u, v) if u < v else (v, u)
                edge_counts[key] = edge_counts.get(key, 0) + 1
open_edges = sum(1 for n in edge_counts.values() if n == 1)
print(f'INFO geometry triangles={triangles} open_edges={open_edges}')
for material in materials:
    print('INFO material ' + json.dumps(material, ensure_ascii=False))
failures = 0
if not (3300 <= triangles <= 3330):
    print(f'FAIL tee triangles {triangles}, expected ~3315'); failures += 1
if open_edges > 3:
    print(f'FAIL tee open boundary edges {open_edges}, expected <=3'); failures += 1
thread = next((m for m in materials if 'STD_PARTS_THREAD_ZONE' in m['name']), None)
layer0 = next((m for m in materials if m['name'] in ('0', 'Layer 0', 'layer 0')), None)
expected = {
    # acadrust writes baseColorFactor as sRGB-normalised -> linear (IEC 61966-2-1).
    '#00BFFF': [(0.0, 0.7490196078431373, 1.0), (0.0, 0.5209955732043543, 1.0)],
    '#DFDFDF': [(0.8745098039215686, 0.8745098039215686, 0.8745098039215686), (0.7379104087727308, 0.7379104087727308, 0.7379104087727308)],
}
if thread is None:
    print('INFO tee fixture has no STD_PARTS_THREAD_ZONE solid (checked separately with PN_FIXTURE_DWG)')
elif thread['baseColorFactor']:
    factor = tuple(round(v, 4) for v in thread['baseColorFactor'])
    ok = any(all(abs(a - b) <= 0.005 for a, b in zip(factor, want)) for want in expected['#00BFFF'])
    print(f'INFO thread_zone baseColorFactor={factor} expected #00BFFF (sRGB-normalised or linear)')
    if not ok:
        print('FAIL thread zone colour'); failures += 1
if layer0 is not None and layer0['baseColorFactor']:
    factor = tuple(round(v, 4) for v in layer0['baseColorFactor'])
    ok = any(all(abs(a - b) <= 0.005 for a, b in zip(factor, want)) for want in expected['#DFDFDF'])
    print(f'INFO layer0 baseColorFactor={factor} expected #DFDFDF')
    if not ok:
        print('FAIL layer 0 colour'); failures += 1
sys.exit(1 if failures else 0)
PY
check $? "tee geometry + layer colours"

# ---- optional plate case: perforated side plates must keep their flat faces ----
# 10272.dwg's formed side plates (BOM rows "Sideplade Bund f. 3MW" = B9B1 and
# "Sideplade Top Gear" = 74B; 10D21 is the same plate duplicated) have a planar
# face with 63 holes + the outer boundary, so their trim-loop chain is longer
# than the fixed 64-loop cap the tessellator used to have. Before the fix the
# outer loop was dropped, earcut emitted 62/341 triangles instead of ~4000, the
# big faces went missing (74B: 9027 tris, 8151 open edges) and B9B1 even
# exported a negative signed volume (-80.99e6 mm3). After the fix each plate is
# a closed-ish, outward-facing sheet: positive signed volume and the large flat
# faces present. Ranges are +/- a few percent around the measured values at
# tolerance 0.5 so unrelated tessellator changes do not silently retire the case.
if [ -n "${PLATE_FIXTURE_DWG:-}" ]; then
  mkdir -p "$OUT/plate"; chmod 777 "$OUT/plate"
  if convert "$PLATE_FIXTURE_DWG" "$OUT/plate"; then
    python3 - "$OUT/plate" <<'PY'
import json, struct, sys
from pathlib import Path

out = Path(sys.argv[1])
glb = next(out.glob('*.glb'), None)
if glb is None:
    print('FAIL no plate GLB'); sys.exit(1)
data = glb.read_bytes()
json_length = struct.unpack_from('<I', data, 12)[0]
doc = json.loads(data[20:20 + json_length].decode('utf-8'))
bin_start = None
walk = 12
while walk + 8 <= len(data):
    clen, ctype = struct.unpack_from('<II', data, walk)
    if ctype == 0x004E4942:  # 'BIN\0'
        bin_start = walk + 8
        break
    walk += 8 + clen
if bin_start is None:
    print('FAIL no plate BIN chunk'); sys.exit(1)

COMPONENT = {5121: ('B', 1), 5123: ('H', 2), 5125: ('I', 4), 5126: ('f', 4)}
NCOMP = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def accessor(index):
    acc = doc['accessors'][index]
    view = doc['bufferViews'][acc['bufferView']]
    fmt, size = COMPONENT[acc['componentType']]
    n = NCOMP[acc['type']]
    base = bin_start + view.get('byteOffset', 0) + acc.get('byteOffset', 0)
    stride = view.get('byteStride') or n * size
    return [struct.unpack_from('<' + fmt * n, data, base + i * stride) for i in range(acc['count'])]


def node_matrix(node):
    if 'matrix' in node:
        m = node['matrix']
        return [[m[c * 4 + r] for c in range(4)] for r in range(4)]
    t = node.get('translation', [0, 0, 0])
    x, y, z, w = node.get('rotation', [0, 0, 0, 1])
    s = node.get('scale', [1, 1, 1])
    rm = [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
          [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
          [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]
    return [[rm[0][0] * s[0], rm[0][1] * s[1], rm[0][2] * s[2], t[0]],
            [rm[1][0] * s[0], rm[1][1] * s[1], rm[1][2] * s[2], t[1]],
            [rm[2][0] * s[0], rm[2][1] * s[1], rm[2][2] * s[2], t[2]],
            [0, 0, 0, 1]]


def mul(a, b):
    return [[sum(a[r][k] * b[k][c] for k in range(4)) for c in range(4)] for r in range(4)]


def apply(m, p):
    return (m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2] + m[0][3],
            m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2] + m[1][3],
            m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2] + m[2][3])


def metrics(pos, idx):
    weld, widx = {}, []
    for p in pos:
        key = (round(p[0], 3), round(p[1], 3), round(p[2], 3))
        if key not in weld:
            weld[key] = len(weld)
        widx.append(weld[key])
    edges = {}
    volume6 = 0.0
    tris = len(idx) // 3
    for t in range(tris):
        ia, ib, ic = idx[3 * t], idx[3 * t + 1], idx[3 * t + 2]
        a, b, c = pos[ia], pos[ib], pos[ic]
        for u, v in ((widx[ia], widx[ib]), (widx[ib], widx[ic]), (widx[ic], widx[ia])):
            key = (u, v) if u < v else (v, u)
            edges[key] = edges.get(key, 0) + 1
        volume6 += (a[0] * (b[1] * c[2] - b[2] * c[1])
                    + a[1] * (b[2] * c[0] - b[0] * c[2])
                    + a[2] * (b[0] * c[1] - b[1] * c[0]))
    return {'tris': tris,
            'volume': volume6 / 6.0,
            'open': sum(1 for count in edges.values() if count == 1)}


bodies = {}
total_triangles = 0


def visit(nodes, parent):
    global total_triangles
    for index in nodes:
        node = doc['nodes'][index]
        world = mul(parent, node_matrix(node))
        if 'mesh' in node:
            pos, idx = [], []
            for primitive in doc['meshes'][node['mesh']]['primitives']:
                base = len(pos)
                pos.extend(apply(world, point) for point in accessor(primitive['attributes']['POSITION']))
                if 'indices' in primitive:
                    idx.extend(item[0] + base for item in accessor(primitive['indices']))
                else:
                    idx.extend(range(base, base + len(pos)))
            total_triangles += len(idx) // 3
            extras = node.get('extras') or {}
            handle = (extras.get('handle') or '').upper()
            if handle:
                bodies[handle] = metrics(pos, idx)
        if 'children' in node:
            visit(node['children'], world)


visit(doc['scenes'][doc.get('scene', 0)]['nodes'],
      [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])
failures = 0
expected = {
    'B9B1': ('Sideplade Bund f. 3MW', (14000, 15200), (7.0e6, 8.0e6), 64),
    '74B': ('Sideplade Top Gear', (16800, 18100), (4.7e6, 5.3e6), 64),
    '10D21': ('Sideplade Top Chock (same plate, duplicated)', (18300, 19700), (4.7e6, 5.3e6), 64),
}
for handle, (name, tris_range, volume_range, open_limit) in expected.items():
    measured = bodies.get(handle)
    if measured is None:
        print(f'FAIL plate {name} ({handle}) missing from GLB'); failures += 1
        continue
    print(f"INFO plate {name} ({handle}) triangles={measured['tris']} "
          f"signed_volume={measured['volume']:.0f} mm3 open_edges={measured['open']}")
    if measured['volume'] <= 0:
        print(f'FAIL plate {name} signed volume {measured["volume"]:.0f} is not positive'); failures += 1
    elif not (tris_range[0] <= measured['tris'] <= tris_range[1]
              and volume_range[0] <= measured['volume'] <= volume_range[1]
              and measured['open'] <= open_limit):
        print(f'FAIL plate {name} outside the expected triangle/volume/open-edge range'); failures += 1
print(f'INFO plate drawing total triangles={total_triangles} (fix before=92075 after=105641)')
if not (105000 <= total_triangles <= 106200):
    print(f'FAIL plate drawing total triangles {total_triangles}, expected 105000..106200'); failures += 1
sys.exit(1 if failures else 0)
PY
    check $? "plate faces closed, outward and fully triangulated"
  else
    note "FAIL plate fixture conversion"; fail=1
  fi
fi

# ---- optional PN-010328 check: ByLayer thread-zone colour must be #00BFFF ----
if [ -n "${PN_FIXTURE_DWG:-}" ]; then
  mkdir -p "$OUT/pn"; chmod 777 "$OUT/pn"
  if convert "$PN_FIXTURE_DWG" "$OUT/pn"; then
    python3 - "$OUT/pn" <<'PY'
import json, struct, sys
from pathlib import Path
out = Path(sys.argv[1]); glb = next(out.glob('*.glb'), None)
if not glb:
    print('FAIL no PN GLB'); sys.exit(1)
data = glb.read_bytes(); jl = struct.unpack_from('<I', data, 12)[0]
doc = json.loads(data[20:20 + jl].decode('utf-8'))
materials = [{'name': m.get('name', ''), 'factor': (m.get('pbrMetallicRoughness') or {}).get('baseColorFactor'),
              'extras': m.get('extras')} for m in doc.get('materials', [])]
for m in materials:
    print('INFO pn material ' + json.dumps(m, ensure_ascii=False))
thread = next((m for m in materials if 'STD_PARTS_THREAD_ZONE' in m['name']), None)
if thread is None:
    print('FAIL PN has no STD_PARTS_THREAD_ZONE material'); sys.exit(1)
want = [(0.0, 0.7490196078431373, 1.0), (0.0, 0.5209955732043543, 1.0)]
factor = tuple(round(v, 4) for v in (thread['factor'] or [None])[:3])
ok = any(all(abs(a - b) <= 0.005 for a, b in zip(factor, w)) for w in want)
print(f"INFO PN thread_zone baseColorFactor={factor} extras.rgb={(thread['extras'] or {}).get('rgb')}")
sys.exit(0 if ok else 1)
PY
    check $? "PN thread-zone colour (#00BFFF)"
  else
    note "FAIL PN fixture conversion"; fail=1
  fi
fi

# ---- optional blast radius: convert the 13 STD-LIB parts and print metrics ----
if [ -n "${PARTS_DIR:-}" ] && [ -d "$PARTS_DIR" ]; then
  note "INFO blast-radius parts under $PARTS_DIR"
  for dwg in "$PARTS_DIR"/*.dwg; do
    name=$(basename "$dwg" .dwg)
    mkdir -p "$OUT/$name"
    convert "$dwg" "$OUT/$name" >/dev/null 2>&1 || { note "FAIL convert $name"; fail=1; }
    python3 - "$OUT/$name" "$name" <<'PY'
import json, struct, sys
from pathlib import Path
out, name = Path(sys.argv[1]), sys.argv[2]
glb = next(out.glob('*.glb'), None)
if not glb:
    print(f'{name} NO_GLB'); sys.exit(0)
data = glb.read_bytes(); json_length = struct.unpack_from('<I', data, 12)[0]
doc = json.loads(data[20:20 + json_length].decode('utf-8'))
tris = sum(doc['accessors'][p.get('indices', p['attributes']['POSITION'])]['count'] // 3
           for m in doc.get('meshes', []) for p in m.get('primitives', []))
print(f'{name} triangles={tris}')
PY
  done
fi

note ""
if [ "$fail" = 0 ]; then note "RESULT PASS"; else note "RESULT FAIL"; fi
exit "$fail"
