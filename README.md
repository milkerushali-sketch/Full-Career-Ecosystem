# PlacePro

A student career development and placement management system. Students manage
their profile, apply to jobs, and track interviews; placement officers and
admins manage companies, job postings, and the placement pipeline.

This project is a **pnpm monorepo**. It contains the PlacePro frontend, API,
database schema, and generated API contracts. The instructions below cover
running it locally in VSCode on Windows, macOS, or Linux.

## Project structure

```
.
├── artifacts/
│   ├── api-server/                  Express API, normally on port 8080
│   │   ├── src/
│   │   │   ├── index.ts             API server entry point
│   │   │   ├── app.ts               Express middleware and router setup
│   │   │   ├── routes/               Auth, students, jobs, admin, and other APIs
│   │   │   └── lib/                  Auth, AI, PDF, resume, logging, and seed code
│   │   ├── .env.example              API environment variable template
│   │   └── package.json              API scripts and dependencies
│   ├── placement-system/            React + Vite frontend, normally on port 5173
│   │   ├── src/
│   │   │   ├── App.tsx               Client routes and protected routes
│   │   │   ├── main.tsx              React and TanStack Query bootstrap
│   │   │   ├── pages/                Login, student, officer, and admin screens
│   │   │   ├── components/           Layout and reusable UI components
│   │   │   ├── lib/auth.tsx           Browser session and current user state
│   │   │   └── hooks/                Mobile and toast hooks
│   │   ├── vite.config.ts             Build and local API proxy configuration
│   │   └── package.json               Frontend scripts and dependencies
│   └── mockup-sandbox/               Optional component preview application
│       ├── src/components/mockups/    Previewable mockup components
│       ├── mockupPreviewPlugin.ts     Generates the mockup component registry
│       └── package.json               Sandbox scripts and dependencies
├── lib/
│   ├── db/                           Database connection and Drizzle schema
│   │   └── src/schema/                Users, profiles, projects, and placement tables
│   ├── api-spec/                      OpenAPI source contract
│   │   └── openapi.yaml               Endpoint and data model definitions
│   ├── api-zod/                       Generated Zod API schemas
│   └── api-client-react/              Generated fetch functions and React Query hooks
├── scripts/
│   ├── dev.cjs                        Starts or reuses the API and frontend
│   └── preinstall.cjs                 Install-time workspace preparation
├── docker-compose.yml                 Optional local PostgreSQL setup
├── render.yaml                        Render deployment for API and frontend
├── package.json                       Root install, dev, typecheck, and build commands
├── pnpm-workspace.yaml                Workspace packages and dependency catalog
├── tsconfig.json                      Root TypeScript project references
├── tsconfig.base.json                 Shared TypeScript compiler settings
├── pnpm-lock.yaml                     Locked dependency versions
└── README.md                          Project setup and architecture guide
```

### How the code fits together

1. A page in `artifacts/placement-system/src/pages/` calls a generated hook
   from `lib/api-client-react`.
2. The generated client sends an `/api/*` request. During local development,
   Vite proxies that request to the API on port 8080.
3. A route in `artifacts/api-server/src/routes/` authenticates the request,
   validates or interprets its data, and uses the shared Drizzle tables from
   `lib/db`.
4. The API returns JSON, and TanStack Query updates the page cache. On a page
   refresh, the frontend requests the data again from the database.
5. When an API shape changes, update `lib/api-spec/openapi.yaml`, regenerate
   `lib/api-zod` and `lib/api-client-react`, then typecheck the affected apps.

The frontend proxies `/api/*` requests to the API server. The root `dev`
command starts both services together.

## Prerequisites

- **Node.js 24+** — https://nodejs.org (check with `node -v`)
- **pnpm 10+** — `corepack enable` (bundled with modern Node) or
  `npm install -g pnpm`; check with `pnpm -v`
