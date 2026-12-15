# LinkSense terminal manager preview

The manager is a single Go executable for Linux and macOS on AMD64 and ARM64.
Bubble Tea handles terminal input and output. The executable embeds this
directory's installer, host helpers and CLI, so interactive and scripted runs
use the same validation, locks, backups, checkpoints and readiness checks.
The current public installation commands are unchanged.

## Try the preview

Verify the archive against a trusted SHA-256 before extracting it into a new
directory. Follow the [host prerequisites](HOST-ADAPTATION.md). Run the
manager as your Docker Desktop user on macOS. On Linux, run the verified
executable with `sudo` for host operations.

```sh
./linksense-manager --lang zh-CN
./linksense-manager --help
```

Select Core or Full with the arrow keys and Enter. Review the version, port,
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
| `plan core`, `plan full`, `status` | Inspect the host or installed instance. Read the status code to distinguish ready, pending and unavailable. |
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
scripts/package-install-manager.sh ./manager-preview
```

1. Validate the four archives and their license notices. Have the signing
   service sign the exact bytes of `SHA256SUMS` with SHA-256 and a P-256 or
   RSA key of at least 2048 bits. Place the binary detached signature in
   `manager-preview/SHA256SUMS.sig`. Keep the private key outside the build.
2. Run `node scripts/prepare-manager-bootstrap.mjs ./manager-preview public.pem`
   with the trusted SPKI public key. The script verifies the signature and
   every archive before writing `install-manager.sh`. It prints the SHA-256
   of the list as `root` and of the launcher as `bootstrap`.
3. For a distribution test, serve the archives, checksum list, signature
   and launcher under `/manager/<root>/` on an isolated HTTPS origin. Pin the
   launcher's digest through an independent trusted channel before running
   it. A digest obtained only from the same mirror cannot authenticate it.
   Set `LINKSENSE_MANAGER_ORIGIN` to the test origin. The launcher uses curl,
   OpenSSL and tar to fetch and verify only the local platform's executable.

The proposed default is `https://linksense.org/manager/<root>/`. This repository
does not provision that path. Manager downloads are independent of release
assets (`LINKSENSE_RELEASE_BASE_URL`), container mirrors and tokenizer files.

## Verify a candidate

Run `go test -race ./...` and `go vet ./...` in this directory with the pinned
toolchain, then `pnpm test:deployment` from the repository root. The manual
Installer lifecycle workflow with `manager=true` runs the manager through
its JSON interface on disposable native Linux runners. The fresh-install
timer includes the preview, image downloads and readiness. It excludes
building the manager, fetching the launcher and time spent making choices.
See [host adaptation](HOST-ADAPTATION.md) for the runtime and upgrade fixtures.
