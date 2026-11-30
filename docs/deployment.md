# Deployment

How Smart Estimate Platform runs in production, how a new version gets there, and what to do when something goes wrong (feature 022, `specs/022-deployment`). First deployed on 2026-11-30.

This guide holds no real address, IP, fingerprint or secret. `<server-ip>` is the server's public IPv4 address, and `<server-ip>.sslip.io` is the site address (`SITE_ADDRESS`); [sslip.io](https://sslip.io) resolves it to `<server-ip>` without registering a domain. `<sha>` is a full 40-character commit SHA.

Commands marked "on the server" run as the `deploy` user in `~/smart-estimate`. The others run on the developer's computer.

## 1. Hosting

One Ubuntu VPS runs the whole product with Docker Compose. Only Caddy publishes ports. MySQL and the API are reachable only inside the Compose network `internal` (`172.30.0.0/24`).

```
                        Internet
                           │  80/tcp (redirect), 443/tcp, 443/udp (HTTP/3)
┌──────────────────────────┼─────────────────────────────────────────────────┐
│ VPS (Ubuntu 24.04)       │                       ufw: 22, 80, 443 tcp+udp  │
│                          ▼                                                 │
│  ┌──────────────────────────────────────────┐                              │
│  │ caddy  (smart-estimate-web:<sha>)        │  Let's Encrypt certificate   │
│  │  /api/*, /health* ──► reverse_proxy      │  volumes caddy-data,         │
│  │  everything else  ──► /srv (React build) │          caddy-config        │
│  └───────────────┬──────────────────────────┘                              │
│                  │ http://api:8080      network "internal" 172.30.0.0/24   │
│  ┌───────────────▼──────────────────────────┐                              │
│  │ api  (smart-estimate-api:<sha>)          │  ASP.NET Core, port 8080,    │
│  │  migrate: same image, /app/efbundle      │  user app (1654)             │
│  └───────────────┬──────────────────────────┘                              │
│                  │ mysql:3306                                              │
│  ┌───────────────▼──────────────────────────┐                              │
│  │ mysql  (mysql:8.4)                       │  volume mysql-data           │
│  └──────────────────────────────────────────┘                              │
│                                                                            │
│  ~/smart-estimate/  docker-compose.yml, Caddyfile, deploy.sh, .env,        │
│                     .deployed-tag                                          │
│  /var/backups/smart-estimate/  <UTC>-<sha>.sql.gz (newest 7)               │
└────────────────────────────────────────────────────────────────────────────┘
```

- The browser loads the client and calls `/api` on the **same origin**, so there is no CORS policy and the client CSP's `connect-src 'self'` is enough.
- Caddy sends the client's security headers. The API sends its own, stricter ones on `/api` and `/health` (docs/architecture.md, sections 4 and 5).
- The images are built by GitHub Actions and pulled from GHCR: `ghcr.io/deividassiaulys-cloud/smart-estimate-api:<sha>` and `ghcr.io/deividassiaulys-cloud/smart-estimate-web:<sha>`. The server never builds anything.
- The files in `deploy/` are the source of truth. The deploy workflow copies `docker-compose.yml`, `Caddyfile` and `deploy.sh` to `~/smart-estimate/` on every deployment, so a change made by hand on the server is overwritten by the next one.

## 2. Server prerequisites and first-time setup

The current server: Hetzner Cloud CPX12 in Helsinki, Ubuntu 24.04, 2 GB RAM plus a 2 GB swap file. That is enough because nothing is built on the server.

### 2.1 Operating system and SSH

1. A user `deploy` in the `docker` group, **without sudo**, with an ed25519 public key in `~deploy/.ssh/authorized_keys`. Being in the `docker` group is root-equivalent; this is accepted for one server (spec Edge Cases, plan Security Risks).
2. In `/etc/ssh/sshd_config` (or a file in `/etc/ssh/sshd_config.d/`):
   ```
   PasswordAuthentication no
   PermitRootLogin prohibit-password
   ```
   **Deviation from T373** (which asked for `PermitRootLogin no`): `deploy` has no sudo, so with `no` there would be no way left to administer the server over SSH (packages, ufw, sshd itself). Root may still log in, but only with a key; passwords are refused for every user.
