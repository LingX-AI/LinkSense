# ACR image mirror

Release images are mirrored to the company ACR repository manually with `scripts/release/release-image-mirror.mjs` after publication. By default the installer checks the local cache, tries that repository and falls back to GHCR or Docker Hub.

## ACR layout

| Item | Value |
| --- | --- |
| Public endpoint | `linksense-registry.cn-shenzhen.cr.aliyuncs.com` |
| VPC endpoint | `linksense-registry-vpc.cn-shenzhen.cr.aliyuncs.com` |
| Repository | `rainbow/linksense` |
| Visibility | public; tags are immutable |
| Pull model | by digest |
| Human tags | `<role>-<release-version>`, for example `api-v0.3.14`, `minio-client-v0.3.14` |
| Platform tags | `<role>-<release-version>-linux-amd64`, `<role>-<release-version>-linux-arm64`, only when required to retain a child manifest |

The public endpoint must have its access control whitelist enabled before external installation hosts can reach it. The VPC endpoint works only inside the Alibaba Cloud VPC in `cn-shenzhen`. Run the mirror from inside the VPC or another China-hosted machine; cross-border pushes from GitHub-hosted runners are too slow for the multi-gigabyte image set.

The installer pulls `linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense@sha256:<digest>`. The digest is the verified digest from the release manifest, so tags are only for human navigation. The ACR repository must allow anonymous pulls for installation hosts that do not log in; the installer does not store registry credentials.

## Configuration

Manual mirror runs read these environment variables:

- `ACR_USERNAME`: ACR push user. Prefer a RAM user limited to this repository instead of an Alibaba Cloud account.
- `ACR_PASSWORD`: password for that user. Rotate any password that was shared outside the secret store.
- `ACR_REGISTRY` (optional): defaults to `linksense-registry.cn-shenzhen.cr.aliyuncs.com`.
- `ACR_REPOSITORY` (optional): defaults to `rainbow/linksense`.

Mirroring is manual. Download `release-manifest.env` from the published release, then run the script on a host that can reach the ACR endpoint (preferably inside the VPC or another China-hosted machine):

```sh
node scripts/release/release-image-mirror.mjs \
  --manifest release-assets/release-manifest.env \
  --verify-anonymous
```

The script logs in with `skopeo login --password-stdin`; the password never appears in arguments or logs. It copies each manifest image with:

```sh
skopeo copy --all --preserve-digests ...
```

Each copy gets up to three attempts for transient failures such as an interrupted connection. Before retrying, the script reads the destination tag. If ACR already committed the expected digest, the script continues. A different digest fails because ACR tags are immutable. Login and inspection have a two-minute command timeout. Each copy has a 180-minute command timeout.

Rerunning the script checks existing ACR tags from their raw index bytes. Matching indexes skip the full copy, and images with both child manifests already available skip the origin lookup as well. Skopeo can reuse blobs already uploaded by an interrupted run.

The script verifies both `linux/amd64` and `linux/arm64` child manifests for each index. If ACR reports a child manifest missing, the script copies that exact child digest to its immutable platform tag and checks the child by digest again. Keep these platform tags so ACR retains their child manifests.

Docker can also request attestation manifests linked to the selected platform. The script checks their bytes against the index even when it reuses an existing tag. With `--verify-anonymous` it reads these manifests, the index and both supported platform manifests by digest without credentials. If an attestation is missing, restore the exact manifest from the source registry. If access fails, check the repository's read permissions. Do not rewrite the release index or drop its attestations. A real pull is still required to verify layer availability.

## Installer behavior

- Default: the installer tries the company ACR repository
  `linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense` first and
  falls back to the original GHCR or Docker Hub reference when the pull fails.
- To use a trusted nearby repository instead of the default mirror, set
  `LINKSENSE_IMAGE_MIRROR` to the registry and repository used for the copy,
  for example `registry.example.org/team/linksense`. Store every release image
  under that one repository. Preserve each multi-platform index, its child
  manifests and all referenced layers by digest. A tag-only mirror or a proxy
  that requires the original image path cannot serve this layout.
  [Check the mirror on the installation host](../../deploy/release/HOST-ADAPTATION.md#registry-mirrors-for-release-images).
- To pull only from original registries, set `LINKSENSE_IMAGE_MIRROR=off`.

Both references carry the exact release digest, so the pulled bytes are
identical. The actual Docker pull verifies layer availability. If the mirror
pull fails, the installer tries the original registry; if both fail, fix the
registry route or Engine proxy before installing.

Mirroring PostgreSQL, Redis, Silo, BusyBox, Elasticsearch, and Docling into a public or company-wide registry is redistribution. Confirm the upstream licenses, notices, and source-offer obligations before making the repository public. The Full tokenizer files are not container images and are not mirrored by this script; they are served from the `linksense.org/hf` static mirror, refreshed daily and on demand with `sync-tokenizer.sh` on that host (see [linksense.org download mirrors](linksense-org-mirrors.md)). `LINKSENSE_HUGGINGFACE_MIRRORS` still overrides the download sources.

## Verification

After the manual mirror completes, set `digest` to the `IMAGE_LINKSENSE_API` digest from the release manifest and compare the hash below to that value.

```sh
skopeo inspect --raw --no-creds \
  "docker://linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense@$digest" \
  > manifest.json
sha256sum manifest.json
```

A pull by digest also checks layer availability.

```sh
docker pull "linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense@$digest"
```

Run the installer network check with `--pull` to exercise representative Docker
pulls. Check the reported repository for each successful pull. Fallback can
produce a successful check even when the mirror is missing a manifest. To test
only the original registries, run the following command.

```sh
LINKSENSE_IMAGE_MIRROR=off sh install-core.sh --check-network --pull
```
