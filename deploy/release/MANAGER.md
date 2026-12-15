# LinkSense terminal installer

On a [supported host](HOST-ADAPTATION.md) with Docker, run this command in an interactive terminal.

```sh
curl -fsSL https://linksense.org/manager/install.sh | sh
```

The launcher downloads only the package for your system, checks its SHA-256
and opens the menu. On Linux, it uses sudo for a regular user's interactive
session. On macOS, run it as your Docker Desktop user. Choose Core or Full
and review the checks before confirming. Press `q` to leave the menu.

The manager is a single Go executable for Linux and macOS on AMD64 and ARM64.
Bubble Tea handles terminal input and output. The executable embeds this
directory's installer, host helpers and CLI, so interactive and scripted runs
use the same validation, locks, backups, checkpoints and readiness checks.
The existing [shell commands](../../Install.md) remain available for automation.

## Install and manage

The first session uses your macOS preferred languages or the Linux terminal
locale before sudo. Press **L** on any screen, select a language with the
arrow keys, then press Enter. Esc cancels. The manager remembers your choice
per user, separately from the installation. Select **Use system language**
to follow the host again. An explicit `--lang` or `LINKSENSE_CLI_LANGUAGE`
takes priority at startup. Language changes do not restart an operation.

Doctor runs in the background when the menu opens. It checks the local
Docker engine and Compose, plus configuration, volumes and service health
for an existing installation. You can navigate immediately. Select Doctor
to repeat the check after fixing a problem. Network tests that pull images
require a separate confirmation. Press `d` for details when Doctor finds a
problem. It distinguishes missing tools from a connection problem and shows
which checks could not run. On macOS, press `o` when offered to open Docker’s
official setup guide. Press `r` to repeat the check or the selected edition’s
preflight. Fixing a prerequisite never starts installation on its own.

Select Core or Full with the arrow keys and Enter to run a preflight check.
Review the version, port,
memory, free disk and missing images. Press Esc to return. On Linux the
preview checks the current available memory against the startup budget for
a new installation. Docker Desktop needs a probe inside its VM, so the
installer defers the VM checks until confirmation. The preview reads release
metadata and local state without pulling images or creating installation
state. Execution rechecks the approved manifest, version and port under lock.

For an edition change, the interactive manager shows the installed release
after checking the target edition. Confirm the conversion separately. If the
manifest changes before execution, the conversion stops. Press `r` to check
the current release again and review it before confirming.

During transfers the manager shows verified images, cache hits, registry
fallbacks and per-layer progress when Docker reports it. Speed and remaining
time refer to the sampled layer. Ctrl+C requests cancellation while safe.
During configuration writes in repair, migrations and other protected
operations, wait for completion.
After a failure, use `r` to retry or Esc to return. Use Resume for an interrupted
operation. Conflicting or absent checkpoints stop recovery. Use `linksense
address` and, in a private terminal, `linksense credential` after installation.

## Download the executable directly

| Platform | Intel or AMD (x86-64) | ARM64 |
| --- | --- | --- |
| Linux | [AMD64](https://linksense.org/manager/284388df55c3528244cff97662d489d90fa9858b4551288e7902086102a579e5/linksense-manager-linux-amd64.tar.gz) | [ARM64](https://linksense.org/manager/284388df55c3528244cff97662d489d90fa9858b4551288e7902086102a579e5/linksense-manager-linux-arm64.tar.gz) |
| macOS | [Intel](https://linksense.org/manager/284388df55c3528244cff97662d489d90fa9858b4551288e7902086102a579e5/linksense-manager-darwin-amd64.tar.gz) | [Apple silicon](https://linksense.org/manager/284388df55c3528244cff97662d489d90fa9858b4551288e7902086102a579e5/linksense-manager-darwin-arm64.tar.gz) |

The one-line command trusts the HTTPS origin for the launcher. To check the
files independently, use the digests below from a trusted copy of this repository.
Verify [SHA256SUMS](https://linksense.org/manager/284388df55c3528244cff97662d489d90fa9858b4551288e7902086102a579e5/SHA256SUMS) first, then check the archive against its
entry before extracting into a new directory. Run `./linksense-manager --help`
to see available commands. Linux host operations require root privileges.

| File | SHA-256 |
| --- | --- |
| SHA256SUMS | `284388df55c3528244cff97662d489d90fa9858b4551288e7902086102a579e5` |
| [Pinned launcher](https://linksense.org/manager/284388df55c3528244cff97662d489d90fa9858b4551288e7902086102a579e5/install-manager.sh) | `70efe5333711cecabf1df98604d0355bae0b19784e8727ba770bc864f5787ee9` |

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
| `--yes upgrade`, `--yes repair`, `--yes start` | Upgrade to the selected release, repair the installed version, or restart retained services. |
| `check-convert full`, `--yes convert full` | Check prerequisites, then perform the conversion separately. Substitute `core` for the reverse direction. The check may download resources. |
| `--yes resume`, `--yes uninstall` | Continue a verified pending operation, or remove containers and retain settings and data volumes. The manager has no purge option. |

Read the process exit status and the final `finish.exit_code`. Invalid arguments
exit 64 before starting an operation. Missing privileges exit 77. Event output
uses allowlisted fields and excludes raw subprocess logs and credentials.
Review diagnostics privately before sharing them.

## Package and verify downloads

From the repository root, prepare the pinned Go toolchain and module cache.
The packaging step runs offline and requires a new output directory.

```sh
(cd deploy/release && GOTOOLCHAIN=go1.26.12 go mod download)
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

Run `go test -race ./...` and `go vet ./...` in this directory with the pinned
toolchain, then `pnpm test:deployment` from the repository root. The manual
Installer lifecycle workflow with `manager=true` runs the manager through
its JSON interface on disposable native Linux runners. It uses the original
published release files by default. Enable `source_images` to exercise the
candidate installer files and locally built images instead. The fresh-install
timer includes the preview, image downloads and readiness. It excludes
building the manager, fetching the launcher and time spent making choices.
See [host adaptation](HOST-ADAPTATION.md) for the runtime and upgrade fixtures.
