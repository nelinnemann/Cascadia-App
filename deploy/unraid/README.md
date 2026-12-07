> **First-time install?** Start with the end-to-end runbook:
> [`docs/guides/first-install.md`](../../docs/guides/first-install.md) — PDM stack, first admin,
> users/programs, the global `TEMPLATES` library, and the BricsCAD connector setup.

# Unraid deployment: upstream main + virtual BOM (`CAD_BOM`)

This branch exists to run **one web-only feature that is not upstream yet**:

- `cascadia-commons/src/connectors/cad-bom.ts` — the `CAD_BOM` attribute contract
  (rows of local CAD parts, written by the BricsCAD connector as JSON in the
  item's `attributes` map),
- the part page's **BOM Structure** tab rendering **Linked Parts** (normal BOM
  edges) and **CAD-only Parts** (`CAD_BOM` rows),
- documentation under `docs/connectors/cad-bom.md`.

It is the fork's `main`: `upstream/main` merged with `feat/cad-bom-contract`, so
the feature is part of the version this deployment runs. The change is
**web-only**, so only the **app** image is built from this branch. The jobs
worker is the published **upstream** image, including the upstream OCCT
WebAssembly converter; nothing about the WASM build is rebuilt or replaced. The
only application-code difference from upstream is the virtual BOM (the
`deploy/` folder is deployment infrastructure, not product code).

## Generate the `.env` (one line)

The generator is in this folder, so a fresh install needs no pasted block:

```bash
# from the deployment branch checkout
./deploy/unraid/setup.sh --host <unraid-ip>

# or directly from the repository, without a checkout:
curl -fsSL https://raw.githubusercontent.com/nelinnemann/Cascadia-App/main/deploy/unraid/setup.sh \
  | bash -s -- --host <unraid-ip>
```

It writes `/mnt/user/appdata/cascadia/.env`, copies it into the Compose
Manager stack folder (auto-detected under
`/boot/config/plugins/compose.manager/projects/cascadia`), and keeps both at
mode `0600`. Existing files are preserved; pass `--force` to regenerate.

## Deploying it with Compose Manager Plus

Use a **Git-backed stack** (not the published upstream images):

| Setting           | Value                                             |
| ----------------- | ------------------------------------------------- |
| Stack name        | `cascadia`                                        |
| Repository        | `https://github.com/nelinnemann/Cascadia-App.git` |
| Branch            | `main`                                            |
| Compose file path | `deploy/unraid/docker-compose.yml`                |
| Environment file  | `/mnt/user/appdata/cascadia/.env`                 |
| Profiles          | `postgres`, `jobs`                                |

1. Generate the `.env` with the Unraid bundle's `setup.sh --no-start` (or copy
   `deploy/unraid/.env.example` and fill it in) and point the stack's
   environment file at it.
2. **Pull and Redeploy**. The first deploy **builds the app image on the Unraid
   host** from this branch (`cascadia-app:virtual-bom`). Expect several minutes
   and roughly 4 GB of memory headroom; later deploys reuse Docker's build
   cache. The jobs worker is pulled from `ghcr.io`.
3. When the app is healthy, seed once:
   `docker exec cascadia-app-1 node scripts/seed-datasets.mjs admin`.

The app is built from `cascadia-app/Dockerfile` (`target: production`) with the
repository root as the build context. `pull_policy: build` keeps Compose from
trying to pull the local tag.

## Only five services, four images

This compose file is deliberately minimal. The upstream single-server file also
defines the design-engine, Python converter, pgAdmin, demo-data and seed
services; keeping them here made Compose Manager Plus's `docker compose pull`
download every one of those images even while their profiles were off
(including a second copy of the app image). The stack now defines only:

`postgres`, `rabbitmq`, `app`, `jobs-worker`, `caddy`