3. Firewall: `ufw allow 22/tcp`, `ufw allow 80/tcp`, `ufw allow 443/tcp`, `ufw allow 443/udp`, then `ufw enable`. 443/udp is HTTP/3, which Caddy serves (`docker-compose.yml` publishes `443:443/udp`).
4. `unattended-upgrades` installed and enabled, so security updates are applied automatically.
5. Docker Engine and the Compose plugin from **Docker's apt repository** (not the Ubuntu `docker.io` package), following Docker's "Install Docker Engine on Ubuntu" guide.
6. The folders, owned by `deploy`: `~/smart-estimate/` and `/var/backups/smart-estimate/`.

Checks (T373):

```bash
ssh -i <deploy key> deploy@<server-ip> docker compose version   # works
ssh deploy@<server-ip> -o PubkeyAuthentication=no               # refused: Permission denied (publickey)
sudo ufw status                                                  # as root: 22, 80, 443 tcp and 443/udp only
stat -c %a ~/smart-estimate/.env                                 # on the server: 600
```

### 2.2 The server's `.env`

`~/smart-estimate/.env` is written once by hand on the server, from `deploy/env.example`, and never leaves it: the workflow does not send it, and it is not in the repository (`.gitignore`). Mode `600`, owner `deploy`.

| Name | What | How it is generated |
|---|---|---|
| `SITE_ADDRESS` | The public host name: `<server-ip>.sslip.io` or a real domain. Host name only, with no scheme, port or path. Used for the certificate and for the API's `AllowedHosts` | chosen |
| `MYSQL_DATABASE` | Database name | free to choose (`env.example` shows `smart_estimate`; the server uses a different name) |
| `MYSQL_USER` | The application's database user, also used by the migrations and the backups; never root | free to choose |
| `MYSQL_PASSWORD` | That user's password | `openssl rand -hex 32` |
| `MYSQL_ROOT_PASSWORD` | MySQL root password. Root may log in only from inside the MySQL container (`MYSQL_ROOT_HOST: localhost`) | `openssl rand -hex 32` |
| `JWT_KEY` | The JWT signing key (at least 32 characters) | `openssl rand -hex 32` |

Hex only, so a `;` can never break the connection string. `IMAGE_TAG` is **not** in `.env`: `deploy.sh` gets it from the workflow (section 3.3).

```bash
# on the server
cd ~/smart-estimate
cp env.example .env      # env.example copied from deploy/ once, or the table above typed in
chmod 600 .env
# then replace every change-me with a value generated as in the table
```

The Compose file derives the API's settings from these values: `AllowedHosts=${SITE_ADDRESS}`, `ReverseProxy__TrustedNetwork=172.30.0.0/24`, `ConnectionStrings__DefaultConnection` (built from the `MYSQL_*` values) and `Jwt__Key=${JWT_KEY}` (docs/architecture.md section 4).

### 2.3 GitHub Environment `production`

Repository Settings → Environments → `production`:

| Kind | Name | Value |
|---|---|---|
| Secret | `SSH_HOST` | `<server-ip>` |
| Secret | `SSH_USER` | `deploy` |
| Secret | `SSH_PRIVATE_KEY` | A **separate** ed25519 key used only by the workflow, without a passphrase (`ssh-keygen -t ed25519 -N "" -f <file>`); its public half is in `~deploy/.ssh/authorized_keys` |
| Secret | `SSH_KNOWN_HOSTS` | The output of `ssh-keyscan <server-ip>`, after its fingerprint was compared with the host key fingerprint shown in the provider's console |
| Variable | `SITE_ADDRESS` | The same value as in the server's `.env` |
| Deployment branches | `main` only | Only a workflow run for `main` can read these secrets |

Checks: the Environment page shows 4 secrets, 1 variable and the `main` rule.

