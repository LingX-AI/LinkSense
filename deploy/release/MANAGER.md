# LinkSense terminal installer

On a [supported host](HOST-ADAPTATION.md) with Docker, run this command in an interactive terminal.

```sh
curl -fsSL https://linksense.org/manager/install.sh | sh
```

The launcher downloads only the package for your system, checks its SHA-256
and opens the menu. On Linux, it uses sudo for a regular user's interactive
session. On macOS, run it as your Docker Desktop user. Choose Core or Full
for a new installation. Existing installations open the maintenance menu.
Press `q` to leave the menu.

The manager is a TypeScript executable compiled to native code with Vercel's
`tui` renderer for Linux and macOS on AMD64 and ARM64. The executable embeds this
directory's installer, host helpers and CLI, so interactive and scripted runs
use the same validation, locks, backups, checkpoints and readiness checks.
The existing [shell commands](../../Install.md) remain available for automation.

## Install and manage

The first session uses your macOS preferred languages or the Linux terminal
locale before sudo. Press **L** (Ctrl+L while editing), select a language with the
arrow keys, then press Enter. Esc cancels. The manager remembers your choice
per user, separately from the installation. Select **Use system language**
to follow the host again. An explicit `--lang` or `LINKSENSE_CLI_LANGUAGE`
takes priority at startup. Language changes do not restart an operation.

The menu shows the installed edition, version, configured address, port and
service state. It offers only the other edition for conversion. Running or
starting services can be stopped after confirmation. Stopping interrupts
active tasks and retains settings and data. Start appears when services
are stopped. If Docker cannot confirm the state, both actions stay hidden.
Resume takes priority when an operation is pending.

Wide terminals show actions on the left and instance details, resources and
help on the right. Smaller terminals use a single scrolling list.

The host summary shows logical CPUs, one-minute load, available and total
RAM and space on the system volume (`/`). Available RAM on macOS is an
estimate. Preflight checks Docker's own resource limits separately.

When an installed version is eligible for upgrade, the menu checks the
release manifest in the background. A verified newer release shows both
versions. Press `u` to review it. Enter defaults to going back. A failed
lookup leaves the menu unchanged. Pinning a version or resuming a pending
operation skips this lookup. Press `r` in the menu to refresh the checks.
The original v0.1.0 installation on Linux AMD64 requires an upgrade before
regular service management is available.

Doctor runs in the background on new installations and active services.
It checks the local Docker engine and Compose, plus configuration, volumes
and service health for an existing installation. Select Doctor
to repeat the check after fixing a problem. Network tests that pull images
require a separate confirmation. Press `d` for details when Doctor finds a
problem. It distinguishes missing tools from a connection problem and shows
which checks could not run. On macOS, press `o` when offered to open Docker’s
official setup guide. Press `r` to repeat the check or the selected edition’s
preflight. Fixing a prerequisite never starts installation on its own.

Highlight Core or Full and press Enter to run a preflight check with the
defaults. Press **e** on either install option or on the preview to edit the
HTTP port and public URL. Tab switches fields, Ctrl+U clears a field and
Esc discards edits. Enter runs a new preview. Installation still needs
separate confirmation.

Leave both fields blank to try ports 18081 through 18100 in order.
A requested port must be free and between 1 and 65535. If it is busy,
press **e** to change it. A public URL alone keeps the local port at 18081.
Use an origin such as `https://app.example.org` without credentials, a path
or query parameters. Configure DNS, TLS and reverse proxy routing separately.
Existing installations keep their settings during maintenance.

Review the version, port, memory, free disk and missing images.
Press Esc to return. On Linux the
preview checks the current available memory against the startup budget for
a new installation. Docker Desktop needs a probe inside its VM, so the
installer defers the VM checks until confirmation. The preview reads release
metadata and local state without pulling images or creating installation
state. Execution rechecks the approved manifest, version and port under lock.

For an edition change, the interactive manager shows the installed release
after checking the target edition. Confirm the conversion separately. If the
manifest changes before execution, the conversion stops. Press `r` to check
the current release again and review it before confirming.

Installation has seven steps and upgrade has nine. A progress bar shows the
current step and total. The active step spins, completed steps have check
marks and short terminals follow the active step. The verified image count
includes cache hits. When Docker provides successive download samples,
speed and remaining time refer to the displayed layer. Stale estimates
disappear automatically. Ctrl+C requests cancellation while safe.
During configuration writes in repair, migrations and other protected
operations, wait for completion.

Use `--simulate` to preview the complete progress experience without Docker,
network access or filesystem changes. It is safe on a host missing every
runtime prerequisite and supports both `core` and `full` editions.
After a failure, use `r` to retry or Esc to return. Use Resume for an interrupted
operation. Conflicting or absent checkpoints stop recovery.

After a new installation or **Resume** of an interrupted first install,
the result screen shows the saved access URL and, when needed, the one-time
credential. Open the URL in a browser and paste the credential to create
the first administrator. The credential expires immediately afterward.
Press **h** to hide it before sharing your screen and **h** again to reveal it. On short
terminals use Page Up and Page Down to see additional details.

If you missed the result, run `linksense address` to see the URL and
`linksense credential` in a private terminal on the installation host while
setup is pending. You can do this on an existing installation without
reinstalling. The manager never retrieves the credential for noninteractive
text or JSON output.

## Uninstall and recover

Choose **Uninstall**, then choose what happens to local data. Both options
stop services and tasks and remove their containers, dedicated networks and
verified images for this release. Shared and unverified images stay on disk.
The summary reports image counts. There is no system-wide Docker cleanup.

