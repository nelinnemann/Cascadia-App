# Cascadia PDM — first install and setup

Audience: the person installing and administering a **LAN-only Cascadia PDM** (Unraid in this
guide) and the first engineering users.

For the exact deployment file, environment template and update procedure see
[`deploy/unraid/README.md`](../../deploy/unraid/README.md). This guide is the end-to-end
runbook: PDM stack → first admin → users/program → template library → BricsCAD connector.

---

## 0. What you are setting up

The stack runs five services:

| Service       | Role                                                                      |
| ------------- | ------------------------------------------------------------------------- |
| `app`         | Cascadia web UI, API, vault and migrations — built locally from this fork |
| `postgres`    | PDM database                                                              |
| `rabbitmq`    | jobs queue                                                                |
| `jobs-worker` | background jobs, including the upstream OCCT WASM CAD converter           |
| `caddy`       | optional HTTPS front door with a private local CA                         |

Recommended URL shape for a LAN install:

```text
https://<hostname>:8443     e.g. https://tower.local:8443
```

HTTPS is required: browsers only expose `crypto.randomUUID`, clipboard and similar APIs in a
secure context.

---

## 1. Prerequisites

### Unraid host

- Unraid with Docker and the **Compose Manager Plus** plugin installed.
- A free TCP port for HTTPS, default **8443**.
- A hostname that resolves to the Unraid IP from every client:
  - `tower.local` if mDNS works in your network, or
  - a router/Pi-hole/AdGuard DNS record, or
  - a DuckDNS/public DNS record pointing at the LAN IP.
- About 4 GB RAM headroom for the first app-image build.

### Engineering workstation

- Windows 10/11 x64.
- BricsCAD **V27**. The connector panel works on the BricsCAD editions that load .NET add-ins;
  the native **BOM Manager** action requires a **Mechanical or Ultimate** licence.
- **.NET 8 Desktop Runtime** (`Microsoft.WindowsDesktop.App` 8.x).
- Connector installer `CascadiaPdmConnectorSetup.exe` (1.3.15 or newer).

---

## 2. Install the PDM stack

### 2.1 Create the stack in Compose Manager Plus

Add a **Git-backed stack**:

| Setting          | Value                                             |
| ---------------- | ------------------------------------------------- |
| Stack name       | `cascadia`                                        |
| Repository       | `https://github.com/nelinnemann/Cascadia-App.git` |
| Branch           | `main`                                            |
| Compose file     | `deploy/unraid/docker-compose.yml`                |
| Environment file | `/mnt/user/appdata/cascadia/.env`                 |
| Profiles         | `postgres`, `jobs`, `https`                       |

### 2.2 Generate the environment

From the Unraid terminal (no checkout needed):

```bash
curl -fsSL https://raw.githubusercontent.com/nelinnemann/Cascadia-App/main/deploy/unraid/setup.sh \
  | bash -s -- --url https://tower.local:8443 --host tower.local
```

This writes `/mnt/user/appdata/cascadia/.env`, copies it into the Compose Manager stack folder,
and keeps the file at mode `0600`.

Review the generated file. The important HTTPS values are:

```bash
BASE_URL=https://tower.local:8443
CADDY_HOSTNAME=tower.local
COOKIE_SECURE=true
TRUSTED_PROXY_COUNT=1
COMPOSE_PROFILES=postgres,jobs,https
CASCADIA_DISABLED_MODULES=design-engine
```

`design-engine` stays disabled unless its Python worker images are available.

### 2.3 Deploy and seed

1. In Compose Manager Plus click **Pull and Redeploy**.
2. Select profiles `postgres`, `jobs`, `https`.
3. Wait until `app` is healthy and Caddy is running.
4. Seed the first administrator **once**:

   ```bash
   docker exec cascadia-app-1 node scripts/seed-datasets.mjs admin
   ```

   Seed credentials:

   ```text
   admin@cascadia.local
   Cascadia
   ```

5. Verify:

   ```bash
   curl -k https://tower.local:8443/api/v1/health
   # {"data":{"status":"ok",...}}
   ```

### 2.4 HTTPS trust

Caddy serves its root certificate at:

```text
https://tower.local:8443/ca.crt
```

The connector 1.3.15+ fetches this root, verifies it signs the presented server certificate, shows
the fingerprint and installs it for the current Windows user after approval. Chrome/Edge use the
same Windows trust store. Firefox has its own store and may need a one-time manual import.

