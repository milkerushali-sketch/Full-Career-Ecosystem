# PlacePro

A student career development and placement management system. Students manage
their profile, apply to jobs, and track interviews; placement officers and
admins manage companies, job postings, and the placement pipeline.

PlacePro is a pnpm monorepo. The frontend and backend packages live in separate
top-level folders, with shared TypeScript libraries alongside each side.

## Project structure

```text
frontend/
  mockup-sandbox/       Component preview sandbox
  placement-system/     React + Vite application
  api-client-react/     Generated React Query API client
backend/
  api-server/           Express API
  api-spec/             OpenAPI source contract and Orval config
  api-zod/              Generated Zod API schemas
  db/                   Drizzle schema and database connection
scripts/                Workspace setup and local dev launcher
README.md
```

The frontend calls the generated client in `frontend/api-client-react`. Vite
proxies `/api/*` requests to the API server, which uses the shared schema in
`backend/db`. When an API shape changes, update
`backend/api-spec/openapi.yaml` and regenerate the API packages.

## Prerequisites

- Node.js 24+
- pnpm 10+ (`corepack enable` with a modern Node installation)
- PostgreSQL 14+, locally or hosted

## Install

From the repository root:

```bash
pnpm install
```

This installs all workspace packages (`frontend/*`, `backend/*`, and
`scripts`); do not install dependencies separately inside a package.

## Configure environment

Copy the API template and provide your local database credentials:

```bash
cp backend/api-server/.env.example backend/api-server/.env
```

On PowerShell:

```powershell
Copy-Item backend/api-server/.env.example backend/api-server/.env
```

Set `DATABASE_URL` to your PostgreSQL connection string and replace
`SESSION_SECRET` with a long random value. The frontend has local defaults in
`frontend/placement-system/.env.example`; copy it to `.env` only if you need to
override those defaults.

Never commit real `.env` files. The root `.gitignore` excludes them while
allowing `.env.example` templates. For deployment, configure variables in
Vercel and Render dashboards instead of committing `.env.production` files.

## Set up the database

With `DATABASE_URL` set in `backend/api-server/.env`, push the schema:

```bash
pnpm --filter @workspace/db run push
```

To load demo data, run:

```bash
pnpm --filter @workspace/api-server exec tsx src/lib/seed.ts
```

The seed script is safe to rerun. It creates demo accounts:

| Role | Email | Password |
| --- | --- | --- |
| Student | student@placepro.edu | student@123 |
| Officer | officer@placepro.edu | officer@123 |
| Admin | admin@placepro.edu | admin@123 |

## Run locally

Start both services from the repository root:

```bash
pnpm run dev
```

The API listens on `http://localhost:8080` (health check:
`/api/healthz`) and the frontend on `http://localhost:5173`. Press `Ctrl+C` to
stop both services.

To start one service separately:

```bash
pnpm --filter @workspace/api-server run dev
pnpm --filter @workspace/placement-system run dev
```

## Useful commands

```bash
pnpm run typecheck
pnpm run build
pnpm --filter @workspace/db run push
pnpm --filter @workspace/api-spec run codegen
```

## Deployment

### Frontend on Vercel

Create a separate Vercel project for each Vite app:

| App | Vercel Root Directory | Output |
| --- | --- | --- |
| Placement system | `frontend/placement-system` | `dist/public` |
| Mockup sandbox | `frontend/mockup-sandbox` | `dist` |

Each app has its own `vercel.json`. Keep the repository's pnpm workspace
available to the build so the apps can resolve shared workspace packages. In
Vercel project settings, enable **Include source files outside of the Root
Directory in the Build Step** for these workspace-dependent projects. The
placement app rewrites `/api/*` to `https://full-career-ecosystem-1.onrender.com`; update
`frontend/placement-system/vercel.json` if the Render service hostname changes.
The mockup sandbox is a standalone preview and does not proxy API requests.

### API and PostgreSQL on Render

`render.yaml` declares the Express API and the existing `placepro-db` resource.
The API's `DATABASE_URL` is intentionally not linked to that Render database:
set it as a secret in Render to the existing Neon connection string. Also set
`SESSION_SECRET` when prompted; Render provides the API `PORT`.

The API build bundles the TypeScript entry point with the existing
`backend/api-server/build.mjs`; Render starts `dist/index.mjs`. Database schema
changes are intentionally not run during builds. Before the first deployment,
apply the schema once from a trusted environment with the production
`DATABASE_URL`:

```bash
pnpm --filter @workspace/db run push
```

For ongoing production schema changes, review the Drizzle changes and use a
controlled migration process rather than running schema pushes automatically
on every deploy. The additive skill provenance and suggestion schema is
documented in
[`backend/db/migrations/2026-12-16-skill-suggestions.sql`](./backend/db/migrations/2026-12-16-skill-suggestions.sql);
apply it through the same controlled process before deploying the matching API.

### Verify builds locally

```bash
pnpm install --frozen-lockfile
pnpm --filter @workspace/placement-system run build
pnpm --filter @workspace/mockup-sandbox run build
pnpm --filter @workspace/api-server run build
pnpm run dev
```

## Troubleshooting

- If Vite or esbuild is missing, run `pnpm install` from the repository root.
- If login fails or the API reports a missing database relation, push the
  schema and, if needed, run the seed script.
- If port 5173 or 8080 is already in use, stop the other process or change the
  corresponding `PORT` setting.
- If frontend API calls fail, confirm the API is running and that
  `API_PROXY_TARGET` in `frontend/placement-system/.env` points to it.

## Stack

- pnpm workspaces, Node.js, TypeScript
- API: Express, PostgreSQL, Drizzle ORM, Zod
- Frontend: React, Vite, Radix UI, TanStack Query
- API client and schemas generated with Orval from the OpenAPI contract