### 2.4 GHCR packages must be public

The server pulls the images **without `docker login`**. After the first push of the `images` job, set both packages to public: GitHub → Packages → `smart-estimate-api` and `smart-estimate-web` → Package settings → Change visibility → Public. Then re-run the failed deploy workflow run. This is needed only once (T375).

The images hold no secret (T377), and the repository is public too.

## 3. Deployment flow

```
push to main ──► CI (backend, frontend, docker) ──► Deploy workflow (.github/workflows/deploy.yml)
                                                     images ──► deploy ──► smoke
```

### 3.1 CI

`.github/workflows/ci.yml` runs on every pull request to `main` and every push to `main`: `backend` (build, test, vulnerable NuGet packages), `frontend` (lint, test, build, `npm audit --omit=dev`) and `docker` (builds both images without pushing them).

### 3.2 Deploy workflow

`.github/workflows/deploy.yml` starts on `workflow_run` when CI completes on `main`. It runs only when CI succeeded for a push, one run at a time (concurrency group `production`, a newer run waits).

1. **images** (`packages: write`): checks out `head_sha`, builds and pushes `smart-estimate-api:<sha>` (with `APP_VERSION=<sha>`) and `smart-estimate-web:<sha>` to GHCR.
2. **deploy** (`environment: production`): writes the SSH key (mode 600) and `known_hosts` from the secrets, with host key checking left on. It then `scp`s `deploy/docker-compose.yml`, `deploy/Caddyfile` and `deploy/deploy.sh` to `smart-estimate/`, and runs `cd smart-estimate && chmod +x deploy.sh && IMAGE_TAG=<sha> ./deploy.sh` over `ssh`.
3. **smoke** (`environment: production`): runs `bash tests/smoke/smoke-test.sh` with `BASE_URL=https://${{ vars.SITE_ADDRESS }}` and `EXPECTED_VERSION=<sha>` (section 7).

If a job fails, the run is red and the later jobs do not run. Nothing rolls back automatically (plan P2, section 5).

### 3.3 `deploy.sh`

On the server, the workflow runs `IMAGE_TAG=<sha> ./deploy.sh`. The script works in its own folder and stops at the first failure:

1. `docker compose --profile migrate pull --quiet`;
2. `docker compose up -d --wait mysql`;
3. a backup: `mysqldump --single-transaction --no-tablespaces` as the application user, gzipped to `/var/backups/smart-estimate/<UTC>-<sha>.sql.gz` (mode 600); only the newest 7 are kept;
4. the migrations: `docker compose --profile migrate run --rm migrate`. On failure it prints `Migration failed; API not restarted; backup: <path>` and `The previous version (<tag>) keeps running.`, and exits 1;
5. `docker compose up -d api caddy`, which replaces the running containers (a few seconds of 502 are accepted, spec Edge Cases);
6. a wait of up to 60 s until `/health/ready` is `Healthy` and `/health` reports `<sha>`, asked from inside the network through the Caddy container;
7. writing `<sha>` to `.deployed-tag`, and printing the previous tag and the backup path.

Options: `PULL=0` (use local images), `BACKUP_DIR`, `KEEP_BACKUPS`, `DEPLOYED_TAG_FILE`, and `SITE_ADDRESS` (read from `.env` when not set).

### 3.4 Gotcha: every `docker compose` command needs `IMAGE_TAG`

The Compose file requires `IMAGE_TAG` for every service (`${IMAGE_TAG:?…}`), and `.env` does not hold it. On the server, every `docker compose` command therefore starts with the deployed tag:

```bash
# on the server
cd ~/smart-estimate
IMAGE_TAG=$(cat .deployed-tag) docker compose ps
IMAGE_TAG=$(cat .deployed-tag) docker compose logs api --since 10m
```

Without it, Compose stops with `IMAGE_TAG must be set (the commit SHA to deploy)`.

## 4. Migrations and backups

### 4.1 The migration rule