Manual root path on Unraid:

```text
/mnt/user/appdata/cascadia/caddy/caddy/pki/authorities/local/root.crt
```

Do **not** import files from `.../caddy/caddy/certificates/local/<host>/`; those are rotating
leaf certificates, not the CA root.

Implementation note: the stack must be on deployment commit `e0ac475` or newer for `/ca.crt` to
exist. If the URL returns HTML instead of `application/x-pem-file`, the stack has not been
redeployed.

---

## 3. First login and the setup wizard

1. Open `https://tower.local:8443`.
2. Sign in with the seeded admin.
3. **Change the admin password immediately** under Admin → Users.
4. Complete the first-run wizard, or open it later from **Admin → Run setup wizard**.

Wizard steps:

| Step            | What to do                                                            |
| --------------- | --------------------------------------------------------------------- |
| Organization    | company/organisation details used in reports and audit headers        |
| Users           | add engineers and administrators, assign roles, set initial passwords |
| AI providers    | optional; skip if not used                                            |
| Programs & data | create the first program/design/part, or load the sample catalog      |
| Summary         | finish                                                                |

---

## 4. Users, roles and program membership

There are two separate concepts, and both matter:

1. **Account role** — what a user may do globally. Manage under **Admin → Users**.
2. **Program membership** — visibility of a program and its designs. Manage on the program:
   **Programs → open program → Team → Add Member**.

A user can sign in but still see no designs in the connector if they are not a member of the
program that owns those designs. The connector API key inherits the user’s visibility.

Recommended first setup:

1. Create at least one administrator account beyond the seed account.
2. Create an engineer account per person.
3. Add the engineers to the relevant program with the appropriate program role.
4. Use the connector **Sign in and create key** action with that same account.

If a program/design was created after a connector key was minted, add the user to the program and
mint a **new** connector key; an existing key does not pick up new membership scopes.

### API keys

The connector creates its own key when the engineer signs in:

**BricsCAD → Cascadia PDM panel → Settings → Connection → Sign in and create key**

The key is protected with Windows DPAPI for that user. Do not paste it into a shared file.
Admins can review/revoke keys under **Admin → API keys**.

---

## 5. Create the program and the engineering design

### 5.1 Program

**Programs → Create Program**

Example:

```text
Name: NILATEK
Code: NILATEK
```

After saving, open the program and add the team members (section 4).

### 5.2 Engineering design

**Designs → Create Design**

| Field   | Value                                 |
| ------- | ------------------------------------- |
| Name    | descriptive name, e.g. `Test Design`  |
| Code    | short unique code, e.g. `TEST-DESIGN` |
| Type    | **Engineering**                       |
| Program | the program from 5.1                  |
| Family  | optional                              |

The connector will show this design under the program once the signed-in user is a program member.

---

## 6. Create the TEMPLATES library and template drawings

The connector’s **New from template** flow looks for a global library design with design code
`TEMPLATES` and **no program**. It does not use a `.dwt`; each template is a `.dwg` stored on a
PDM item.

### 6.1 Create the library design

**Designs → Create Design**

| Field   | Value          |
| ------- | -------------- |
| Name    | `Templates`    |
| Code    | `TEMPLATES`    |
| Type    | **Library**    |
| Program | **No Program** |

The code is significant: the default is `TEMPLATES` and can be overridden per workstation with
the environment variable `CASCADIA_PDM_TEMPLATES_DESIGN`.

### 6.2 Add template items and DWGs

1. Open the `TEMPLATES` design.
2. Create one **Part** or **Document** item per template.
   - Name it clearly, e.g. `Drawing A1 - NILATEK`.
   - Optional: set the item type/attributes used by your drawing standards.
3. Upload the template **`.dwg`** to that item’s Files section.
   - The connector accepts an item whose primary model, or first `.dwg`, is present.
   - `.dwt` is not used by this flow.
4. Repeat for every template you want engineers to choose from.

### 6.3 Optional visibility in the connector

The `TEMPLATES` library is hidden from the connector tree by default. Enable
**Settings → Behavior → Show Templates library** only if engineers should browse/edit it in the
tree. **Files → New from template** uses it regardless.

Test from BricsCAD:

**Files → New from template** → choose template → choose target engineering design → create.
The connector creates a Part, uploads the template DWG as v1, checks it out and opens it.

---

## 7. Install and configure the BricsCAD connector

Do this on each engineering workstation.

### 7.1 Install