- **PostgreSQL 14+**, either:
  - installed locally (https://www.postgresql.org/download/), or
  - a free hosted instance (e.g. [Neon](https://neon.tech),
    [Supabase](https://supabase.com), or Docker: `docker run --name placepro-db -e POSTGRES_PASSWORD=postgres -p 5432:5432 -d postgres:16`)

Recommended VSCode extensions: **ESLint**, **Prettier**, **Tailwind CSS
IntelliSense**.

## 1. Install dependencies

```bash
git clone https://github.com/milkerushali-sketch/Full-Career-Ecosystem.git
cd Full-Career-Ecosystem
pnpm install
```

This installs dependencies for every package in the monorepo (`artifacts/*`
and `lib/*`) in one step — you do not need to run `pnpm install` inside each
folder.

## 2. Configure environment variables

Copy the API example env file and fill in your local PostgreSQL credentials:

```powershell
Copy-Item artifacts/api-server/.env.example artifacts/api-server/.env
```

Edit `artifacts/api-server/.env`:

- `DATABASE_URL` — your Postgres connection string, e.g.
  `postgresql://postgres:postgres@localhost:5432/placepro`
- `SESSION_SECRET` — any long random string (used to sign JWTs). Generate one
  with:
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```

The frontend has working local defaults and does not require an `.env` file.
To override them, create `artifacts/placement-system/.env` from its example.

The root `pnpm run dev` command loads both `.env` files automatically. Never
commit a real `.env` file; only the `.env.example` files belong in Git.

## 3. Set up the database

With `DATABASE_URL` set in `artifacts/api-server/.env`, push the schema and
load demo data:

```powershell
pnpm --filter @workspace/db run push
pnpm --filter @workspace/api-server exec tsx src/lib/seed.ts
```

The seed script is safe to re-run — it uses `onConflictDoNothing()`. It
creates demo accounts:

| Role    | Email                | Password    |
| ------- | -------------------- | ----------- |
| Student | student@placepro.edu | student@123 |
| Officer | officer@placepro.edu | officer@123 |
| Admin   | admin@placepro.edu   | admin@123   |

## 4. Run the app

Once `artifacts/api-server/.env` contains a valid `DATABASE_URL` and
`SESSION_SECRET`, start the complete application with one command from the
repository root:

```powershell
pnpm run dev
```

The command starts the API on `http://localhost:8080` and the frontend on
`http://localhost:5173`. Press `Ctrl+C` to stop services started by the
command. If either port is already in use by a running instance, the launcher
reuses that service instead of starting a duplicate process.

If the environment file is not configured yet, the command prints the missing
variable and exits without starting an incomplete app.

### Manual startup

If you need to run services separately, use two terminals. On PowerShell, set
the environment variables before each command:

**Terminal 1 — API server:**

```powershell
$env:DATABASE_URL = (Get-Content artifacts/api-server/.env | Where-Object { $_ -match '^DATABASE_URL=' }).Split('=', 2)[1].Trim('"')
$env:SESSION_SECRET = (Get-Content artifacts/api-server/.env | Where-Object { $_ -match '^SESSION_SECRET=' }).Split('=', 2)[1].Trim('"')
$env:PORT = "8080"
pnpm --filter @workspace/api-server run dev
```

Runs at `http://localhost:8080` (health check: `/api/healthz`).

**Terminal 2 — frontend:**

```powershell
$env:PORT = "5173"
$env:BASE_PATH = "/"
$env:API_PROXY_TARGET = "http://localhost:8080"
pnpm --filter @workspace/placement-system run dev
```

Runs at `http://localhost:5173`. Open that URL in your browser and sign in
with one of the demo accounts above.

## Other useful commands

```bash
pnpm run typecheck                                        # typecheck everything
pnpm run build                                             # typecheck + build everything
pnpm run dev                                               # start API and frontend together
pnpm --filter @workspace/db run push                       # push DB schema changes
pnpm --filter @workspace/api-spec run codegen               # regenerate API hooks/schemas from the OpenAPI spec
```

## Troubleshooting

- **`sh: vite: command not found` / `Cannot find package 'esbuild'`** —
  dependencies aren't installed. Run `pnpm install` from the repo root (not
  inside an `artifacts/*` folder).
- **`relation "users" does not exist"` / login fails with a 500** — the
  database schema hasn't been pushed and/or seeded yet. Run step 3 above.
- **`EADDRINUSE` / port already in use** — another instance is already
  running. Use `pnpm run dev`; it reuses services already listening on ports
  5173 and 8080. To find a process on Windows, run
  `Get-NetTCPConnection -LocalPort 5173,8080 -State Listen`.
- **`spawn EINVAL` on Windows** — use the root `pnpm run dev` command. The
  launcher handles Windows `pnpm.cmd` execution automatically.
- **Frontend loads but API calls fail / 404 on `/api/...`** — make sure the
  API server is running and that `API_PROXY_TARGET` in
  `artifacts/placement-system/.env` matches the API server's `PORT`.
- **Login page shows nothing / blank screen** — check both terminal logs for
  errors, and check the browser console.

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5, PostgreSQL + Drizzle ORM, Zod validation
- Frontend: React + Vite, Radix UI, TanStack Query
- API client/schemas generated via Orval from an OpenAPI spec (`lib/api-spec`)

## Deploying On Render

The repository includes `render.yaml` for a two-service Render deployment:
`placepro-api` runs the Express API and `placepro-frontend` serves the built
Vite application. In Render, use **Blueprints** and select this repository.

Set `DATABASE_URL` and `SESSION_SECRET` as secret environment variables for
the API service. Do not use `pnpm install --filter @workspace/api-server` as
the build command: it omits dependencies from the shared `lib/*` workspaces.
The API build must install from the repository root with:

```bash
pnpm run build:api:deploy
```

After the API database is provisioned, run the schema push once with the
production `DATABASE_URL`, then seed only if demo data is wanted:

```bash
pnpm --filter @workspace/db run push
pnpm --filter @workspace/api-server exec tsx src/lib/seed.ts
```

Replace `placepro-api.onrender.com` in `render.yaml` with the actual Render
API service hostname if Render assigns a different name or region URL.
