# linksense.org download mirrors

LinkSense runs two China-friendly download routes on `https://linksense.org`
for artifacts that otherwise come from GitHub or HuggingFace. Both routes only
change where bytes come from; the installer keeps its existing verification
(`--check-network` still inspects the same pinned commit paths, release
resources are checked against the manifest SHA-256, and tokenizer files are
checked against their pinned SHA-256).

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
- This route proxies only `raw.githubusercontent.com` paths; GitHub Release
  assets are still downloaded from `github.com`.

Updating it: back up the vhost first (`linksense.org.conf.bak-<timestamp>`),
edit the location, run `/www/server/nginx/sbin/nginx -t`, then
`/www/server/nginx/sbin/nginx -s reload`.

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

## Related documentation

- [Terminal manager preview and signed download testing](../../deploy/release/MANAGER.md)
  describes the proposed `/manager/` path. It is separate from the live routes above.
- [Host adaptation and network troubleshooting](../../deploy/release/HOST-ADAPTATION.md)
- [ACR image mirror](acr-image-mirror.md) for the container images, which are
  mirrored manually after publication instead of these routes.