1. Confirm **BricsCAD V27** is installed and has been launched at least once for this Windows
   account (the connector installer registers into that profile).
2. Install the **.NET 8 Desktop Runtime** if missing.
3. Run:

   ```powershell
   .\CascadiaPdmConnectorSetup.exe
   ```

   Silent:

   ```powershell
   .\CascadiaPdmConnectorSetup.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART
   ```

The installer is unsigned, so SmartScreen may ask **More info → Run anyway**. Installation is
per-user (`%LOCALAPPDATA%\Programs\CascadiaPdm\Connector`) and needs no elevation.

Optional separate plugin: load `PdmFabExport.brx` with BricsCAD `APPLOAD` for sheet-metal
export (`^C^CPDMFABEXPORT`). Build **2026-12-05.G5** is safe to add to the Startup Suite; older
builds caused a BricsCAD crash report on exit. The connector itself does not depend on it.

### 7.2 Configure

1. Start BricsCAD V27. The **Cascadia PDM** panel should appear.
2. Open **Settings → Connection**.
3. Enter:

   ```text
   Server URL: https://tower.local:8443
   Username:   the PDM user (for the seed admin: admin@cascadia.local)
   Password:   that user’s PDM password
   ```

4. Click **Test connection** or **Sign in and create key**.
5. Approve the private-CA certificate prompt.
6. Save, then **Refresh**.

The panel should list:

```text
NILATEK
  TEST-DESIGN
Libraries
  STD-LIB
```

If the program/design list is empty, the user is not a program member or the key was minted
before membership was added (section 4).

### 7.3 First verification

- Open the engineering design.
- Create or check out a test drawing and check it back in.
- **Files → New from template** and verify a template appears.
- Confirm the web UI shows the same item and file version.

---

## 8. Recommended roles and routine administration

- At least two administrators; one seed account should not be the only admin.
- Engineers: account role + program membership.
- Template design: owned/edited by a small CAD admin group only; changes affect everyone’s
  template list.
- Standard parts library (`STD-LIB`) is normally managed by the CAD admin; leave it visible to
  engineers for inserts but do not check out its items in a daily design.
- Revoke keys for leavers under **Admin → API keys** and remove their program membership.

---

## 9. Backup, update and recovery

Back up together:

- `/mnt/user/appdata/cascadia/` — `.env`, Caddy CA and data;
- the Postgres volume/database;
- the vault/storage volumes (app storage and app vault).

Update procedure:

1. Pull the latest fork `main`.
2. Compose Manager Plus → **Pull and Redeploy**.
3. The app image rebuilds locally; the jobs worker continues to use the upstream image.
4. Re-run the smoke checks in section 2.3.

Keep the Caddy CA data: replacing it forces every client to trust a new root.

---

## 10. Troubleshooting quick reference

| Symptom                                  | Check                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Browser login loops                      | `BASE_URL`, `COOKIE_SECURE=true`, `TRUSTED_PROXY_COUNT=1`, `BASE_URL` must equal the URL in the browser |
| HTTPS warning / connector cannot trust   | stack must be on `e0ac475+`; `https://host:8443/ca.crt` must return PEM; connector 1.3.15+              |
| Connector tree empty, web shows designs  | API-key user lacks program membership; add to program, mint a **new** key                               |
| “no Templates design found”              | global Library design with code `TEMPLATES` and **No Program**, containing items with `.dwg`            |
| Template item not listed                 | item has no `.dwg` file, or the file is not a model/attachment the connector can resolve                |
| Jobs worker unhealthy after first deploy | wait for app migrations/app health; worker waits on the app                                             |
| Caddy port conflict                      | change `CADDY_HTTPS_PORT` and update `BASE_URL`                                                         |
| Certificate imported but still untrusted | you imported a leaf from `certificates/local/...`; use `pki/authorities/local/root.crt`                 |

---

## 11. Where to go next

- Day-to-day connector use: [Daily connector usage](https://github.com/nelinnemann/cascadia-bricscad-connector/blob/main/docs/DAILY-USAGE.md)
- Connector file-state model: `cascadia-bricscad-connector/docs/WORKFLOWS.md`
- Insert-time material/surface choice: `cascadia-bricscad-connector/docs/INSERT_CHOICE.md`
- Virtual BOM contract: `cascadia-bricscad-connector/docs/CAD_BOM_PROFILE_LENGTH.md` and
  `docs/connectors/cad-bom.md` in this repository.