The old API keeps running while the migrations run (step 4 before step 5). A new migration must therefore leave the running version working: **additive changes only** (new tables, new nullable columns, wider columns), or a short downtime is accepted and announced. Every migration so far is additive or narrows a length that no data used. A rename or a removal is split over two deployments: first add and use the new column, then drop the old one.

Migrations are **forward-only**. An older image does not undo a newer migration. To undo a schema change, restore the dump taken before it (section 4.3).

MySQL DDL is not transactional: a migration that fails half-way stays half-applied. This was seen in the T371 drill, where `Users.LastName` had already been changed and `FirstName` had not. That is why the dump comes first.

### 4.2 Backups

Every deployment makes one dump before migrating: `/var/backups/smart-estimate/<UTC>-<sha>.sql.gz`, mode 600, the newest 7 kept. The dumps stay on the server. Before a risky change, download a copy:

```bash
scp deploy@<server-ip>:/var/backups/smart-estimate/<file>.sql.gz .
```

### 4.3 Restore

The restore was drilled on the local stack (T370): the dump was loaded into a scratch database, and its row counts per table matched the source. In the commands below, the password is read inside the container from its own environment, so it never appears on the host.

**Drill, into a scratch database** (the live data is not touched):

```bash
# on the server
cd ~/smart-estimate
IMAGE_TAG=$(cat .deployed-tag) docker compose exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -e "CREATE DATABASE restore_check"'
gunzip -c /var/backups/smart-estimate/<file>.sql.gz | IMAGE_TAG=$(cat .deployed-tag) docker compose exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot restore_check'
# compare, e.g.: SELECT COUNT(*) FROM restore_check.Companies;  then
IMAGE_TAG=$(cat .deployed-tag) docker compose exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -e "DROP DATABASE restore_check"'
```

**Real restore** (replaces the live data with the dump):

```bash
# on the server
cd ~/smart-estimate
IMAGE_TAG=$(cat .deployed-tag) docker compose stop api
gunzip -c /var/backups/smart-estimate/<file>.sql.gz | IMAGE_TAG=$(cat .deployed-tag) docker compose exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_PASSWORD" mysql -u"$MYSQL_USER" "$MYSQL_DATABASE"'
# then deploy the image that matches the dump's schema: the <sha> in the dump's file name
IMAGE_TAG=<sha from the dump's file name> ./deploy.sh
```

`mysqldump` writes `DROP TABLE IF EXISTS` before each table, so loading the dump replaces every table it contains. Note that `deploy.sh` makes a new dump of the current state first, so the state just before the restore is kept too.

## 5. Rollback

There is no automatic rollback (plan P2). To go back, run `deploy.sh` with the previous tag, which every run prints (`previous: <sha>`) and which `.deployed-tag` held before:

```bash
# on the server
cd ~/smart-estimate
IMAGE_TAG=<previous sha> ./deploy.sh
```

This is safe when no migration came between the two versions. Otherwise the older API runs against the newer schema, which works only if the migration was additive (section 4.1); if it was not, restore the dump first (section 4.3).

Drill (T378, 2026-11-30), with no schema change between the two versions:

```bash
# on the server
IMAGE_TAG=<sha of 5631a6f> ./deploy.sh     # back to the deploy workflow commit
IMAGE_TAG=<sha of a183b14> ./deploy.sh     # forward again to the current main
```

```bash
# on the developer's computer, after each run
BASE_URL=https://<server-ip>.sslip.io EXPECTED_VERSION=<sha> tests/smoke/smoke-test.sh
```

After each run, `/health` reported the expected SHA and the smoke test passed 8 of 8. Each run made a backup, and 7 were kept.

The next push to `main` deploys the new `main` again, so a rollback lasts only until then. To keep a broken version out, revert its commit on `main` and let the pipeline deploy the revert.

## 6. Logs and the correlation id

Each container logs to Docker's `json-file` driver, 10 MB × 3 files per container.

