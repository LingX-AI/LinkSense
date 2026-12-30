# Development startup and environment consistency

The default `pnpm dev` applications run in Linux containers. Development and the runtime baseline pin Node images by digest for their respective Linux distributions. Prisma Client is generated inside Linux. PostgreSQL and Redis use the base Compose configuration, while task workers use the production Dockerfile. Development retains source hot reload. Production runs compiled artifacts. Before release, run `pnpm build` and validate production images with `pnpm dev:prod`.

## Host development without local Docker

`pnpm dev:host` runs Web, API, the Runner controller, and per-user
task workers as host Node.js processes. It does not invoke Docker. Use this mode
for trusted local development when Docker Desktop or a local Docker Engine would
be too heavy. It is not a production deployment mode.

The controller provisions a host-only `linksense-plugin-stdio` launcher under
`LINKSENSE_USER_DATA_ROOT` so credential-bound STDIO plugins use the same
credential projection as Docker workers. The launcher points to the current
checkout and Node.js runtime; it does not install a global command.

### Requirements

- Use Node.js 24.22.3 or newer in the 24.x line and the pnpm version declared
  in the root `package.json` to cover all Agents.
- Python 3.12+ with the standard-library `venv` module available. Host task
  workers create a per-user virtual environment with `python3 -m venv` on
  macOS and Linux and `python -m venv` on Windows.
- A running PostgreSQL database and Redis instance reachable from the host.
  PostgreSQL credentials must be allowed to run the committed Prisma migrations,
  and the target database must already exist.
- Repository dependencies installed with `pnpm install --frozen-lockfile`.

No Agent CLI is required to start the services. Host development uses your
own PostgreSQL, Redis, and optional remote services.

### Native Windows development

