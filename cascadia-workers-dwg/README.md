# Native DWG converter — test branch

This directory is a **test/development** branch addition. It builds a small
Rust binary that reads DWG/DXF directly through
[`acadrust`](https://crates.io/crates/acadrust) (MPL-2.0) and writes GLB
through its ACIS/ASM tessellator.

It does **not** change the production converter. The production jobs worker
still converts STEP/IGES through the OCCT WASM path. The point of this branch
is to benchmark the native DWG path and validate a Docker build before any
queue integration.

## Why

The current preview path is:

```text
DWG -> STEP (BricsCAD/OCCT) -> GLB -> viewer
```

This converter is:

```text
DWG -> acadrust -> GLB
```

It avoids the STEP export and the OCCT WASM conversion, and it can also expose
DWG block/attribute data later.

## Build

From the repository root:

```bash
docker build -f cascadia-workers-dwg/Dockerfile -t cascadia-dwg-converter:test .
```

Run it over the test drawings:

```bash
docker run --rm \
  -v "$PWD/../DWGTESTFILES:/data/input:ro" \
  -v "$PWD/../research/dwg-benchmark/docker:/data/output" \
  cascadia-dwg-converter:test /data/input /data/output --recursive
```

Or use the test compose overlay:

```bash
docker compose \
  -f deploy/unraid/docker-compose.yml \
  -f deploy/unraid/docker-compose.dwg-test.yml \
  --profile dwg-test run --rm dwg-converter
```

## Native build

```bash
cargo build --release --locked --manifest-path cascadia-workers-dwg/Cargo.toml
```

## Benchmark notes

The report JSON written beside each GLB carries acadrust's triangle/material
counts, skipped entities and fallbacks. The companion benchmark compares:

- acadrust DWG -> GLB
- BricsCAD DWG -> STEP + the existing OCCT WASM converter

Measurements are kept outside the repository under `research/dwg-benchmark/`.

## Next session

Known gaps, integration notes and deployment steps: [docs/development/native-dwg-conversion.md](../docs/development/native-dwg-conversion.md).
