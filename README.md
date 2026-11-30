# Smart Estimate Management Platform

## About the Project
A web application for construction service providers and contractors that
enables fast, error-free preparation of construction estimates from a
defined catalog of materials, works, prices, and norms, with automatic
recalculation of totals.

## Problem
Estimates are currently prepared in Excel spreadsheets or in programs
installed on a single computer, which limits work to one location, makes
price updates manual, and carries a high risk of errors.

## Target User Groups
- **Manager** – the company owner / estimator, manages the catalog and estimates.
- **Viewer** – an employee (e.g. on a construction site), sees only the
  lists of works and materials, without prices.

## Core Functionality (MVP)
- Registration with company creation
- Material and work catalog with work compositions (material norms)
- Project and estimate creation with automatic recalculation
- Estimate status: Draft / Confirmed
- Role-based viewing
- Export to Excel

## Project Status
**v1.0.0, deployed.** All features are implemented except the deferred
FR-025, FR-028 and FR-029, and the application runs in production on one
server (first deployed on 2026-11-30). What is met,
partly met or deferred, requirement by requirement, is in
docs/requirements-verification.md, and the release notes are in
docs/releases/v1.0.0.md.

## Technologies
- **Backend:** ASP.NET Core Web API (.NET)
- **ORM / Data Access:** Entity Framework Core (Microting.EntityFrameworkCore.MySql provider)
- **Database:** MySQL (managed via MySQL Workbench)
- **Frontend:** React (Vite, TypeScript)
- **Authentication:** ASP.NET Core Identity (password hashing) + JWT

## Deployment
One Ubuntu server runs the application with Docker Compose
(`deploy/docker-compose.yml`):

- **caddy** serves the built React client over HTTPS (Let's Encrypt
  certificate) and forwards `/api` and `/health` to the API on the same
  origin;
- **api** is the ASP.NET Core API; the same image also holds the EF Core
  migrations bundle;
- **mysql** is MySQL 8.4, with its data in a named volume.

Only Caddy is reachable from outside. The images are built by GitHub Actions
and pulled from GitHub Container Registry. Settings and secrets live only in
the server's `.env` file and in the GitHub Environment `production`, never in
the repository. `GET /health` reports the deployed commit.

Setup, deployment, backups, rollback, logs and troubleshooting:
docs/deployment.md.

## Continuous Integration
GitHub Actions runs `.github/workflows/ci.yml` on every pull request that
targets `main` and on every push to `main`. It has three jobs, and a pull
request can be merged only when all three are green: the GitHub ruleset
`main-protection` on `main` requires a pull request and the status checks
`backend`, `frontend` and `docker`, and blocks force pushes and deleting
`main`.

- **backend**: `dotnet restore`, then `dotnet build` and `dotnet test`
  (Release), then `dotnet list package --vulnerable --include-transitive`,
  which fails the job if any NuGet package has a known vulnerability.
- **frontend** (in `client/`): `npm ci`, `npm run lint`, `npm run test`,
  `npm run build`, then `npm audit --omit=dev --audit-level=moderate`.
- **docker**: builds the API image (`server/`) and the web image (`client/`)
  without pushing them, so a broken Dockerfile cannot be merged.

### Deployment workflow
After CI succeeds for a push to `main`, `.github/workflows/deploy.yml` checks
out the same commit and runs three jobs in order, one deployment at a time:

- **images**: builds both images and pushes them to GitHub Container Registry,
  tagged with the commit SHA;
- **deploy** (GitHub Environment `production`): copies `deploy/docker-compose.yml`,
  `deploy/Caddyfile` and `deploy/deploy.sh` to the server over SSH and runs
  `deploy.sh`, which backs up the database, applies the migrations and starts
  the new version only if they succeeded;
- **smoke**: runs `tests/smoke/smoke-test.sh` against the live site and checks
  that it reports the new commit.

### Release packages
After CI succeeds on `main`, `.github/workflows/release.yml` checks out the
same commit, publishes the API (`dotnet publish`, Release) and builds the
client (`npm run build`), and uploads them as two workflow artifacts:
**api** (the published API) and **client** (`client/dist`). Download them from
the Release run's page under GitHub Actions. They contain no secrets: the
deployment environment supplies `ConnectionStrings__DefaultConnection`,
`Jwt__Key` and `AllowedHosts` (see docs/architecture.md, section 4).

The tests use an in-memory SQLite database, so CI needs no MySQL and no real
secrets. `Jwt__Key` is a dummy value set in the workflow; never put a real
key or connection string there.

To run the same checks locally before opening a pull request:

```bash
cd server && dotnet build && dotnet test
dotnet list SmartEstimatePlatform.slnx package --vulnerable --include-transitive
cd ../client && npm ci && npm run lint && npm run test && npm run build && npm audit --omit=dev
```

## Documentation
- docs/requirements.md – full project requirements specification
- docs/ux.md – user experience, user flows, and wireframes
- docs/architecture.md – technology stack, layers and hosting
- docs/deployment.md – production setup, deployment, backups, rollback and troubleshooting
- docs/requirements-verification.md – every requirement with its status and evidence
- docs/testing-strategy.md – how the platform is tested, CI and the smoke test
- docs/security-review.md – threat model, controls and accepted limitations
- docs/releases/v1.0.0.md – release notes
- specs/ – Spec Kit feature specifications