so a deploy pulls just Postgres, RabbitMQ, the upstream jobs worker and Caddy;
the app is built locally. The jobs worker is still the upstream image with the
merged OCCT WASM converter. There is no seed service: seed once with
`docker exec cascadia-app-1 node scripts/seed-datasets.mjs admin`. Add pgAdmin
or demo data later only if you actually need them.

## Optional: HTTPS with Caddy's internal CA

The stack has an optional `https` profile. It runs Caddy on port `8443` with a
certificate from Caddy's local CA, proxies to `app:3000` over the compose
network, and gives browsers a trusted secure origin (needed for
`crypto.randomUUID`, clipboard and similar browser APIs on a LAN).

**A hostname is required, not a bare IP.** Browsers do not send SNI for an IP
address, so Caddy cannot select a certificate and the TLS handshake ends with
`SSL_ERROR_INTERNAL_ERROR_ALERT`. Use a name that resolves to this host; the
Unraid hostname (`tower.local` when mDNS works) or a router/DuckDNS record
pointing at `192.168.1.222`.

**No per-machine certificate chore:** the connector 1.2.0+ detects an untrusted
private CA, fetches the root from `https://<name>:8443/ca.crt`, verifies that it
actually signs the server certificate, shows its subject and SHA-256 fingerprint,
and installs it for the current Windows user only after the engineer approves.
Chrome/Edge use the same Windows trust store, so the browser is covered too.
Firefox keeps its own store and may still need a one-time import.

1. Add `https` to the profiles and point the app at it:

   ```bash
   BASE_URL=https://tower.local:8443
   CADDY_HOSTNAME=tower.local
   COOKIE_SECURE=true
   TRUSTED_PROXY_COUNT=1
   COMPOSE_PROFILES=postgres,jobs,https
   ```

2. **Pull and Redeploy**, select `postgres`, `jobs`, `https`.
3. Trust the server once per Windows account. In BricsCAD: **Settings** →
   **Connection** → enter `https://tower.local:8443`, then **Test connection**
   (or **Sign in and create key**). The connector downloads the root from
   `/ca.crt`, shows the certificate, and installs it after you approve. No
   administrator rights and no reboot are needed.
4. Open `https://tower.local:8443` — the certificate is now trusted and
   sign-in works.

   Manual root path (only needed for non-BricsCAD clients or Firefox):

   ```bash
   # on Unraid
   cat /mnt/user/appdata/cascadia/caddy/caddy/pki/authorities/local/root.crt
   ```

   The root subject/issuer is `CN=Caddy Local Authority - 2026 ECC Root`
   (self-signed, ~10 years). Do **not** import the files under
   `.../certificates/local/<host>/` — those are rotating leaf certificates and
   importing one as a root produces `PartialChain`/untrusted-root errors.

If the Unraid IP/name changes, update `CADDY_HOSTNAME` and `BASE_URL` and
redeploy; the CA (and its root) persists in the `CADDY_DATA_DIR` mount. Set
`CADDY_HTTPS_PORT` / `CADDY_DATA_DIR` in `.env` to override the defaults.

## Updating the deployment

- **Images only:** _Update Stack_ pulls a newer jobs worker; the app image is
  local, so it is not changed by that.
- **Feature/config changes:** merge new commits (for example a newer
  `upstream/main`, or fixes to `feat/cad-bom-contract`) into this branch, push,
  then _Pull and Redeploy_ in Compose Manager Plus. The app image is rebuilt.
- Keep this branch a **deployment branch**: it is the only place the Unraid
  compose file lives, so a merge conflict here is about the compose file, not
  the feature.

## Why not just point at upstream?

A Git stack only takes the **compose file** from the repository. The containers
still come from `ghcr.io/cascadia-plm/...`, which is upstream `main` and does
not contain the `CAD_BOM` web UI/parser. That is why this branch builds the app
locally.

If you later publish this app image to a registry (for example GHCR from a
fork workflow), replace the `app` service's `build:`/`pull_policy` with that
image reference and the stack can pull instead of build.