- **API**: one JSON object per line, UTC timestamps, with the request's scopes (`TraceId`, `SpanId`, `RequestId`, `RequestPath`). No token, password, key or connection string is logged; a failed login logs the user id, or for an unknown email only a hash of it.
- **Caddy**: JSON access log on stdout. The `Authorization` header is logged as `["REDACTED"]`, and the response headers, including `X-Correlation-Id`, are logged too.

Every API response carries `X-Correlation-ID`, the request's W3C trace id. The API's `TraceId` and a `ProblemDetails` body's `traceId` carry the same id. To follow one request:

```bash
# on the developer's computer: get the id from a response
curl -s -D - -o /dev/null https://<server-ip>.sslip.io/api/auth/me | grep -i x-correlation-id

# on the server: the same id in both logs
cd ~/smart-estimate
IMAGE_TAG=$(cat .deployed-tag) docker compose logs caddy --since 10m | grep <correlation id>
IMAGE_TAG=$(cat .deployed-tag) docker compose logs api --since 10m | grep <correlation id>
```

Use `curl -s -D - -o /dev/null` (a real GET), not `curl -I`. `curl -I` sends HEAD, and the API answers 405 to HEAD on `/api/auth/me`.

Production check (T376, 2026-11-30): the API log lines were JSON with `TraceId`, `docker compose logs api | grep -c eyJ` (the JWT prefix) was `0`, and the login failures logged an email hash only.

**Expected warnings at start-up** (not errors):
- Two Data Protection warnings: the key ring is stored in `/home/app/.aspnet/DataProtection-Keys`, which is not persisted, and no XML encryptor is configured. The API does not use Data Protection (no cookies, no antiforgery; it uses JWT Bearer tokens), so a lost key ring has no effect.
- "Failed to determine the https port for redirect" on the first request: the API listens on HTTP behind Caddy, and Caddy redirects HTTP to HTTPS.

## 7. Health endpoints and the smoke test

| Endpoint | Answer | Use |
|---|---|---|
| `GET /health` | 200 `{"status":"Healthy","version":"<sha>"}`; never touches the database | Is this version running? |
| `GET /health/ready` | 200 `Healthy` when the database answers, otherwise 503 `Unhealthy` | Can it serve requests? |

Both are public, need no token and show no other detail.

`tests/smoke/smoke-test.sh` checks the live site in 8 steps and stops at the first failure with exit 1:

1. `/health` is Healthy and reports `EXPECTED_VERSION`;
2. `/health/ready` is Healthy;
3. the client's start page is served;
4. a throwaway company A registers and logs in;
5. A creates a material (201);
6. A reads it back: same name, unit and price;
7. a throwaway company B gets 404 for A's material;
8. a request without a token gets 401.

The workflow runs it after every deployment. To run it by hand (needs `curl`, `jq` and `openssl`):

```bash
BASE_URL=https://<server-ip>.sslip.io EXPECTED_VERSION=<sha> tests/smoke/smoke-test.sh
```

It prints `ok <n> <name>` per step, never a token or password. It sends 2 registrations and 2 logins, under the limit of 10 per minute per address, so do not run it more than twice a minute from the same address.

## 8. Cleaning up smoke-test companies

Each smoke run leaves two companies, `Smoke <run id> a` and `Smoke <run id> b`, with users `smoke-<run id>-{a,b}@smoke.invalid` and one material. There is no endpoint to delete a company (plan P4). They hold no personal data, and nobody else can see them. To remove them all:

```bash
# on the server
cd ~/smart-estimate
IMAGE_TAG=$(cat .deployed-tag) docker compose exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_PASSWORD" mysql -u"$MYSQL_USER" "$MYSQL_DATABASE"' <<'SQL'
SELECT c.Id, c.Name FROM Companies c
WHERE c.Id IN (SELECT u.CompanyId FROM Users u WHERE u.Email LIKE 'smoke-%@smoke.invalid');
DELETE FROM Companies
WHERE Id IN (SELECT u.CompanyId FROM Users u WHERE u.Email LIKE 'smoke-%@smoke.invalid');
SELECT ROW_COUNT() AS companies_deleted;
SQL
```

