# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Cascadia PLM LLC
#
# Test-only image for the native DWG -> GLB converter. It is deliberately not
# part of the production stack; see README.md in this directory.

FROM docker.io/library/rust:1.90-bookworm AS build

WORKDIR /src
COPY cascadia-workers-dwg/Cargo.toml ./Cargo.toml
COPY cascadia-workers-dwg/src ./src
COPY cascadia-workers-dwg/Cargo.lock ./Cargo.lock
RUN cargo build --release --locked

FROM docker.io/library/debian:bookworm-slim

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates && \
    rm -rf /var/lib/apt/lists/*

RUN groupadd --system dwg && useradd --system --gid dwg --create-home dwg
COPY --from=build /src/target/release/cascadia-dwg-converter /usr/local/bin/cascadia-dwg-converter
RUN mkdir -p /data/input /data/output && chown -R dwg:dwg /data

USER dwg
WORKDIR /data
ENTRYPOINT ["/usr/local/bin/cascadia-dwg-converter"]
