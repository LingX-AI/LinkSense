# LinkSense terminal installer

On a supported host, run the launcher in an interactive terminal.

```sh
curl -fsSL https://linksense.org/manager/install.sh | sh
```

The native executable uses Vercel’s `tui` renderer and embeds the installer,
host helpers and maintenance CLI. Core and Full installations use the same
validated shell engine as scripted operations.

## Interactive menu

Run `./linksense-manager` without an action to open the LinkSense home menu.
The menu follows the installation and service state. Use ↑/↓ to
select an action, Enter to open or confirm, and Esc to go back or quit
from home. Tools offers language selection, refresh and exit. `R` refreshes
the host and checks for updates. The idle menu also checks the host every 15 seconds. Press `Q`
to quit while idle. Set `REDUCE_MOTION=1` to skip the logo's startup sweep.

Network check shows each probe result as it arrives.
The spinner stays active between results unless `REDUCE_MOTION=1` is set.
The same animated status marker appears while checking updates, preparing
Docker, or waiting for its engine to become ready.

- On a new host, choose Install, health diagnostics or the network check.
  Install opens the Core / Full selector. Use ↑/↓ and press Enter to check
  the selected edition against the latest stable release. Select the edition row to change it
  or press Enter to install the exact release and port shown in preflight.
  Preflight uses the same status, progress bar and step list as installation.
  During either operation, Esc requests cancellation. The manager waits for
  the installer to release its lock, then returns home with a cancellation
  notice and any resumable state. The image count appears only while images
  are being pulled. Internal layer and event counters are not shown.
- A running installation offers Restart and Stop. A stopped installation
  offers Start. Upgrade appears only when the manager verifies a newer
  release for this installation. Confirmation pins the version and manifest.
- An interrupted operation offers Resume. Uninstall defaults to keeping
  data, leaving Repair available. To delete data, review the installation
  directory, volumes (including backups) and networks. The final selection
  defaults to Cancel. A changed scope cancels deletion.
- If multiple directories share the Compose project name, inspect
  `docker compose ls --all`. Isolate project names, volumes and networks
  before refreshing. The manager blocks changes during a conflict.