A smoke company has only users and one material, and both cascade when the company is deleted (`ON DELETE CASCADE` on `Users.CompanyId` and `Materials.CompanyId`). The `LIKE` pattern matches only the smoke test's own emails, so it is not meant for deleting real companies. The SQL was tried on 2026-11-30 against a throwaway MySQL 8.4 migrated with the API image's bundle. There were two smoke companies (one with a material) and one other company; the command listed and deleted the 2 smoke companies, their users and the material went with them, and the other company was untouched. Look at the `SELECT` result before trusting the `DELETE`, and take a dump first if in doubt (section 4.2).

## 9. Switching to a real domain

1. Point the domain's `A` record (and `AAAA` if used) at `<server-ip>` and wait until `dig +short <domain>` returns it.
2. **Use Let's Encrypt's staging CA first**, because failed attempts against the real CA count towards its rate limits and can block issuance for hours. In `deploy/Caddyfile`, uncomment the `acme_ca https://acme-staging-v02.api.letsencrypt.org/directory` line in the global block, through a pull request (the workflow copies the Caddyfile on every deployment).
3. On the server, set `SITE_ADDRESS=<domain>` in `.env`. In GitHub, set the `production` variable `SITE_ADDRESS` to the same value.
4. Apply it: `IMAGE_TAG=$(cat .deployed-tag) ./deploy.sh`, which recreates `api` (new `AllowedHosts`) and `caddy` (new site). `https://<domain>/health` must answer, with a certificate from the staging CA (the browser will not trust it; that is expected).
5. Comment the `acme_ca` line out again through a pull request. After its deployment, the real certificate is issued. Check it with `openssl s_client -connect <domain>:443 -servername <domain> </dev/null | grep issuer`.

The old `<server-ip>.sslip.io` address stops working, because it is no longer in `AllowedHosts` and Caddy has no site for it.

## 10. Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| **Certificate** errors, or the browser warns | DNS does not point at the server yet; port 80 or 443 is blocked; Let's Encrypt rate limit after repeated failures | `IMAGE_TAG=$(cat .deployed-tag) docker compose logs caddy --since 30m \| grep -i acme`. Check `dig +short <host>`, `sudo ufw status` and that nothing else listens on 80/443. While trying, use the staging CA (section 9). |
| **502** from Caddy | The API container is restarting or not running (a few seconds during every deployment are normal) | `IMAGE_TAG=$(cat .deployed-tag) docker compose ps` and `… logs api --since 5m`. A start-up error names the missing setting, e.g. `AllowedHosts must list …` or `ReverseProxy:TrustedNetwork`, which means `.env` or the Compose file is wrong. |
| **503** from `/health/ready` | The API cannot reach MySQL | `IMAGE_TAG=$(cat .deployed-tag) docker compose ps mysql` (must be `healthy`), `… logs mysql --since 10m`. Check that `MYSQL_*` in `.env` were not changed after the volume was created: MySQL creates the user only on the first start. |
| **Failed migration** (`Migration failed; API not restarted; backup: <path>`) | A migration could not be applied to the live data | The previous version keeps running, and the workflow is red. Read the error in the deploy job log (e.g. `Data too long for column …`). The migration may be half applied (section 4.1). Fix the data or the migration through a new pull request and deploy again. If the schema must go back, restore the dump named in the message (section 4.3). |
| `deploy.sh` waits 60 s, then "did not become ready with version <sha>" | The new API does not start, or the old one still answers | `IMAGE_TAG=<sha> docker compose logs api --since 5m`. Roll back with the command the script prints. |
| The pull fails with `denied` or `unauthorized` | A GHCR package is not public | Section 2.4. |
| `IMAGE_TAG must be set` | A `docker compose` command without `IMAGE_TAG` | Section 3.4. |
| The smoke test fails at step 4 with 429 | More than 10 registrations or logins per minute from one address | Wait a minute and run it again. |
