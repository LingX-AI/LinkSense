# ACR image mirror

The release workflow mirrors every image in the verified release manifest to the company ACR repository. The installer automatically compares that repository with the original GHCR or Docker Hub reference. No third-party registry mirror is used by default.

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

The public endpoint must have its access control whitelist enabled before GitHub-hosted runners or external installation hosts can reach it. The VPC endpoint works only inside the Alibaba Cloud VPC in `cn-shenzhen`. If only the VPC endpoint is available, GitHub-hosted runners cannot perform the mirror; run the mirror from a host inside the VPC instead of this workflow.

The installer pulls `linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense@sha256:<digest>`. The digest is the verified digest from the release manifest, so tags are only for human navigation. The ACR repository must allow anonymous pulls for installation hosts that do not log in; the installer does not store registry credentials.

## GitHub configuration

Repository secrets:

- `ACR_USERNAME`: ACR push user. Prefer a RAM user limited to this repository instead of an Alibaba Cloud account.
- `ACR_PASSWORD`: password for that user. Rotate any password that was shared outside the secret store.

Repository variables (optional):

- `ACR_REGISTRY`: defaults to `linksense-registry.cn-shenzhen.cr.aliyuncs.com`.
- `ACR_REPOSITORY`: defaults to `rainbow/linksense`.

The `mirror-acr` job in `.github/workflows/release.yml` runs on `ubuntu-24.04` after release assets are assembled. It requires `ACR_USERNAME` and `ACR_PASSWORD`, and blocks release publication if mirroring fails. The job has a 180-minute limit because the Full image set includes multi-gigabyte images. It invokes:

```sh
node scripts/release-image-mirror.mjs \
  --manifest release-assets/release-manifest.env \
  --verify-anonymous
```

The script logs in with `skopeo login --password-stdin`; the password never appears in arguments or logs. It copies each manifest image with:

```sh
skopeo copy --all --preserve-digests ...
```

Each copy gets up to three attempts for transient failures such as an interrupted connection. Before retrying, the script reads the destination tag. If ACR already committed the expected digest, the script continues. A different digest fails because ACR tags are immutable. Login and inspection have a two-minute command timeout. Each copy has a 180-minute command timeout, within the job's overall limit.

Rerunning the job checks existing ACR tags from their raw index bytes. Matching indexes skip the full copy, and images with both child manifests already available skip the origin lookup as well. Skopeo can reuse blobs already uploaded by an interrupted copy.

The script verifies both `linux/amd64` and `linux/arm64` child manifests for each index. If ACR reports a child manifest missing, the script copies that exact child digest to its immutable platform tag and checks the child by digest again. Keep these platform tags so ACR retains their child manifests. The final pass uses `skopeo inspect --raw --no-creds` to verify the index and both child manifests by repository and digest. If the repository or instance requires login for those reads, enable public read or fix access control before publishing.

## Installer behavior

- Default: `LINKSENSE_IMAGE_MIRROR_REPOSITORY=auto`.
- Pin the public ACR first: set `LINKSENSE_IMAGE_MIRROR_REPOSITORY=linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense`.
- Inside the VPC: set `LINKSENSE_IMAGE_MIRROR_REPOSITORY=linksense-registry-vpc.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense`.
- Use only original registries: set `LINKSENSE_IMAGE_MIRROR_REPOSITORY=off`.
- Explicit path-preserving mirrors still work through `LINKSENSE_IMAGE_MIRRORS=origin=host/prefix`, but they replace the company repository for that run.

In automatic mode, the first uncached image for each original registry probes
the ACR and origin manifest endpoints in parallel for up to five seconds.
Registry `200` and authentication `401` responses are reachable results. The
lower time to first byte is tried first, with ACR retaining priority on an
exact tie. The actual Docker pull verifies layer availability. A successful
source remains preferred for later images from that original registry during
the same installer run.

Mirroring PostgreSQL, Redis, Silo, BusyBox, Elasticsearch, and Docling into a public or company-wide registry is redistribution. Confirm the upstream licenses, notices, and source-offer obligations before making the repository public. The Full tokenizer files are not container images and are not mirrored by this job; they continue to use the verified manifest URLs and `LINKSENSE_HUGGINGFACE_MIRRORS`.

## Verification

After the mirror job succeeds, set `digest` to the `IMAGE_LINKSENSE_API` digest from the release manifest and compare the hash below to that value.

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

Run the installer network check with the production registry setting:

```sh
LINKSENSE_IMAGE_MIRROR_REPOSITORY=linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense \
  sh install-core.sh --check-network
```

Run `sh install-core.sh --check-network` without the override to exercise
automatic selection. If ACR is unreachable, the origin ranks first. If the
preferred source cannot download layers, the installer tries the remaining
source. If both fail, fix the registry route or Engine proxy before installing.
