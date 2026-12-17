# LinkSense terminal installer

On a supported host with Docker, run the launcher in an interactive terminal.

```sh
curl -fsSL https://linksense.org/manager/install.sh | sh
```

The native executable uses Vercel’s `tui` renderer and embeds the installer,
host helpers and maintenance CLI. Core and Full installations use the same
validated shell engine as scripted operations.

## Interactive menu

Run `./linksense-manager` without an action to open the LinkSense home menu.
Use the arrow keys to select an operation and Enter to open it. Installation
runs the read-only plan before enabling confirmation. The progress view counts
verified images and follows the installer’s seven stages. `c` switches Core or Full,
`l` opens the language picker, and `q` quits. After an operation, Enter returns
to Home. The menu includes installation, status, diagnostics, network, service
lifecycle, resume, upgrade, repair, edition conversion, address, credential
and uninstall operations.

The menu supports Simplified Chinese, English, Spanish, Brazilian Portuguese,
French and Japanese. Use `l` inside the menu or select a language with `--lang`
before opening it. The default is Simplified Chinese, matching the shell installer fallback.

```sh
./linksense-manager --lang zh-CN
./linksense-manager --lang ja-JP
```

The progress screen shows the current stage, animated progress, image and
layer counts, download rate and the final result. The initial-install completion
page displays the initialization credential once and offers `p` to copy it.
Repeating an installation before or after administrator setup does not display
that credential. Returning home clears it from the interactive state. Interactive simulation never
touches Docker, the network or the filesystem.

## Simulation

Use `--simulate` to walk through a complete Core or Full installation on a
host that is missing Docker or any other prerequisite.

```sh
./linksense-manager --simulate core
./linksense-manager --simulate full
./linksense-manager --simulate --json --lang fr-FR full
```

JSON mode emits the bounded manager event protocol. Simulation events and the
interactive menu use the selected locale. Credential events are redacted to a
`credential_present` flag in JSON mode.

## Noninteractive use

Place flags before the action. Use `--plain` for text output or `--json` for
one event per line.

```sh
sudo ./linksense-manager --json plan core
sudo ./linksense-manager --json --version "$version" --manifest "$manifest_sha256" --port "$port" --yes install core
sudo ./linksense-manager --json status
```

The existing shell commands remain available for automation. The manager does
not expose raw subprocess output in JSON mode and does not include credentials
in event payloads.

## Package and verify downloads

Install the pinned Node dependencies from the repository root, then build the
native manager archives.

```sh
pnpm --dir deploy/release install --frozen-lockfile --ignore-workspace --ignore-scripts
scripts/package-install-manager.sh ./manager-packages
node scripts/prepare-manager-bootstrap.mjs ./manager-packages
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