- **Keep data** is selected initially. Confirm to keep the installation
  directory with settings, keys and recovery tools, plus volumes and backups.
  With no service containers left, the menu offers **Restore from saved data**.
  Restore verifies the volumes and downloads the original release again.
  To remove the remaining data later, select **Clean up remaining files**.
- **Delete data** shows the installation directory, volumes including backups,
  and network names. Review every page and type `purge` to confirm. This also
  removes the managed launcher. Esc cancels before removal. A changed target
  invalidates confirmation. After success the menu offers a fresh install.

If cleanup fails, check [remaining resources](HOST-ADAPTATION.md#uninstall-and-recover)
before retrying. Each retry requires a new review.

## Download the executable directly

| Platform | Intel or AMD (x86-64) | ARM64 |
| --- | --- | --- |
| Linux | [AMD64](https://linksense.org/manager/885584e25f8f90977ebe935084cbb0dbcda624ac348aa15387d2f7071315b18c/linksense-manager-linux-amd64.tar.gz) | [ARM64](https://linksense.org/manager/885584e25f8f90977ebe935084cbb0dbcda624ac348aa15387d2f7071315b18c/linksense-manager-linux-arm64.tar.gz) |
| macOS | [Intel](https://linksense.org/manager/885584e25f8f90977ebe935084cbb0dbcda624ac348aa15387d2f7071315b18c/linksense-manager-darwin-amd64.tar.gz) | [Apple silicon](https://linksense.org/manager/885584e25f8f90977ebe935084cbb0dbcda624ac348aa15387d2f7071315b18c/linksense-manager-darwin-arm64.tar.gz) |

The one-line command trusts the HTTPS origin for the launcher. To check the
files independently, use the digests below from a trusted copy of this repository.
Verify [SHA256SUMS](https://linksense.org/manager/885584e25f8f90977ebe935084cbb0dbcda624ac348aa15387d2f7071315b18c/SHA256SUMS) first, then check the archive against its
entry before extracting into a new directory. Run `./linksense-manager --help`
to see available commands. Linux host operations require root privileges.

| File | SHA-256 |
| --- | --- |
| SHA256SUMS | `885584e25f8f90977ebe935084cbb0dbcda624ac348aa15387d2f7071315b18c` |
| [Pinned launcher](https://linksense.org/manager/885584e25f8f90977ebe935084cbb0dbcda624ac348aa15387d2f7071315b18c/install-manager.sh) | `919dd6cfacd6929b9792c230c9ceb073fcc50beb7df12bcad9f7f24491a31fd3` |

## Noninteractive use

Place flags before the action. Use `--plain` for text logs or `--json` for
one event per line. For example, on Linux, preview a release and carry
the approved values from the `release` and `port` events into the next command.

```sh
sudo ./linksense-manager --json plan core
sudo ./linksense-manager --json --version "$version" --manifest "$manifest_sha256" --port "$port" --yes install core
sudo ./linksense-manager --json status
```

| Action | Effect |
| --- | --- |
| `doctor`, `plan core`, `plan full`, `status` | Check the host, preview an edition or inspect the instance. Read the status code to distinguish ready, pending and unavailable. |
| `network`, `diagnose` | Test connectivity including a Docker pull, or write a redacted diagnostics archive. |
| `--yes upgrade`, `--yes repair` | Upgrade to the selected release or repair the installed version. |
| `--yes start`, `--yes stop` | Start retained services or stop services and active tasks while keeping data. |
| `check-convert full`, `--yes convert full` | Check prerequisites, then perform the conversion separately. Substitute `core` for the reverse direction. The check may download resources. |
| `--yes resume`, `--yes uninstall` | Continue a verified pending operation, or uninstall with **Keep data**. The manager only offers permanent removal interactively. |

Read the process exit status and the final `finish.exit_code`. Invalid arguments
exit 64 before starting an operation. Missing privileges exit 77. Event output
uses allowlisted fields and excludes raw subprocess logs and credentials.
Review diagnostics privately before sharing them.

## Package and verify downloads

From the repository root, install the pinned Node dependencies. The packaging
step builds native executables for all four targets and requires a new output
directory. Cross compilation requires the matching `scriptc` target toolchain.

```sh
pnpm --dir deploy/release install --frozen-lockfile --ignore-workspace
scripts/package-install-manager.sh ./manager-packages
node scripts/prepare-manager-bootstrap.mjs ./manager-packages
```

The generator checks all four archives against `SHA256SUMS` and writes
`install-manager.sh`. It prints the SHA-256 of the list as `root` and of the
launcher as `bootstrap`. Verify the license notices and publish only the
archives, checksum list and launcher to the [static download route](../../docs/development/linksense-org-mirrors.md).
For a distribution test, set `LINKSENSE_MANAGER_ORIGIN` to the HTTPS test origin.
The launcher uses curl, tar and either sha256sum or shasum.

## Verify a candidate

Run `pnpm --dir deploy/release test` and `pnpm --dir deploy/release typecheck`,
then `pnpm test:deployment` from the repository root. The manual
Installer lifecycle workflow with `manager=true` runs the manager through
its JSON interface on disposable native Linux runners. It uses the original
published release files by default. Enable `source_images` to exercise the
candidate installer files and locally built images instead. The fresh-install
timer includes the preview, image downloads and readiness. It excludes
building the manager, fetching the launcher and time spent making choices.
See [host adaptation](HOST-ADAPTATION.md) for the runtime and upgrade fixtures.