1. For Agents that run Bash commands, install [Git for Windows](https://gitforwindows.org/)
   and put its `cmd` directory on `PATH`. WSL is optional.
2. Check `python --version` in PowerShell. For Codex, if only
   `codex.cmd` is available and Runner cannot locate the native binary, set
   `CODEX_BIN` in `.env.host` to the absolute path of `codex.exe`. Forward
   slashes work in this path.
3. Keep the checkout and user data on a local NTFS volume with directory
   junction support. Use a private data directory accessible only to your
   development account. Workers share that account and inherit Windows ACLs.
   Writers flush files and skip directory flushes on Windows.

### Minimal Core configuration

Core mode disables knowledge-base processing, so Elasticsearch and Docling are
not required. The development-only local filesystem storage adapter removes the
MinIO requirement. Start from the tracked minimal template:

```powershell
if (-not (Test-Path .env.host)) { Copy-Item deploy/development/env.host.example .env.host }
```

On macOS and Linux, run `cp -n deploy/development/env.host.example .env.host`
from the repository root.

Edit only these values when necessary:

- `DATABASE_URL`: a host-reachable PostgreSQL URL. URL-encode credentials.
- `REDIS_URL`: a host-reachable Redis URL; `redis://` and `rediss://` are
  supported by the client.
- The five distinct `LINKSENSE_*_SECRET` or key values. The template values are
  safe only for a private local machine.
- `LINKSENSE_DEV_WEB_ORIGIN` and `LINKSENSE_DEV_WEB_PORT` together if port 5273
  is unavailable. API 4000 and Runner 4010 have corresponding
  `LINKSENSE_DEV_*` overrides; the Help Center currently uses port 3001.

Do not add MinIO, Elasticsearch, or Docling variables for the minimal setup.
Local objects are persisted under
`LINKSENSE_USER_DATA_ROOT/.object-storage`; the default root is
`.data/users` inside the repository.

### Choosing an Agent

Choose an Agent during setup or under **System Settings → Default Agent**.
New tasks, application sessions, development tasks, automations and side
chats use that choice. Existing tasks keep their original Agent. An unavailable
Agent does not prevent another one from running. Discovery does not download packages.

- Pi, Claude and AI SDK use the workspace dependencies.
- Selecting DeepSeek Harness checks its [Node.js requirement](../../packages/ai-adapter/src/dsh-bridge/package.json)
  and prepares the locked installation in `LINKSENSE_USER_DATA_ROOT/.dsh-runtime`.
- For Codex, install the CLI matching `apps/runner/src/codex/runtime-version.json`
  on `PATH` or set `CODEX_BIN`. The Worker verifies it on detection and use.
  Public knowledge Q&A requires the restricted Codex session. Publishing a public
  site requires its confirmation flow.

### Start and stop

```sh
corepack enable
corepack prepare pnpm@12.25.1 --activate
pnpm install --frozen-lockfile
pnpm dev:host
```

On every start, the launcher reads `.env.host`, validates host-reachable
dependencies and free loopback ports, generates Prisma Client, runs
`prisma migrate deploy` and the idempotent seed. Use a dedicated development
database. Readiness requires Runner, API, and Web to respond. To include the
Help Center and its bilingual proxy checks, run `pnpm dev:host --docs`.

Press `Ctrl+C` to stop the active session and its child processes. Use
`pnpm dev:host:cleanup` only when the terminal was lost, the parent process
exited unexpectedly, or a registered child still holds a development port.
On Windows the cleanup command verifies registered processes with PowerShell
`Get-CimInstance` before using `taskkill` to stop their process trees.

Default endpoints:

- Web: `http://localhost:5273`
- API: `http://localhost:4000`
- Runner: `http://localhost:4010`
- Help Center (with `--docs`): `http://localhost:5273/help/`

### Optional remote services and Full edition

Host mode may use remote PostgreSQL, Redis, and S3-compatible MinIO endpoints.
Set `LINKSENSE_OBJECT_STORAGE_PROVIDER=minio` and provide all documented
`MINIO_*` values when remote object storage is desired. Full edition also
requires host-reachable Elasticsearch and Docling configuration; it is not part
of the minimal setup. Container-only names such as `postgres`, `redis`, `minio`,
`api`, `runner`, and `host.docker.internal` are rejected instead of silently
changing providers.

For dependencies that only listen on the remote server's loopback, configure
`LINKSENSE_DEV_SSH_TARGET` with an SSH host alias and
`LINKSENSE_DEV_SSH_FORWARDS` with comma-separated `local:remote` port pairs.
For example, `19080:19080` forwards Appwrite; its
`LINKSENSE_APPWRITE_ENDPOINT` is then `http://127.0.0.1:19080/v1`. Set the other
Appwrite variables described in [public-site hosting](../../docs/development/web-site-sharing.md).
The dynamic apps base URL still reaches the local API, for example
`http://apps.localhost:4000`.

Keep `pnpm dev:dependencies` running in one terminal, then run `pnpm dev:host`
in another. Stop the tunnel with `Ctrl+C`. To select another ignored environment
file, use `LINKSENSE_ENV_FILE=.env.other pnpm dev:dependencies` and
`LINKSENSE_ENV_FILE=.env.other node scripts/dev/dev-host.mjs`. Both dependency
addresses and SSH settings come from that file; no server address is built into
the launcher.

The optional [Appwrite Compose override](appwrite.override.yml) applies to the
official Appwrite 2.7.2 PostgreSQL installation and requires Docker Compose
2.24.4 or later for `!override`. Use a dedicated
`COMPOSE_PROJECT_NAME`, set `_APP_COMPUTE_RUNTIMES_NETWORK` to
`<project>-runtimes` and `_APP_BUILDS_VOLUME` to `<project>-builds`. Preserve the
official executor's `/tmp:/tmp` bind: native runtime mounts use the same host
path. Set
`LINKSENSE_APPWRITE_EXECUTOR_NAME` to a unique name of at most four characters
(default `exc1`); longer names exceed the native runtime ID limit. Pre-pull
`openruntimes/node:v5-24` and
`ghcr.io/open-runtimes/orchestrator/job-sidecar:4.0.0` on that server before the
first function build. Start with
`docker compose -f docker-compose.yml -f appwrite.override.yml up -d`.
It scopes container/network names, connects the API to function runtimes, and
publishes only the HTTP management port on server loopback. Use SSH for local
development access. Keep the private `.env`, data and backups outside Git.
Moving an existing installation also requires its database, volumes and
encryption material; copying the Compose files alone does not migrate data.

### Isolation and production invariants

The `local-process` Worker Provider uses child processes and the same Worker
contract as Docker, but provides no container, cgroup, filesystem, or network
isolation. Run only trusted tasks and plugins. The launcher forces loopback
listeners and development mode. Runner configuration rejects `local-process`
outside development or on a non-loopback controller, and API configuration
rejects local filesystem object storage in production or Full edition.

Host mode also disables the built-in `linksense-browser` Skill, managed browser
MCP server, and browser-specific prompt context because the bundled Chromium
runtime is available only in Docker Workers. Use `pnpm dev` for tasks that need
the managed browser.

The normal `pnpm dev`, production Compose files, and release installation remain
Docker-based. Their Runner configuration defaults to the `docker` provider and
continues to create the existing per-user worker containers. `.env.host` is
ignored by Git and is read only by `pnpm dev:host`; Docker workflows continue to
use `.env` or their explicit Compose environment file.

## Source builds and signed releases

| Setting | [Source Compose](../../docker-compose.yml) | [Release Compose](../release/compose.common.yml) |
| --- | --- | --- |
| Agent packages | `worker-dev` includes the Agent runtimes. Runner defaults to `LINKSENSE_AGENT_PACKAGES=false`. | The template sets `LINKSENSE_AGENT_PACKAGES=true`. Downloads require a trusted release public key in the Controller and a Docker Worker image pinned to the matching SHA-256 digest. |
| `LINKSENSE_VERSION` | The default is `v0.0.0`. The API accepts only stable versions in `vMAJOR.MINOR.PATCH` format. Keep Git revisions and prerelease tags out of this field. | Use the version from the release manifest. |
| User data | The base stack bind-mounts `LINKSENSE_USER_DATA_ROOT` (default `.data/users`). | The installer provisions an external named volume selected by `LINKSENSE_USER_DATA_VOLUME`. |
| Durable harness (World and default Agent) | Raw Compose and `.env.example` default to `WORKFLOW_POSTGRES_MANAGED=false`; enabling it manually requires a supplied World password, URL, and key ring. | Install, upgrade, and repair provision and initialize managed World by default. Fresh installs preselect the Codex durable harness, and upgraded instances with no saved Agent select Codex automatically during system initialization. Explicit `WORKFLOW_POSTGRES_MANAGED=false` with empty URL and key ring keeps World off and is persisted across later upgrades and repairs. |

For an isolated test using `worker-dev` with the release templates, set `services.runner.environment.LINKSENSE_AGENT_PACKAGES` to `"false"` in a test-only Compose override. The template sets this value directly, so changing `.env` alone has no effect. Verify signed downloads separately with the release images.

When using a named volume for user data, Runner checks its name and requires the `local` driver with no driver options. The volume must carry `com.linksense.managed-by=linksense-production`, `com.linksense.persistence=critical` and `com.linksense.role=user-data`. The release installer also records `com.linksense.installation` on new volumes. Keep test volumes separate and preserve ownership checks. See the [World setup and session diagnostics guide](../../docs/development/ai-agent-durable-sessions-operations.md) for persistent sessions.

## Knowledge base deployment checks

With an authenticated session, check `/api/v1/knowledge-bases/creation-capability` and `/api/v1/knowledge-bases/search-capability`. Core should return `not_installed` for both. In Full without an embedding model, expect `unready` and `unavailable` respectively, even if `/api/v1/system/health/ready` passes. With a configured model and healthy dependencies, expect `ready` and `available`. Upload a document with a unique marker, wait for indexing, then search for the marker and verify the citation. See [System health and index rebuilds](../../apps/docs/i18n/en-US/docusaurus-plugin-content-docs/current/admin-guide/health.md) for troubleshooting.

## Container development and production parity

`pnpm dev` validates the same environment baseline as a product release and caches the current branch's pinned Codex CLI in a separate local image layer. The Worker verifies the CLI version before running Codex. A CLI update reuses the heavy baseline. Changes to the baseline's runtime or vendor recipes still require maintenance.

Run `pnpm dev:prepare` once to build images, prepare infrastructure and the database, synchronize source, and start every application until ready, warming runtime caches. Services remain running when preparation finishes; `pnpm dev` then attaches logs and source watching. Running `pnpm dev` directly also performs any missing preparation.

After preparation, daily startup targets readiness within 10 seconds when build inputs and database state are unchanged. Startup checks images and effective build arguments, queries the actual migration history, and starts applications in parallel. Pending migrations run Prisma's native deployment command. Historical checksum differences retain a visible warning and Prisma validation; successful validation is cached against the database target, live migration rows, local migration files and migration-image fingerprint. Any change triggers validation again. Migration history is never rewritten, and the cache never replaces querying the database. Initial setup, dependency/documentation/worker input changes, missing images or caches, and starting Docker Engine itself are outside this target.

Help Center image checks ignore other applications' manifests and dependency declarations in the workspace lockfile. Adding an already locked dependency to Runner therefore does not rebuild the Help Center. All package resolutions, integrity information, peer snapshots, patches and global installation settings remain checked; new or changed package records still conservatively trigger a rebuild. The migration image checks its standalone `deploy/migration` runtime and Prisma inputs instead of application dependencies. The first startup after this fingerprint change rebuilds these two images once. A required image build may still wait for registry downloads; its duration is outside the unchanged-input startup target.

Source reconciliation applies edits and deletions made while development was stopped, preserving image-installed dependencies and the generated Prisma Client. Chokidar watches subsequent edits using the `develop.watch` rules from the resolved Compose configuration, and rsync mirrors source edits and deletions. The independent Help Center uses the same bilingual static build and routing rules as production. Documentation changes rebuild its image without restarting Web. `LINKSENSE_DEV_READY` is emitted only after source reconciliation, Watch startup, and successful Runner/API/Web/bilingual Help Center checks. Web checks include actual compiled entry-module, application-module and stylesheet responses. The marker includes total and per-stage timings.

The development launcher owns prerequisite preparation and readiness, including after source synchronization. The development override clears application `depends_on` entries; production retains its dependency graph. Startup and Watch use the same image groups and recalculate fingerprints from current inputs before each rebuild. API, Runner and Web share one dependency build group; docs, migration and task-worker images have separate groups. Changed groups build sequentially, followed by `up -d --no-build --no-deps <affected services>`; unchanged images are reused. Source reconciliation after the build preserves edits made while the image was building. Changes are batched and applied serially; a failed build leaves the existing containers running and reports the failed update. Watching continues so a subsequent correcting edit can be applied, including edits queued during the failed build. There are no automatic rebuild retries without another edit. Use `pnpm dev` for this flow, rather than invoking Compose Watch directly.

Successful startup and Watch rebuilds apply project-scoped image retention. Development builds carry ownership labels derived from the checkout and environment-file paths. Cleanup removes only untagged images with that exact owner and a recognized role, keeping the newest unused previous image per role. Current tags and images referenced by any running or stopped container are always protected. Missing inventory skips cleanup; deletion never uses `--force`. Existing unlabelled images, volumes and global Docker cache settings are untouched. This bounds removable image history, not total Docker disk usage: BuildKit cache, saved tags and container references can still retain layers. See [development storage policy](../../docs/development/docker-development-storage.md) for scope and checks.

Clearing dependencies alone does not prevent the Compose 5.2.0 Watch failure: its rebuild step reconciles other selected services whose configurations or images differ, but starts only the rebuilt services, potentially leaving Runner in `Created`. The scoped commands above restrict both recreation and startup. Run `pnpm exec node scripts/dev/dev-watch-smoke.mjs` to verify three real docs rebuilds in an isolated Docker project while the Runner configuration differs. API, Runner and Web must retain their running container IDs. `--native-watch` reproduces the failing native path on Compose 5.2.0. The check uses `alpine:3.22`, needs Docker, and removes only its own temporary containers, network, and images.

API and Runner run `node --import tsx src/index.ts` as Docker init's direct child. There is no in-container watch parent: an OOM or SIGKILL now exits the container and activates Docker's `unless-stopped` restart policy. Host Chokidar owns hot reload, synchronizes a complete source batch, then restarts the affected services once. Shared source changes restart API, Runner and Web. Host-only `pnpm dev:host` retains its existing watch behavior. Reattaching still checks liveness and reconciles offline edits.

Every hot-update batch, including documentation rebuilds and unchanged-content events, waits up to 60 seconds for Runner/API/Web, both Help Center languages, compiled Web modules, bootstrap and session restoration checks before printing `[dev] update complete`. Failures report the unavailable endpoint and leave the batch failed while watching for a correcting edit. Health checks alone do not restart a living but stalled process; development API/Runner checks run every five seconds and report unhealthy after three failures.

Development Node old-space budgets are 768 MiB for API/Web, 512 MiB for Runner and 1024 MiB for documentation builds. Documentation uses Docusaurus's existing `TERSER_PARALLEL=false` setting to avoid a CPU-count-sized JavaScript minifier pool, and watch rebuilds are serialized across services. These are JavaScript heap budgets, not total container memory limits; native allocations, Office, database, external services, workers and Docker builds also consume memory. Production build defaults are unchanged. If Docker records an OOM, inspect the VM's available memory and workload as well as container restart counts; an application should recover instead of remaining hidden behind a surviving watcher.

Run `pnpm exec node scripts/dev/dev-lifecycle-smoke.mjs <development-image>` after building the development image (for example `linksense-api-dev:local`). This isolated test confines each OOM to a 192 MiB container with swap disabled. It reproduces the old `tsx watch` failure and verifies real OOM and SIGKILL recovery for both configured API/Runner commands. It checks Docker OOM events, restart counts and live HTTP responses, then removes only its own temporary containers/files.

Before starting the applications, the launcher verifies the configured object storage using the API's own configuration and adapter in an ephemeral API container. This checks container network access, credentials and the existing bucket, with a ten-second bound. A refused connection, unavailable bucket or invalid credentials stops startup with a specific error instead of leaving Vite to repeatedly proxy to an API that has exited. MinIO remains an independently operated prerequisite: start its existing deployment before `pnpm dev`; stopping all Docker containers also stops MinIO. This check does not create buckets or change the storage provider. API startup errors include the failed stage and a safe reason code without printing credentials or connection strings.

If Vite repeatedly reports `ECONNREFUSED` and API logs show `RUNNER_UNAVAILABLE`, inspect Runner state before changing proxy settings. Restart the development session with `pnpm dev` to load the current Compose configuration and recover unhealthy applications. Persistent data is retained. A `javaldx` warning from LibreOffice alone does not explain an unavailable Runner.

API module loading overlaps Office converter warmup. Historical knowledge-index reconciliation runs as tracked background work, retaining distributed locks, periodic scans and shutdown draining. These behaviors are shared by development and production. Readiness checks actual required dependencies and Runner execution capability; SMTP, model diagnostics and Docker resource sampling remain available through full health diagnostics. Resource sampling does not gate readiness. Readiness checks do not replace business acceptance tests such as real model calls.

Docker development serves both `http://localhost:18172` and `https://localhost:18173` at the same time, without redirecting HTTP to HTTPS. Set `LINKSENSE_DEV_WEB_ORIGIN=http://localhost:18172`, `LINKSENSE_DEV_WEB_PORT=18172`, and `LINKSENSE_DEV_WEB_HTTPS_PORT=18173` in `.env`. Both entries use the configured Web hostname and bind address. Choose HTTPS when testing concurrent SSE tasks: the browser negotiates HTTP/2 at that entry.

Use Node.js 24.5+ and install [mkcert](https://github.com/FiloSottile/mkcert) on the host (on macOS: `brew install mkcert`). Before the first launch, run `mkcert -install` in your terminal and complete the system trust prompt. Then run `pnpm dev`. Startup verifies CA installation and generates a certificate for localhost, loopback addresses, and the configured Web hostname/bind address. It renews the certificate when fewer than 30 days remain or the hosts/issuer/key change. Generated files live in the Git-ignored `.data/dev/tls`; the directory is owner-only (0700), and the leaf key is owner-readable/writable (0600). The directory containing the leaf files and public CA is mounted read-only into the development gateway. The CA signing key stays in mkcert's host directory.

The `dev-gateway` service reuses Nginx 1.28 and terminates HTTPS/HTTP2, forwarding requests to the same Vite HTTP server. [SSE buffering is disabled](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_buffering), and [WebSocket upgrades](https://nginx.org/en/docs/http/websocket.html) carry HMR over WSS. Docker DNS resolution tracks Web container replacements. Gateway configuration edits restart only the gateway. Startup recreates the gateway when its configuration or certificate changes; ordinary reattachment preserves existing streams.

Both browser entries use relative `/api`, `/web`, `/app`, and `/help` requests through Vite. The canonical development URL remains the HTTP origin, including generated external sign-in redirects. HTTP and HTTPS have separate browser origins, so switching may require signing in again. The authentication routes validate each actual request origin and set Secure cookies for HTTPS. Sandbox public applications use the configured `LINKSENSE_PUBLIC_BASE_URL` exactly; open their returned URL when testing the visitor session. Production deployment and the separate HTTP-only `pnpm dev:host` workflow are unaffected.

Startup and post-update readiness check both entries, bootstrap and cookie-free session restoration on each (expecting `AUTH_SESSION_EXPIRED`), and actual HTTP/2 negotiation. The launcher adds only the local CA to its existing Node trust roots; certificate verification remains enabled. Run `pnpm exec node scripts/dev/dev-http2-smoke.mjs` after building `linksense-api-dev:local` to verify the committed Nginx configuration with eight persistent SSE streams on one HTTP/2 session, concurrent HTTP/HTTPS requests, and WSS messages. This isolated transport check uses a temporary CA without installing it and removes its own containers, network and files. It does not start application tasks or touch the database.

Use `pnpm dev:stop` for daily shutdown: it stops services and dynamic workers while retaining containers, caches, and persistent data. `pnpm dev:down` removes development containers and networks but retains persistent data. Ctrl+C only detaches the current Watch/log session; services remain running.

Run `pnpm dev:benchmark --runs=5 --mode=restart` to prepare the environment and measure five stop/start cycles. Use `--mode=reattach` for reconnecting or `--mode=recreate` for starting after container removal. Timing starts when invoking `pnpm dev` and includes command overhead. Any sample exceeding the default 10000 ms budget fails the command. Reports are saved to `.data/dev/startup-benchmark-<mode>.json`. Benchmarking operates on development services; run it when no tasks are executing.

Local acceptance on 2026-09-06 (Docker Desktop, Linux ARM64, 8 CPUs, about 7.65 GiB Docker memory): five stop/start cycles had a median of 8781 ms and maximum of 9400 ms; five reattachments had a median of 2055 ms and maximum of 2123 ms. All passed the 10000 ms budget, including every readiness check above. Measure other machines with the same command.