The menu checks the [latest release manifest](../../docs/development/linksense-org-mirrors.md#latest-release-manifest-proxy)
through linksense.org first. If the download or verification fails, it
fetches both the manifest and its checksum again from GitHub. Set
`LINKSENSE_RELEASE_BASE_URL` to use only the specified release source.

A changed host state cancels pending maintenance. After completion press
Enter to return home. Preflight and installation show progress while their work is active.

If Docker is unavailable, follow the action shown during preflight.
On macOS, choose to open Docker Desktop or download its official disk image
for Apple silicon or Intel. Complete the macOS installation and first launch.
On Linux, select the option to start a stopped local systemd service. On a clean Debian
or Ubuntu host with systemd, you can choose to add Docker's signed APT repository,
install Engine and Compose, and start Docker. Other hosts receive manual
instructions. The manager checks for readiness for up to three minutes
after the action. Select Recheck after a manual fix.

The menu supports Simplified Chinese, English, Spanish, Brazilian Portuguese,
French and Japanese. Use `L` inside the menu or select a language with `--lang`
before opening it. The default is Simplified Chinese, matching the shell installer fallback.

```sh
./linksense-manager --lang zh-CN
./linksense-manager --lang ja-JP
```

The progress screen shows the current stage, animated progress, image and
layer counts, download rate and the final result. The initial-install completion
page displays the initialization credential once and offers a Copy action.
Repeating an installation before or after administrator setup does not display
that credential. Returning home clears it from the interactive state. After
the launcher downloads the executable, simulation runs without Docker,
network access or changes to the installation.

## Community statistics

The installer does not register installations. On new deployments where reporting
is allowed, the setup form preselects community statistics. Uncheck it before
creating the administrator account to decline. Upgrades preserve existing choices.
The release installer records Linux or macOS from the host. Containers launched
without that information report an unknown host.

1. To prohibit participation, export `LINKSENSE_TELEMETRY_DISABLED=true` before
   running the current manager. For an existing installation, first confirm
   that its `compose.common.yml` includes `telemetry-data`. Set the same key in
   the protected installation `.env`, keeping its permissions at `0600`.
   Older tools reject unknown keys. Upgrade those installations with the
   current manager before editing the file. The old installed CLI can upgrade
   but cannot persist the new setting or identify the host during that upgrade.
2. Recreate **all** API replicas. Run `linksense stop` and then `linksense start`
   with the updated file. Ordinary `linksense restart` can reuse old containers.
   For a manual deployment, use the same project name, Compose files and
   environment file as the deployment with `up -d --force-recreate api`.
   Refresh the gateway if it caches container addresses.
3. Count running replicas against your deployment configuration. Check each
   with `docker exec <api-container> printenv LINKSENSE_TELEMETRY_DISABLED`.
   All must print `true`. Check the administrator privacy settings and use
   path-level request counts to verify that no API replica sends a request to
   `https://linksense.org/api/stats/v1/` through the next scheduled send.
   Do not record headers or bodies. The site also hosts documentation, so
   blocking the whole domain would disrupt unrelated requests.
   A value of `false` permits an administrator to choose participation.

The API shares a private volume across replicas. Keep it separate from user
data and database backups. A missing or mismatched binding requires renewed
consent. Disable statistics before cloning a machine, or enforce the policy
on the clone before its first start. Never reuse a live instance's credentials
on an independent deployment. Use distinct Compose projects, networks and
volumes for manual deployments. The managed release reserves the `linksense`
project on one Docker daemon.

## Simulation

Use `--simulate` to walk through a complete Core or Full installation on a
host that is missing Docker or any other prerequisite. To open the menu
without installing LinkSense, use the public launcher in a terminal. After
the simulated installation, return home to try one sample upgrade, restart,
stop, start, change editions, uninstall and repair. Versions and credentials
in this mode are examples. State lasts only until you quit.

```sh
curl -fsSL https://linksense.org/manager/install.sh | sh -s -- --simulate --lang zh-CN
```

With the executable already downloaded, use one of these commands.

```sh
./linksense-manager --simulate core
./linksense-manager --simulate full
./linksense-manager --simulate --json --lang fr-FR full
```

JSON mode emits the bounded manager event protocol. Simulation events and the
interactive menu use the selected locale. Credential events are redacted to a
`credential_present` flag in JSON mode.

## Download the executable directly

| Platform | Intel or AMD (x86-64) | ARM64 |
| --- | --- | --- |
| Linux | [AMD64](https://linksense.org/manager/d3d8630554ea4df4ae5f649dd7dea7b8beba51288fe22277a5c778d28e050765/linksense-manager-linux-amd64.tar.gz) | [ARM64](https://linksense.org/manager/d3d8630554ea4df4ae5f649dd7dea7b8beba51288fe22277a5c778d28e050765/linksense-manager-linux-arm64.tar.gz) |
| macOS | [Intel](https://linksense.org/manager/d3d8630554ea4df4ae5f649dd7dea7b8beba51288fe22277a5c778d28e050765/linksense-manager-darwin-amd64.tar.gz) | [Apple silicon](https://linksense.org/manager/d3d8630554ea4df4ae5f649dd7dea7b8beba51288fe22277a5c778d28e050765/linksense-manager-darwin-arm64.tar.gz) |

The one-line command trusts the HTTPS origin for the launcher. To check the
files independently, use the digests below from a trusted copy of this repository.
Verify [SHA256SUMS](https://linksense.org/manager/d3d8630554ea4df4ae5f649dd7dea7b8beba51288fe22277a5c778d28e050765/SHA256SUMS) first, then check the archive against its
entry before extracting into a new directory. Run `./linksense-manager --help`
to see available commands. Linux host operations require root privileges.

| File | SHA-256 |
| --- | --- |
| SHA256SUMS | `d3d8630554ea4df4ae5f649dd7dea7b8beba51288fe22277a5c778d28e050765` |
| [Pinned launcher](https://linksense.org/manager/d3d8630554ea4df4ae5f649dd7dea7b8beba51288fe22277a5c778d28e050765/install-manager.sh) | `e8e5bafc299b51349c066578017a013ef943f826aa9524f4865af84ff6773ed7` |

## Noninteractive use

Place flags before the action. Use `--plain` for text output or `--json` for
one event per line. Installation and service changes require `--yes`. Use
the `version` and `manifest_sha256` from the plan's `release` event and the
`port` from its `port` event. Invalid commands exit with code 64.

```sh
sudo ./linksense-manager --json plan core
sudo ./linksense-manager --json --version "$version" --manifest "$manifest_sha256" --port "$port" --yes install core
sudo ./linksense-manager --json status
```

The existing shell commands remain available for automation. The manager does
not expose raw subprocess output in JSON mode and does not include credentials
in event payloads. Failure events keep their stable `message` code and
include a localized `cause` and `remedy`, plus a `reason` when available.
For example, an invalid HTTP port identifies `LINKSENSE_HTTP_PORT` and
explains the accepted range without echoing the supplied value.

## Package and verify downloads

Install the pinned Node dependencies from the repository root, then build the
native manager archives.

```sh
pnpm --dir deploy/release install --frozen-lockfile --ignore-scripts
scripts/installer/package-install-manager.sh ./manager-packages
node scripts/installer/prepare-manager-bootstrap.mjs ./manager-packages
```

The packaging step creates macOS and Linux AMD64 and ARM64 archives, checksum
metadata and the bootstrap launcher. Cross compilation requires Zig and the macOS SDK on a Mac. The pinned
`scriptc` runtime packs provide both architectures. The Linux archives use
static musl executables so the host does not need a specific glibc version.

## Verify a candidate

```sh
pnpm --dir deploy/release test
pnpm --dir deploy/release typecheck
pnpm test:deployment
```

The installer lifecycle workflow can run the manager through its JSON
interface on disposable native Linux runners. Use its source-image option when
the candidate installer and locally built images must be exercised together.
