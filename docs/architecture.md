# Architecture

## 1. Technology Stack

| Layer | Choice | Reason |
|---|---|---|
| Backend | ASP.NET Core (latest stable .NET version) | Required by assignment; mature Web API framework with built-in DI and testability. |
| Frontend | React + Vite + TypeScript | Component-based SPA fits the role-dependent, form-heavy UI; TypeScript reduces runtime errors in estimate calculation data. |
| Database | MySQL (managed via MySQL Workbench) | Free relational database with an exact DECIMAL type for money values (NFR-006); managed with MySQL Workbench. |
| ORM / data access | Entity Framework Core, with Microting.EntityFrameworkCore.MySql provider | Standard .NET data-access approach; provides migrations. Microting chosen over Pomelo because it actively tracks the current EF Core version, while Pomelo's latest release only supports EF Core 9. |
| Authentication | ASP.NET Core Identity (hashing only) + JWT Bearer tokens | Identity's hasher; JWT fits a separate SPA + API architecture without server-side sessions. Tokens are not only left to expire: logout (`POST /api/auth/logout`) and a password reset increase the user's token version, so every earlier token is rejected on its next request (docs/security-review.md section 3, the "Logout" row). |
| Backend testing | xUnit + WebApplicationFactory (integration tests) | Standard .NET test framework; integration tests verify role/company data isolation end-to-end. |
| Frontend testing | Vitest + React Testing Library | Native Vite integration; tests component behaviour, not implementation details. |
| Excel export | ClosedXML | Open-source, MIT-licensed, generates .xlsx server-side without commercial licensing concerns. |
| API documentation | Hand-written endpoint contracts in specs/*/contracts | No generated API description is published (feature 018): nothing read the OpenAPI document, and its 89 response-type attributes had to be maintained by hand. The OpenAPI and the never-used Swashbuckle packages were removed. |
| HTTP client | Fetch API (native) | No extra dependency needed for this project's size. |
| Routing | React Router | Standard for role-dependent, multi-screen SPA navigation. |
| Hosting | One Ubuntu VPS with Docker Compose (feature 022) | One small server is enough for the expected load; Compose runs MySQL, the API and the web server with one file (`deploy/docker-compose.yml`), and the same stack runs locally. No orchestrator is needed for one host (Constitution II.6). |
| Web server and TLS | Caddy 2.11 (`caddy:2.11-alpine`, in the web image) | Serves the built client, proxies `/api` and `/health` to the API on the same origin, and obtains and renews the Let's Encrypt certificate by itself, with HTTP to HTTPS redirection and HTTP/3. One small config file (`deploy/Caddyfile`). |
| Container registry | GitHub Container Registry (GHCR) | The images are built by GitHub Actions from the exact commit CI tested and tagged with its SHA; the server only pulls them, so it needs no SDK or Node, and a rollback is the previous tag (plan P1). Free for a public repository. |

## 2. Application Architecture

| Layer | Responsibility |
|---|---|
| Frontend | Renders UI, handles role-based navigation and client-side validation, calls the API. Contains no business logic — e.g. it does not calculate estimate totals itself, only displays what the API returns. |
| API layer (Controllers) | Receives HTTP requests, authenticates the user (JWT), authorizes by role, delegates to the Application layer, returns HTTP responses. Contains no business rules. |
| Application / business logic layer | Implements all business rules: estimate calculations (decimal arithmetic and rounding), status transitions, input validation (ranges, fixed units, duplicates), company/role permission checks. |
| Data access layer | Entity Framework Core, entity configurations, migrations, queries. Translates application-layer requests into database operations. |
| Database | MySQL; persists all companies, users, materials, works, projects, and estimates. |

## 3. Repository Structure

```
/
├── server/
│   ├── SmartEstimatePlatform.slnx
│   └── SmartEstimatePlatform.Api/       # ASP.NET Core Web API project
│       ├── Controllers/                 # API endpoints — HTTP concerns only, no business logic
│       ├── Data/                        # EF Core DbContext, database configuration
│       ├── Migrations/                  # EF Core migrations
│       ├── Models/
│       │   ├── DTOs/                    # Request/response objects exposed via the API
│       │   └── Entities/                # Domain entities and fixed lists (e.g. measurement units)
│       └── Services/                    # Business logic, calculations, rules (the Application layer)
├── client/
│   └── src/
│       ├── api/                         # Typed functions calling the backend API
│       ├── assets/                      # Images, icons, static files
│       ├── components/                  # Shared UI pieces (ConfirmDialog, form fields, tables)
│       ├── interfaces/                  # Shared TypeScript types/interfaces
│       ├── pages/                       # Screen-level components (Dashboard, EstimateEditor, ...)
│       ├── styles/                      # Global/shared CSS
│       └── utils/                       # Helpers (auth storage, formatting)
├── tests/
│   ├── server/                          # xUnit unit + integration tests
│   ├── client/                          # Vitest + React Testing Library tests
│   └── smoke/                           # smoke-test.sh, run against the deployed site
├── docs/                                # requirements.md, ux.md, architecture.md, wireframes/
├── deploy/                              # Production stack: docker-compose.yml, Caddyfile, deploy.sh, env.example
├── specs/                               # Spec Kit feature specifications
├── .specify/                            # Spec Kit templates, scripts and the constitution
├── .github/
├── AGENTS.md
└── README.md
```

## 4. Deployment Security Settings

Set outside the repository, as environment variables, in every environment other than Development (features 021 and 022):

| Setting | Value | Why |
|---|---|---|
| `AllowedHosts` | The API's host names, separated by `;` (e.g. `estimates.example.lt`) | Only these hosts are served. The app refuses to start outside Development while it is missing or `*` (F7). `appsettings.json` keeps `*` for local runs; the tests list their own hosts. |
| `ReverseProxy__TrustedNetwork` | The reverse proxy's network as a CIDR (e.g. `172.30.0.0/24`, the Docker network) | `X-Forwarded-For` and `X-Forwarded-Proto` are accepted only from this network, for one hop, so the rate limit sees the real client and a forwarded HTTPS request gets HSTS. Required outside Development: the app refuses to start while it is missing or not a CIDR (feature 022). Optional in Development. |
| `APP_VERSION` | Optional; the commit SHA the image was built from | Reported by `GET /health`; `dev` when not set. |
| `RateLimiting__Auth__PermitLimit`, `RateLimiting__Auth__WindowSeconds` | Optional; default 10 requests per 60 seconds | Login and registration together are limited per client address; above the limit the API answers 429 with `Retry-After` (F4). |
| `Jwt__Key`, `ConnectionStrings__DefaultConnection` | Secrets | See docs/security-review.md section 7. |

- **Reverse proxy**: the rate limit uses the client's IP address. Behind a reverse proxy every request would come from the proxy's address, so one attacker could block logins for everyone. Since feature 022 (T358), `UseForwardedHeaders` runs first in the pipeline and trusts `X-Forwarded-For` and `X-Forwarded-Proto` only from `ReverseProxy__TrustedNetwork`, with one hop; the same headers from any other address are ignored (`ForwardedHeadersTests`).
- **Health endpoints** (feature 022, T357): `GET /health` (liveness) answers 200 with `{"status":"Healthy","version":"<APP_VERSION>"}` and never touches the database. `GET /health/ready` answers `Healthy` (200) when the database can be reached, otherwise `Unhealthy` (503), with no other detail. Both are public, need no token and are not rate limited.
- **Logs and correlation id** (feature 022, T359, T360): every response carries `X-Correlation-ID`, the request's W3C trace id.
  - Outside Development the console log is JSON, one entry per line, with UTC timestamps and the request's scopes (`TraceId`, `SpanId`, `RequestId`, `RequestPath`).
  - `TraceId` equals `X-Correlation-ID`, so it finds every entry of one request; a `ProblemDetails` body's `traceId` contains the same id.
  - No entry holds a password, token, key or connection string (`ProductionLoggingTests.Requests_LogNoKeyOrConnectionString`).
  - Behind the proxy the API listens on HTTP only, so its HTTPS redirection logs "Failed to determine the https port for redirect" on the first request. This is expected: the proxy redirects HTTP to HTTPS.
- **Security headers**: every API response carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` (the API serves only JSON and files, never pages).
- **Hosted client CSP**: the web server that serves the built React client (`client/dist`) must send its own policy (since feature 022, Caddy sends it from `deploy/Caddyfile`, section 5), at least `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`, plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. The client uses no inline scripts, no `eval` and no external origins, so it needs nothing more; the API must be reached on the same origin (as the Vite proxy does today), otherwise `connect-src` and a CORS policy must name it. This policy is the main protection of the token kept in `localStorage` (docs/security-review.md, Accepted limitations).

## 5. Hosting

Feature 022 (`specs/022-deployment`). How to set it up, deploy, roll back and troubleshoot: docs/deployment.md.

### 5.1 Containers

One Ubuntu 24.04 VPS runs one Compose project, `smart-estimate` (`deploy/docker-compose.yml`):

| Service | Image | Port | Volumes | Role |
|---|---|---|---|---|
| `caddy` | `ghcr.io/deividassiaulys-cloud/smart-estimate-web:<sha>` (`caddy:2.11-alpine` + `client/dist` in `/srv`) | publishes `80`, `443`, `443/udp` | `caddy-data`, `caddy-config`; `./Caddyfile` mounted read-only | TLS, HTTP → HTTPS redirect, the client's files and headers, reverse proxy to `api` |
| `api` | `ghcr.io/deividassiaulys-cloud/smart-estimate-api:<sha>` (`aspnet:10.0`, user `app` 1654) | `8080` inside the network only | none | The ASP.NET Core API |
| `migrate` | the same API image, entry point `/app/efbundle` | none | none | One-off (profile `migrate`): applies pending EF Core migrations before a new `api` starts, with exactly the `api` environment |
| `mysql` | `mysql:8.4` | `3306` inside the network only | `mysql-data` | The database; root only from inside its own container |

```
 Browser ──HTTPS 443──► caddy ──http://api:8080──► api ──mysql:3306──► mysql
 (same origin:          │                          ▲
  /, /assets/*,         └─ /srv (React build)      │ migrate (one-off, before api)
  /api/*, /health*)
                   network "internal" 172.30.0.0/24; only caddy publishes ports
```

`<sha>` is the commit the image was built from. The API reports it as `version` in `GET /health` (`APP_VERSION`).

### 5.2 Network and ports

- All four services are on one bridge network, `internal`, with the fixed subnet `172.30.0.0/24`. `ReverseProxy__TrustedNetwork` has the same value, so the API trusts `X-Forwarded-For` and `X-Forwarded-Proto` from Caddy only, for one hop (section 4).
- Only `caddy` publishes host ports: 80/tcp (redirect to HTTPS and the ACME HTTP challenge), 443/tcp and 443/udp (HTTP/3). `api` (8080) and `mysql` (3306) publish nothing; from outside, both ports time out (T376).
- The host firewall (ufw) allows 22/tcp, 80/tcp, 443/tcp and 443/udp.

### 5.3 Request path

The site has one address, `SITE_ADDRESS` (`<server-ip>.sslip.io` today), which is also the API's `AllowedHosts`. `deploy/Caddyfile` routes by path:

| Path | Handled by | Headers |
|---|---|---|
| `/api/*` | `reverse_proxy api:8080` | the API's own: CSP `default-src 'none'; frame-ancestors 'none'`, `nosniff`, `DENY`, `no-referrer`, HSTS (for a forwarded HTTPS request), `X-Correlation-ID` |
| `/health*` (`/health`, `/health/ready`) | `reverse_proxy api:8080` | the same |
| everything else | `file_server` from `/srv`; unknown paths fall back to `/index.html` (`try_files`), so client routes such as `/projects/5` load the app | the client CSP of section 4, `nosniff`, `no-referrer`, `X-Frame-Options: DENY`, HSTS; `Cache-Control: public, max-age=31536000, immutable` for `/assets/*`, `no-cache` for the rest |

Because the client and the API share one origin, the client calls `/api/...` with relative URLs, as with the Vite dev proxy locally. No CORS policy is needed, and the client CSP's `connect-src 'self'` covers the API.

A request to `/api/...`:
1. reaches Caddy over HTTPS, which terminates TLS, adds `X-Forwarded-For` and `X-Forwarded-Proto: https`, and forwards it to `api:8080` over HTTP;
2. the API's `UseForwardedHeaders` (first in the pipeline) accepts those headers because they come from `172.30.0.0/24`, so the rate limiter sees the real client address and the request counts as HTTPS;
3. the API answers with its own headers and `X-Correlation-ID`. Caddy logs the request as JSON (with `Authorization` redacted), and the API logs it as JSON with the same id as `TraceId`.

### 5.4 Deployment

GitHub Actions builds both images on every green CI run on `main`, pushes them to GHCR, and runs `deploy/deploy.sh` on the server over SSH. The script backs up the database, runs `migrate`, replaces `api` and `caddy`, and waits for `/health`. A smoke test then checks the live site (docs/deployment.md, section 3). Settings and secrets come from the server's `.env` and the GitHub Environment `production`. None of them is in the repository or in an image (docs/security-review.md, section 7).
