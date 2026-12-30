# Installer host adaptation

This describes the formal prebuilt-image installer. The source-build deployment
under `deploy/production` has its own workflow. These changes become available
in the next release containing this installer and its matching Runner images.

## Prerequisites and automatic adaptation

A working, local Linux Docker Engine with API 1.45+, `curl`, and `script`
(from util-linux) is required. macOS includes `script`. On macOS, start
Docker Desktop with Linux containers and enough VM memory. The
[interactive manager](MANAGER.md#interactive-menu) can offer to start Docker
or install it on a clean host with explicit confirmation. Scripted operations
require a working engine. The installer does not upgrade, restart or
reconfigure a running daemon.

Linux admission depends on architecture and actual Docker/kernel capabilities,
not a distribution whitelist. Deepin can pass when its capabilities meet the
selected policy. Missing memory or PID limits always block deployment.

When an existing client can report an Engine API below 1.45, preflight stops
before downloading private clients or Compose. A client update cannot upgrade
the shared daemon. Diagnostics for CentOS Linux 7/8 point to Docker's maintained
OS requirements instead of suggesting unavailable `dnf` commands or the current
Docker convenience installer. This guidance does not introduce a distribution
whitelist; admission still depends on the actual Engine and kernel capabilities.

If the Linux Docker client is missing or too old, the installer prepares a
private Docker 26.1.4 client. Missing/old Compose uses a private Compose 2.40.3.
Downloads have fixed SHA-256 values for each supported platform; only the client
is extracted from Docker's archive. System binaries, Docker contexts, registry
credentials, and existing containers are retained. macOS requires a functioning
Docker Desktop client; its Compose client can also be adapted privately.

After successful installation, private tools and hashes live in the protected
`<install-dir>/tools` directory. `linksense` reuses them. Untrusted ownership,
permissions, symlinks, or checksum failures stop execution. Release maintainers
must update these pins deliberately; static clients do not update themselves.

A fresh installation using the default port can choose another free port within
18081–18100. The printed address and persisted port are authoritative. Explicit
ports, explicit public origins, interrupted installations, repair, and upgrades
never silently move to another port.

## CPU policy

`LINKSENSE_CPU_QUOTA_MODE=strict` is the default, including old installations
without the field. It requires effective CPU quotas. Only an explicit
`compatible` selection removes CPU time quotas from task Workers and Full's
Docling containers. Memory, PID, read-only filesystem, capability restrictions,
and network isolation remain in force. CPUSet/shares are not substituted for
quotas. Compatibility mode is displayed whenever the instance is managed.

For a host with broken CPU quota support:

```sh
curl -fsSL -o install-full.sh https://linksense.org/raw/LingX-AI/linksense/main/deploy/install/install-full.sh
sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy env LINKSENSE_CPU_QUOTA_MODE=compatible sh install-full.sh
```

The mode is saved in `.env` and reused by repair, start, doctor, and upgrade.
Changing an installed mode requires an explicit upgrade invocation, for example
`sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy env LINKSENSE_CPU_QUOTA_MODE=strict sh upgrade.sh` after downloading the
current root `upgrade.sh` bootstrap. It verifies the host, drains work, creates a
backup, and updates the runtime even for the same release. A target release
without `RESOURCE_HOST_ADAPTATION_FORMAT=1` cannot be used in compatible mode.

## Fresh resource profiles

Docker Engine must report at least **8 GiB for Core or 10 GiB for Full**.
Allocate extra memory in Docker Desktop to cover VM overhead. Older published
manifests retain their own fresh-install floor. New releases record 10 in
`FULL_MIN_MEMORY_GIB` and `RESOURCE_FULL_FRESH_MIN_MEMORY_GIB`.

A fresh installation uses one sample of Linux `MemAvailable`, capped at Engine
memory, to choose a profile and check startup capacity. On macOS the pinned
BusyBox image reads this value inside the Docker VM without network access.
Missing, invalid or failed probes stop setup. The check excludes swap.

| Limit (MiB) | Core | Core with less than 8 GiB currently free | Full |
| --- | ---: | ---: | ---: |
| API / Node old-space heap | 1536 / 1024 | 1280 / 896 | 2048 / 1536 |
| Runner / Node old-space heap | 512 / 256 | 384 / 256 | 512 / 256 |
| PostgreSQL | 512 | 384 | 768 |
| Redis | 256 | 192 | 512 |
| MinIO | 512 | 384 | 512 |
| One task Worker | 4096 | 4096 | 4096 |
| Elasticsearch + Docling API + Docling Worker | — | — | 2048 + 2048 + 8192 |
| Host/control headroom | 768 | 768 | 768 |
| Required available memory at first startup | 4096 | 3392 | 6144 |
| Aggregate upper-bound budget | 8192 | 7488 | 21504 (warning only above available memory) |

Core checks service limits plus headroom against available RAM, with a 2048 MiB
floor for custom profiles. One on-demand Worker must also fit within total
Engine capacity. Full checks a 6144 MiB startup reserve and allows overcommit.
Both editions warn when available memory falls below the aggregate budget.
Concurrent tasks and large documents may still run out of memory. Reduce load
or increase capacity before running heavy workloads.

In the [native calibration run](https://github.com/LingX-AI/LinkSense/actions/runs/49272545049)
with v0.3.16 images, peak observed reductions in available memory through
first readiness were about 1.2 GiB for Core and 4.5 GiB for Full on Linux
x86_64 and ARM64. The smoke test samples once per second. It includes Docker
and other host activity and can miss shorter spikes. The startup reserves
include additional room above these observations.

Fresh defaults allow one concurrent conversation, two app-server processes per
Worker, 60-second idle TTLs, and one job per Knowledge processing stage. CPU
allocations are capped to the detected core count. Explicit overrides are
preserved and validated. Node heaps cannot exceed 75% of a nonzero container
memory limit; this leaves room for native memory and child processes.
New Full installations also enforce Elasticsearch's 2048 MiB limit through
`LINKSENSE_ELASTICSEARCH_MEMORY_MB`, leaving space above its fixed 1024 MiB JVM
heap. Older installations without this setting remain unlimited.

Repair of a release without host-adaptation metadata keeps the runtime keys
compatible with that release's immutable repair and upgrade parsers. New resource
fields are written only for a target release declaring host-adaptation format 1.

Repair and upgrade preserve validated custom settings, credentials, volumes,
URLs, concurrency, and memory limits. They update release-owned images and
runtime identity. Missing resource fields in old installations keep their old
unlimited/default behavior (`0` memory limit and empty Node options); no new
fresh-install threshold is imposed on those installations. When every service memory
limit is absent or unlimited, repair and upgrade retain the published 8 GiB Core
or 10 GiB Full floor. Once explicit service limits are configured, admission sums
those limits (including Elasticsearch), one Worker, fixed Docling limits, and
headroom. Full reports insufficient aggregate capacity as a warning; Core retains
its aggregate admission check. Unlimited limits are unknown, so neither path guarantees peak-memory
capacity. Idle Workers, multiple users, document size and host
workload still require operational capacity planning. A running same-version
upgrade with no mode change returns without a backup or restart.

Explicit service limits can exceed the 10 GiB Full minimum. Plan capacity before
enabling them; Full repair and upgrade warn about overcommit while preserving
the configured limits. Invalid limits, oversized heaps, memory below the Engine
floor, and actual OOM/readiness failures remain blocking. Validation happens
before stopping services or running migrations, and the existing environment
and data remain intact on validation failure.

For the first upgrade of an installation created before host adaptation, use
the **current root bootstrap**, which loads the target release's installer.
An older installed management script carries its old configuration writer and
cannot retroactively gain the new preservation checks:

```sh
curl -fsSL -o upgrade.sh https://linksense.org/raw/LingX-AI/linksense/main/deploy/install/upgrade.sh
sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy env LINKSENSE_INSTALL_DIR=/opt/linksense sh upgrade.sh
```

Use the actual installation path and the existing compatible mode when needed.
This upgrades the existing instance and management tools; it does not require
recreating accounts, resources, or data volumes. Subsequent upgrades use the
updated installed tooling.

Before changing releases, compare the protected volume inventory with the
active Docker context. Historical custom names for user data and backups must
agree with `.env`, `STATE_DATA_VOLUMES` and their production role labels.
The original v0.1.0 installer created these volumes without role labels.
An unmodified installation with those unlabelled volumes will stop before
services are drained. Keep its original volumes, installation files and
credentials together. Verify their provenance and a restorable backup before
arranging a controlled transfer to correctly labelled volumes. Never create
empty replacements or remove the old installation to clear this error.

## Downloads and resumable installation

Script/resource downloads use HTTPS and redirect restrictions, connect and
transfer timeouts, and bounded transient retries. HTTP/2 transport failures can
fall back to HTTP/1.1. Authentication and certificate errors stop retries on that source.
The installer downloads up to four small release files at once. Files with
the same SHA-256 share a transfer. It verifies cached files before reuse and
checks the digest again after copying them into place. If curl rejects a range,
the installer retries from byte zero. Some curl versions report success on
HTTP 416 without adding any data. A resumed file that matches its digest is
usable. A mismatch triggers one complete download from that source. Files
that fail verification are never installed.

For a custom `LINKSENSE_RELEASE_BASE_URL`, use a public HTTPS base path
without embedded credentials, query parameters or fragments. Use the same
trusted mirror and directory when retrying. Protect any private mirror
credentials outside the URL. If an older installation saved a URL that is now
rejected, pass a clean `LINKSENSE_RELEASE_BASE_URL` for repair or conversion.
It must serve the exact same release and manifest digest.

On a new installation the installer validates configuration in a private
sibling directory, then publishes `.env` and `install.pending` together.
A validation failure leaves the target available for retry. It will not
take over an existing directory with no trusted state. Once a checkpoint
exists, keep the directory and rerun the same installer. Without an explicit
`LINKSENSE_VERSION` it selects the recorded version for release files and
requires the recorded manifest digest. An explicit conflicting version stops.

Before the launcher is available, run `sh install-core.sh --diagnose`
(or `install-full.sh`) with the original path and privileges. The bootstrap
still fetches the release script. The installed-state check itself needs
neither a running Docker daemon nor a working service. A trusted pending
install reports the edition, retry version and, when recorded, the last
failed stage, elapsed seconds and exit code. A hard power loss can leave
only the checkpoint. The previous successful timing file is separate.
When a downloaded release cannot handle `--diagnose`, the bootstrap stops
without executing it. Use an installer that supports diagnostics with the
original installation directory, or `linksense diagnose` once installed.

Images are pinned by digest and reused when present. Up to two image pulls
run at once. Full prepares its tokenizer before bulk extraction on first install.
After the runtime probes, the queue prioritizes Docling (Full), Worker and
Elasticsearch (Full) so Docker can unpack large layers while other images
download. Image pulls are bounded by the stall and
deadline rules described under
[Registry mirrors for release images](#registry-mirrors-for-release-images).
Docker commands have deadlines, and readiness requests bypass shell proxies for
loopback.

## Network and proxies

Configure the terminal download channel and Docker Engine image-pull channel
separately. A working `docker pull` does not establish that terminal curl works,
and a successful curl request does not establish that the Engine can pull images.

On macOS, shared installer and CLI helpers append the usual Docker Desktop
binary directories to the current process PATH, preserving any Docker CLI already
selected there. This includes `$HOME/.docker/bin`,
`/Applications/Docker.app/Contents/Resources/bin`, the corresponding user
Applications directory and `/usr/local/bin`. They do not edit shell startup files.
For manual Docker commands, if Desktop CLI integration failed, use:

```sh
export PATH="$HOME/.docker/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
```

Exported PATH is inherited by `curl | sh`; that child shell does not read `.zshrc`
again. macOS preflight checks the helper selected by Docker `credsStore` in
`${DOCKER_CONFIG:-$HOME/.docker}/config.json`. Missing per-registry helpers are
also reported when a pull fails. When `credHelpers` overrides are present, the
preflight defers helper selection to actual pulls, following Docker's precedence
instead of rejecting an unused global store. Keep credential configuration intact.

Find the proxy application’s actual listener; its DNS settings are not a proxy
port. HTTP and SOCKS ports may differ:

```sh
lsof -nP -iTCP -sTCP:LISTEN
# Use this only after enabling and verifying the application's HTTP port.
export http_proxy=http://127.0.0.1:10809
export https_proxy=http://127.0.0.1:10809
# With only a SOCKS5 listener, terminal curl can resolve DNS through the proxy:
# export ALL_PROXY=socks5h://127.0.0.1:10808
```

For Docker Desktop, configure **Settings → Resources → Proxies** separately.
[SOCKS5 support requires a Business subscription](https://docs.docker.com/desktop/settings-and-maintenance/settings/#proxies);
use the proxy application's HTTP listener when SOCKS5 support is unavailable.
`http.docker.internal:3128` in `docker info` is Desktop's internal forwarding
address, so test image pulls rather than comparing this value to the external
proxy. Desktop ignores daemon proxy settings in `daemon.json`. On Linux Engine,
follow the [daemon proxy guide](https://docs.docker.com/engine/daemon/proxy/).

If using a Docker Hub mirror, use an endpoint controlled or trusted by your
organization. Merge the `registry-mirrors` property into the existing Engine JSON
instead of replacing the file. For example, add this property while retaining
every existing property (the example address must be replaced):

```json
{
  "registry-mirrors": ["https://your-trusted-mirror.example"]
}
```

Engine-level Docker Hub mirrors do not automatically accelerate GHCR or GitHub
downloads. The installer does not change Engine settings, restart Docker, disable
TLS checks, or read proxy credentials itself.

### Registry mirrors for release images

The installer checks the local image cache before making network requests. For
every other image the default (`LINKSENSE_IMAGE_MIRROR=auto` or unset) tries the company Shenzhen ACR repository
`linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense` first and
falls back to the original GHCR or Docker Hub reference when that pull fails.
Both references carry the same immutable digest, so either source pulls
identical bytes. The installer first pulls BusyBox and PostgreSQL and
checks the container runtime, then starts the larger application downloads.

Using `script` (provided by macOS or util-linux), Docker's progress is observed.
When several images download together, they share one stall budget: a pull is
stopped only when none of them has reported new downloaded or extracted bytes
for 20 minutes, and the original registry is then tried. Docker downloads three
layers per pull at most and prints nothing for a layer that is waiting its
turn, so a pull that is merely queued behind another is no longer mistaken for
a dead source on a slow link. Metadata lines and already-cached layers do not
count as progress, and neither does a redraw of an unchanged byte count. The
same budget bounds a pull on its own. Every batch still ends at the 45-minute
phase deadline. If `script` is missing, preflight asks for it before creating
installation state.

When a source fails, the installer prints the last lines of that pull's output
before it tries the next source, so that the Docker error, or the layer and byte
count a stalled pull stopped at, can be read from the install log. Terminal
control sequences and blank lines are removed, each line is cut at 200
characters, and an unavailable credential helper keeps its own message. The
progress and error lines are filtered for credentials and signed queries
before truncation. If the filter fails the installer omits that text. Review
logs for private content before sharing. A Docker DNS failure produces
`[LS_HOST_pull_dns]` even if the cause was buried after a long image digest.

The same immutable digest is required at every registry. The verified release
manifest is unchanged; Compose and the Runner use the verified image reference
actually pulled. An interrupted install or repair can reuse a locally cached
reference with the same digest. A failed pull does not switch the installed
runtime to an unverified reference.

All manifest images are mirrored to the company ACR repository manually after
publication. See [ACR image mirror](../../docs/development/acr-image-mirror.md)
for the required credentials, endpoints, and verification steps. Until the
manual mirror completes, ACR pulls fall back to the original registries.

To select a nearby registry in place of ACR, use a trusted, lowercase
`host[:port]/repository` with the [same layout](../../docs/development/acr-image-mirror.md#installer-behavior).
Use a fully qualified hostname, IPv4 address, `localhost` or a host with an
explicit port. Use Docker's credential store if necessary. Never put a URL,
credentials, a tag or a digest in the setting.

```sh
export LINKSENSE_IMAGE_MIRROR=registry.example.org:5443/team/linksense
sh install-core.sh --check-network --pull
```

On Linux, pass the repository explicitly to the elevated process. If access
requires authentication, the elevated Docker client must have credentials too.

```sh
sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy \
  env LINKSENSE_IMAGE_MIRROR="$LINKSENSE_IMAGE_MIRROR" sh install-core.sh
```

On macOS, run `sh install-core.sh` in the same shell as your Docker Desktop user.

The setting applies to the current process and its children. Set it again for
future upgrades or repairs in a new shell. `LINKSENSE_IMAGE_MIRROR=off` sends
new pulls only to the original registries. In all modes an installed reference
can still be reused locally if its digest matches. The installer checks again
at pull time in case a cached image disappeared after storage preflight.
If all sources fail, the installer reports `[LS_HOST_pull]` and
asks for a working Engine proxy or an approved mirror.
Registry mirrors do not mirror GitHub release files; Full tokenizer assets use
the separate setting below.

### Tokenizer asset mirrors for Full

Full downloads the pinned tokenizer files listed in the verified release
manifest. When `LINKSENSE_HUGGINGFACE_MIRRORS` is unset, the installer tries
the company static mirror at `linksense.org/hf` first, then `hf-mirror.com`,
then `huggingface.co`, and accepts a download only when it matches the manifest
SHA-256.
Set `LINKSENSE_HUGGINGFACE_MIRRORS` to a semicolon-separated
`origin=mirror-host[:port][/prefix]` list to use different mirrors (explicit
lists keep the manifest URL first), or `off` to disable fallback. A mirror
must serve the original file path after its optional prefix, over HTTPS.
On the linksense.org host, the company mirror is refreshed daily and on demand
with `/www/wwwroot/linksense-static/sync-tokenizer.sh`; a revision that is not
mirrored yet falls back to the sources above. See
[linksense.org download mirrors](../../docs/development/linksense-org-mirrors.md)
for the server-side proxy and mirror maintenance.

```sh
# Linux: supply the setting through the same elevation used for the installer
sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy \
  env LINKSENSE_HUGGINGFACE_MIRRORS='huggingface.co=hf-mirror.com' sh install-full.sh
```

The installer tries the last verified source first for the next tokenizer file.
It can resume a partial transfer across mirrors. Cache hits leave the source
order unchanged. `--check-network` reports the first reachable source for the
first file. The image mirror setting (`LINKSENSE_IMAGE_MIRROR`) does not apply
to these files.

### Run the network check

Download the bootstrap first, then execute it only after curl succeeds. This
also protects the first bootstrap download, which cannot be retried by a
script that has not started:

```sh
curl --http1.1 --retry 3 --retry-delay 2 --connect-timeout 15 --max-time 300 \
  -fsSL -o install-core.sh https://linksense.org/raw/LingX-AI/linksense/main/deploy/install/install-core.sh &&
sh install-core.sh --check-network
# After reviewing the diagnostic results, run the installer:
# macOS:
sh install-core.sh
# Linux: keep the terminal proxy through elevation, without preserving all env:
sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy sh install-core.sh
# With installed management tools:
linksense doctor --network
```

Release installers with lightweight diagnostics verify the manifest and pull
BusyBox from Docker Hub and Gateway from GHCR by default (about 32 MB with
configured mirrors). Older installers and manifests without a Gateway image use
BusyBox and API. With `--pull`, the check pulls BusyBox and the API image to
verify the API image layers end to end.

```sh
sh install-core.sh --check-network --pull
```

`linksense doctor --network` keeps the full pull behavior. The `--pull` flag
requires a release installer that supports it.

For Full, the check also probes the tokenizer sources named in the release
manifest and its mirror mappings, because registry mirrors do not cover those
files.

Use `install-full.sh` for Full. Linux installers require root; macOS installers
must run under the Desktop user without sudo. When a selected release such as
v0.3.8 predates network diagnostics, the current bootstrap downloads the shared
diagnostic helper at a fixed source revision and checks that release without
executing its installer. Re-download the bootstrap if an older local copy returns exit code 64.
Old self-contained release installers and installed CLIs remain unchanged; use
the current bootstrap for pre-installation checks, or upgrade the management
tools for `linksense doctor --network`.

Network diagnostics report each channel independently and exit nonzero if any
check fails. They GET the actual release manifest; the default GitHub release
source also checks the bootstrap, first on linksense.org and then on GitHub raw
(see [linksense.org download mirrors](../../docs/development/linksense-org-mirrors.md)).
Custom sources with bundled diagnostics do not require GitHub connectivity; the
fallback for older release installers needs the linksense.org mirror or
raw.githubusercontent.com to download the shared diagnostic helper. Before
installation they pull the small `hello-world:latest`
diagnostic image only if release metadata cannot be validated; that fallback
does not turn a failed check into success. With valid metadata they verify its
checksum and pull the pinned BusyBox and API references, covering Docker Hub and
GHCR for the standard release. These are representative pulls, not a check of every
dependency. Installed tools use the local manifest if its hash matches the
installed state, so they can test other routes even if the configured mirror is
down or the release server is unreachable. Older installations without that
manifest use their configured references or check the published manifest.
Pulls and fallbacks share a two-minute deadline per image. The check does not
switch the running deployment to the working source. No containers are executed and no installation state,
services, credentials or volumes are changed; pulled images remain cached.
This mode diagnoses download/pull connectivity, not deployed service health:
run plain `linksense doctor` for local health checks.

`linksense diagnose [--logs]` writes a support archive under
`<install dir>/diagnostics/` with the installed version and release digest,
Docker version/info, Compose status, plain `linksense doctor` output and any
recorded install timings. It does not copy `.env`, `install-state.env` or
service logs by default; `--logs` adds recent service logs, which may contain
user content or credentials. Proxy credentials and common secret fields are
redacted before packaging. The archive records only a public release origin.
If filtering fails the affected file is omitted with a warning. The archive
is created with owner-only permissions.
`linksense diagnose --json` prints a machine-readable summary of the archive
instead of the localized message; the archive also contains `summary.json`.
Doctor failures are prefixed with the failing category (`[host]`, `[config]`,
`[services]`) so support can route the report.

Successful install, repair and upgrade runs write
`<install dir>/install-timings.env` with owner-only permissions. The file uses
stable `TIMINGS_*` fields for the action, edition, release, total duration and
each stage. Each image in the download queue adds `TIMINGS_IMAGE_<ROLE>_SECONDS` and
`TIMINGS_IMAGE_<ROLE>_SOURCE` (`cache`, `mirror` or `origin`). Seconds cover
the cache check, any failed attempts, transfer and unpacking, rounded to whole
seconds. Sources reflect the successful lookup in that queue. BusyBox can
already be cached from a CPU or disk probe earlier in the run. Image pulls overlap, so their
durations do not add up to the stage duration. No registry address or
credential is stored in these fields.
`linksense diagnose` includes the file, and the installer lifecycle
workflow copies it into the uploaded installation report. With the matching
bootstrap, the total includes downloading the bundled installer. Stage timings
begin with host preflight. The release smoke test independently measures the
fresh command through the first `status --json` check and compares
`freshInstall.elapsedMs` with 300,000 ms for Core or 600,000 ms for Full.
Every candidate entry point must immediately report its expected edition and
version, `ready=true` and `pending=false`. Later convergence cannot mask an
early exit. The timing check cannot interrupt a migration.
The manual `Installer lifecycle` workflow tests both editions on native AMD64
and ARM64 Ubuntu hosts. It serves release files over local HTTPS and pulls
published images from their original registries by default. Enable
`source_images` to build matching API, migration, Runner controller, Worker and
Web images, plus Docling for Full. The local builds do not test the separate
signed Agent downloads or Agent turns.
Each Ubuntu job pulls these candidate images by digest from a read-only loopback
endpoint on its own runner. The report identifies them in `installerTest.localImages`.
Other images and the previous version used for upgrades stay pinned to published
digests. The optional CentOS VM always uses published images.

With `source_images` enabled the workflow checks the original maintenance run,
recomputes the locked fingerprint at its source commit and verifies the Docker
defaults. Docling is the only baseline service rebuilt in this test. Changes to
other baseline inputs stop the preview because their images would stay frozen.
The workflow resolves the pinned Docling upstream for both architectures and
checks the candidate manifest's revision, recipe and upstream labels before it
serves the image. See `installerTest.localImages.docling.baseline` in `full.json`
for the recorded and current fingerprints and changed files. The preview never
writes the lock or pushes an image. A changed recipe still requires
[verified baseline maintenance](../baselines/README.md) before release.

The timer includes image pulls and unpacking. It excludes building the test
images and downloading the initial entry point. Measure public bootstrap and
registry performance separately on a clean host.

`linksense upgrade --check` fetches the latest release manifest and reports
whether the installed version is current without changing state.

On Linux, the updated launcher handles `linksense <command> --help` before sudo.
Use the [current upgrade bootstrap](../install/upgrade.sh) on the first upgrade
from an older launcher. If the bundled `linksense upgrade` already installed a
release with this feature, rerun `linksense upgrade` with that release version
to refresh its launcher without a backup or service restart.

### Uninstall and recover

`linksense uninstall` stops services and workers, removes their containers
and networks, and keeps the installation directory and persistent volumes.
Both modes delete unshared images only when the protected state,
runtime configuration and checksum-verified manifest agree on the digest.
Images referenced by other containers (including stopped ones), unrelated
tags, and images without verified records are left alone. Old versions
without this cleanup can use the current [manager](MANAGER.md#uninstall-and-recover).
Recovery may need a network connection to download removed images.
Use `linksense start` to recreate services or the manager to restore them.

`linksense uninstall --purge` validates the recorded scope, Docker context,
volume labels, networks and attached containers before asking for the word
`purge`. It rechecks the installation directory, configuration, volumes,
networks and their users after confirmation and after stopping services.
It removes backups last and
keeps installation state on a removal failure. Docker deletes resources
individually. After a partial failure compare `STATE_DATA_VOLUMES` and
`STATE_NETWORKS` in the protected state with `docker volume ls` and
`docker network ls` before taking further action. Do not recreate missing
volumes as empty replacements.

### Network and status checks

When `--check-network` fails, the installer probes common local proxy ports
(7890, 10808 and 10809) and prints a retry hint when one works.
`linksense status --json` prints the installed version, edition, platform,
port, public URL, readiness and whether an operation is pending. An unresolved
checkpoint blocks a healthy result in status, doctor and the diagnostic
report even if HTTP responds. `linksense backup list` checks the table of
contents for each PostgreSQL dump. Use `linksense backup list --verify`
for a full archive read. A missing or unreadable volume, an incomplete file
or a failed check returns an error. Neither mode restores a database.

The installer checks export status, byte length, SHA-256 and a full
`pg_restore` read before publishing a dump. An interrupted operation checks
the saved digest and rereads the backup. Older checkpoints without a digest
must pass the full read before acquiring one. PostgreSQL dumps alone do not
include object storage, user files, keys or search indexes. On macOS, a successful install opens the public URL once with the system
opener.

`linksense convert --to full|core` switches editions without changing the
release. `--check` checks the target edition's resources and Docker storage,
the existing volumes and the space for the PostgreSQL dump and backup. The
space check requires the installed PostgreSQL service to be running. For an
interrupted conversion, `--check` verifies the existing backup instead. It
reuses verified cached resources read-only, downloads missing files to temporary
storage, verifies Full tokenizer checksums and sizes, uses cached
digest-pinned images for its probes, and reports how many target images are
cached and how many need pulling. Registry access is tested during actual
pulls. A real conversion pulls missing images, drains active work, creates or
reuses a verified PostgreSQL backup, switches the runtime environment and
Compose edition, runs the migration and verifies readiness. Core→Full
checks target volumes and the knowledge network before downtime and again
before publication. A first promotion applies fresh Full defaults, including
Docling CPU limits that fit the host, and preserves explicit settings.
New volumes carry an installation identity. Existing deployments without
identity labels use the protected inventory and the legacy label checks.
Full checks the Elasticsearch and tokenizer volume names and the knowledge
network against the installer defaults. Older configurations can omit these
keys. An explicitly empty or redirected binding stops the operation. Compare
the protected `.env`, the recorded inventory and the existing mounts before
retrying. Keep the original volumes and restore the matching configuration.
For ambiguous or conflicting targets, inspect the reported volume or
network and its users before retrying. An empty pre-existing knowledge
network lacks an attached service to prove its origin. Full→Core stops the
knowledge services and keeps their volumes and data for a later promotion. Interrupted conversions resume from
`upgrade.pending` by running the same conversion command. While the checkpoint
exists, `linksense status --json` reports `ready: false` and service-management
commands such as `start`, `repair`, and `uninstall` are blocked. The installed
release must provide `convert.sh`; releases
published before this command do not support conversion.

Linux `sudo` normally removes proxy variables. Updated management launchers and
CLI elevation preserve only `http_proxy`, `https_proxy`, `HTTP_PROXY`,
`HTTPS_PROXY`, `ALL_PROXY`, `all_proxy`, `NO_PROXY`, and `no_proxy`, so network
diagnostics and downloads use the requested terminal proxy after elevation.
For manual install/repair/upgrade scripts, use the same `--preserve-env` list.
If host sudo policy forbids it, an administrator must configure the elevated
environment's proxy. Proxy values are not printed or persisted by this flow.

You do not need to change global `~/.curlrc`. Existing download retries and
HTTP/1.1 fallback remain, and rerunning the matching installer resumes trusted
pending state and verified resources. Preloaded digest-matching images are
reused, but this is not a complete offline installation mode: release metadata,
configuration, and Full tokenizer assets still need trusted sources.

## Storage and kernel settings

Preflight checks free bytes and finite inodes on the Docker storage filesystem
or inside the Docker VM. Classic `overlay2` uses the Docker root. For other
drivers the installer also checks the configured containerd root when present,
falling back to `/var/lib/containerd` if the configuration cannot be read.

Start with 2 GiB and 10,000 inodes for writable files, volumes and staging.
For each missing digest, add a rounded allowance for unpacked files, compressed
layers and inodes. Exact local matches at the origin, a configured mirror or a
saved runtime alias count as cached. Shared layers can make the actual cost
lower. The current cold estimates are 12,936 MiB and 292,756 inodes for Core,
or 23,432 MiB and 427,756 inodes for Full. A Core to Full conversion missing
only Elasticsearch and Docling needs 12,544 MiB and 145,000 inodes.

The [native installer workflow](../../.github/workflows/installer-smoke.yml)
records filesystem peaks and checks each image against `host_image_reserve`.
Review `image-footprints.json` and compressed layer sizes when images change.
Keep additional SSD capacity for user data and routine operations.

Before draining work for an upgrade or conversion, the installer checks both
PostgreSQL temporary storage and the backup volume. Each must have twice the
database size rounded up to KiB plus 256 MiB, and at least three available
inodes when finite. These files can share a filesystem. The installer never
prunes images, deletes volumes or removes unrelated data to create space.

Full requires `vm.max_map_count >= 262144`. On Linux, a lower value is raised and
persisted in the dedicated `/etc/sysctl.d/90-linksense.conf`; existing higher
values remain. An unmanaged file or symlink at that path is rejected. Docker VM
settings that cannot be safely changed are reported for host/VM administration.

## Completion and recovery

A real disposable container verifies effective cgroup v1/v2 memory/PID limits,
strict CPU quotas, read-only root, writable tmpfs and restricted privileges.
The release PostgreSQL image must also initialize a disposable database and
complete a SQL roundtrip under seccomp before persistent volumes are prepared
or an upgrade stops the existing services. The probe uses isolated temporary
storage, cleans up its container and anonymous volumes, and never reads the
installed database. An old runtime/libseccomp can incorrectly return `EPERM`
for newer syscalls even when the basic isolation probe passes; repair the host
runtime rather than disabling seccomp.
Runner startup retains its native task-Worker creation and Codex app-server
handshake. Readiness checks cover each edition, then observe **every service
replica** for 30 seconds and reject restarts, OOM or unhealthy/missing containers.
Full also runs its real OCR/document parsing probe with a 10-minute deadline.
On a Full install, the probe starts alongside the stability window after the
HTTP and container checks pass. The installer waits for both, checks the exit
code and completion marker, and compares all replicas again after the probe.
Repair, conversion and upgrade keep the checks sequential.
The installation probe allows up to 60 seconds of polling for its first
Hybrid Chunker task. The normal health check keeps its 10-second polling
budget. Both use the same submission and validation code.
Base deployment success does not verify provider-backed AI tasks; configure
models in administration before running those checks.

Install, repair, upgrade, conversion, service changes, backup listing and
uninstall serialize through an instance lock. The CLI uses the protected
Compose configuration even when the terminal exports a database URL, image
name or project name. Before starting, restarting or changing the port, it
checks the active volumes. A foreign Compose working directory blocks service
changes. Trusted stale locks can recover. Live or untrusted locks stop
with a specific diagnostic. A process killed while changing lock metadata can
leave an incomplete lock requiring inspection rather than unsafe deletion.

On failure, the installer preserves the stage, trusted pending state, credentials
and data. Rerun the matching install/repair/upgrade after correcting the reported
cause. Before migration, existing upgrade restoration remains available; after
migration starts, the existing manual recovery boundary and validated database
backup remain. Host errors use stable `LS_HOST_*` codes and six translated
languages. Secrets and complete external error responses are excluded.

## Release verification

Publication gates Core/Full × amd64/arm64 × strict/compatible installations,
repair, repeated execution, and upgrades from frozen published assets. Upgrade
fixtures include custom existing resource settings and real persistent data;
checks compare original secrets, volume identity, settings and content.

Each matrix run needs an isolated disposable Docker daemon. Core requires at
least 8 GiB allocated to Docker, and Full requires 10 GiB with aggregate capacity
warnings as described above. Native GitHub-hosted runners are used by default;
`LINKSENSE_INSTALLATION_RUNNER_AMD64` and `LINKSENSE_INSTALLATION_RUNNER_ARM64` are
optional label overrides for other disposable runners. A shared business server
is refused by the smoke harness. The expanded CI matrix
must pass before publishing; local unit tests do not certify that matrix.
