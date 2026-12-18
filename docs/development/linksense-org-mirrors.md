# linksense.org download mirrors

LinkSense hosts the terminal installer, GitHub raw and release manifest
proxies, and a Hugging Face tokenizer mirror on `https://linksense.org`.
The shell installer checks release resources and tokenizer files against
their pinned hashes.

The server-side configuration and sync scripts live on the linksense.org host,
outside this repository. This page records what exists so maintainers can find
and update it.

## Bootstrap proxy `/raw/`

- URL: `https://linksense.org/raw/LingX-AI/linksense/<ref>/<path>`
- Purpose: serve the install entry points and `linksense-host.sh` without a
  direct GitHub raw request.
- Implementation: host nginx `location ^~ /raw/` in
  `/www/server/panel/vhost/nginx/linksense.org.conf` rewrites `/raw/(.*)` to
  `/$1` and proxies the `linksense_raw_github` upstream
  (`raw.githubusercontent.com:443`) with TLS verification. Responses use the
  shared `cache_one` zone with `proxy_cache_valid 200 5m`; upstream `Set-Cookie`
  is not forwarded.
- Clients: `deploy/install/*.sh` download their bundled
  `deploy/release/linksense-host.sh` from this proxy, and network diagnostics
  probe it. When `linksense.org` is unreachable, they fall back to
  `raw.githubusercontent.com` (see [Install.md](../../Install.md)).
- This route proxies only `raw.githubusercontent.com` paths.

Updating it: back up the vhost first (`linksense.org.conf.bak-<timestamp>`),
edit the location, run `/www/server/nginx/sbin/nginx -t`, then
`/www/server/nginx/sbin/nginx -s reload`.

## Latest release manifest proxy

The terminal manager checks for a published release on new and installed
hosts through `https://linksense.org/releases/latest/download/`. It fetches
`release-manifest.env` and `release-manifest.env.sha256` from the same source.
Each proxy request has a 3-second connection timeout, a 5-second total limit
and no redirects or retries. If a request or validation fails, the manager
starts over at GitHub Releases. It checks the release tag, supported format,
editions, platforms and SHA-256 before displaying a version or declaring the
host current. An upgrade pins the verified version and digest.

An explicit `LINKSENSE_RELEASE_BASE_URL` selects a single source with no
fallback. The standalone shell CLI, installation preflight and product
downloads keep their existing sources.

The same nginx vhost allows GET and HEAD for just these two files. A private
Unix socket handles GitHub's redirects to the tagged release and the
repository's signed asset URL. Keep TLS verification and the repository ID
check enabled. The public location caches successful responses for 30 seconds
per file and does not serve expired entries on errors. If a release changes
between requests, a checksum mismatch triggers the full GitHub fallback.

To refresh both entries after publication, run the following on the host.
Loopback requests bypass the cache. Omit `--resolve` to check the public route.

```sh
(
  set -eu
  work=$(mktemp -d)
  trap 'rm -r "$work"' EXIT
  cd "$work"
  for file in release-manifest.env release-manifest.env.sha256; do
    curl -q -fsS --resolve linksense.org:443:127.0.0.1 --max-time 5 \
      --max-filesize 131072 -o "$file" "https://linksense.org/releases/latest/download/$file"
  done
  sha256sum -c release-manifest.env.sha256
  grep '^RELEASE_VERSION=' release-manifest.env
)
```

## Tokenizer static mirror `/hf/`

- URL: `https://linksense.org/hf/<repository>/resolve/<revision>/<file>`
  (currently `Qwen/Qwen3-Embedding-4B`).
- Purpose: serve the Full-edition tokenizer files without HuggingFace access.
- Implementation: static files under
  `/www/wwwroot/linksense-static/hf/<repository>/resolve/<revision>/`, served
  by host nginx `location ^~ /hf/` with
  `Cache-Control: public, max-age=31536000, immutable`. This is a static mirror
  rather than a live proxy because HuggingFace redirects LFS files to signed
  `*.cdn.hf.co` URLs, which a plain nginx proxy cannot follow.
- Sync script: `/www/wwwroot/linksense-static/sync-tokenizer.sh` downloads the
  repository/revision/files from the main branch's
  `deploy/release/tokenizer.lock.json`. It fetches that lock through the
  `/raw/` proxy (falling back to GitHub raw), then downloads each file from
  HuggingFace. Old revisions are kept for older installers.
- Schedule: systemd timer `linksense-tokenizer-sync.timer` runs the sync daily
  at 04:17 (up to 5 minutes of random delay); output is appended to
  `/www/wwwroot/linksense-static/sync.log`. Run it manually with
  `/bin/sh /www/wwwroot/linksense-static/sync-tokenizer.sh`.
- Installer behavior: when `LINKSENSE_HUGGINGFACE_MIRRORS` is unset, Full
  installs try `linksense.org/hf`, then `hf-mirror.com`, then
  `huggingface.co`; explicit `LINKSENSE_HUGGINGFACE_MIRRORS` values override
  the default list. Every file is verified against its manifest SHA-256, and a
  revision that has not been mirrored yet falls back to the other sources
  instead of failing the install.

Verifying:

```sh
rev=5cf2132abc99cad020ac570b19d031efec650f2b
curl -fsSI "https://linksense.org/hf/Qwen/Qwen3-Embedding-4B/resolve/$rev/config.json"
curl -fsSL "https://linksense.org/hf/Qwen/Qwen3-Embedding-4B/resolve/$rev/tokenizer.json" \
  | sha256sum
```

The second command must match `TOKENIZER_FILE_<n>_SHA256` for
`tokenizer.json` in the published `release-manifest.env`.

## Terminal installer `/manager/`

The [terminal installer](../../deploy/release/MANAGER.md) downloads one platform
archive from the same static root as the tokenizer mirror. Publish the four
archives, `SHA256SUMS` and `install-manager.sh` under `/manager/<root>/`,
where `<root>` is the SHA-256 of `SHA256SUMS`. Keep these paths immutable.
After verifying the downloads, atomically copy the launcher to
`/manager/install.sh` and update the links and digests in the installer guide.
The stable path revalidates on every request. This route does not change
where the installer obtains product releases, images or tokenizers.

## Related documentation

- [Host adaptation and network troubleshooting](../../deploy/release/HOST-ADAPTATION.md)
- [ACR image mirror](acr-image-mirror.md) for the container images, which are
  mirrored manually after publication instead of these routes.
