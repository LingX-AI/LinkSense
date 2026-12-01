# Third-party deployment components

Desktop packages additionally bundle Node.js 24.22.1 (MIT and its bundled
third-party notices), OpenAI Codex 0.170.0 (Apache-2.0), and
vercel-labs/agent-desktop 1.3.1 (Apache-2.0). Their license texts are shipped
with the desktop runtime. The exact upstream release URLs and archive SHA-256
checksums are pinned in `apps/desktop/desktop-resources.json`; the generated
runtime manifest also records the extracted executable checksums. Windows
packages include Codex's native command runner and sandbox setup helpers.

LinkSense-owned source code is licensed under [CPAL-1.0](./LICENSE). The
standalone images below are developed by third parties and retain their own
licenses. LinkSense does not relicense them under CPAL-1.0. The release installer
pulls the upstream server and BusyBox images and the LinkSense-hardened
derivatives of the other components; the immutable image digests
in each release manifest identify the exact images installed. The tags below
describe the versions selected in `deploy/baselines/upstream-images.json`.
The independently maintained environment and service baselines are frozen in
`deploy/baselines/images.lock.json`; daily application releases reuse their
verified digests without rebuilding the third-party components.

| Component | Release image tag | Profile | Upstream license |
| --- | --- | --- | --- |
| PostgreSQL | `docker.io/library/postgres:16-alpine` | Core and Full | [PostgreSQL License](https://www.postgresql.org/about/licence/) |
| Redis Community Edition | `docker.io/library/redis:7.4-alpine` | Core and Full | [RSALv2 or SSPLv1](https://redis.io/legal/licenses/) |
| MinIO-compatible SILO server | `docker.io/pgsty/silo:RELEASE.2026-09-16T00-00-00Z-distroless` | Core and Full | [AGPLv3](https://github.com/pgsty/silo/blob/RELEASE.2026-09-16T00-00-00Z/LICENSE) |
| SILO `mcli` client | `docker.io/pgsty/silo:RELEASE.2026-09-16T00-00-00Z` | Core and Full, setup | [AGPLv3](https://github.com/pgsty/mc/blob/master/LICENSE) |
| BusyBox | `docker.io/library/busybox:1.37.0` | Core and Full, setup | [GPLv2](https://www.busybox.net/license.html) |
| nginx | `docker.io/library/nginx:1.30-alpine` | Core and Full | [BSD 2-Clause](https://nginx.org/LICENSE) |
| Elasticsearch official distribution | `docker.elastic.co/elasticsearch/elasticsearch-wolfi:8.19.22` | Full | [Elastic License 2.0](https://www.elastic.co/licensing/elastic-license) |
| Docling Serve (CPU) | `quay.io/docling-project/docling-serve-cpu:v1.40.0` | Full | [MIT](https://github.com/docling-project/docling-serve/blob/v1.40.0/LICENSE) |

Redis 7.4 is source-available under RSALv2 or SSPLv1, rather than an
OSI-approved open-source license. The AGPLv3 option added to some Elasticsearch
**source code** does not change the license of the official distribution used
here: Elastic states that its default distribution remains under ELv2. MinIO
server and `mc` are separate AGPLv3 programs. Their licenses do not, solely by
being run as separate services, change the license of LinkSense-owned source.

The Full release also downloads the Qwen3-Embedding-4B tokenizer files pinned
in the repository's `deploy/release/tokenizer.lock.json`, which records an
Apache-2.0 license and the exact upstream revision.

Object storage uses the maintained [PGSTY SILO fork](https://github.com/pgsty/silo).
It retains the MinIO S3 protocol, configuration variables and on-disk data format.
The distroless server uses its native health check; initialization uses a separate
Alpine image containing the vendor's `mcli` binary. This is a third-party fork.

LinkSense publishes six patched derivative images under its GHCR namespace.
Its migration and Worker distributions also curate pnpm/npm bundled libraries
from integrity-locked upstream packages: http-cache-semantics 4.3.0,
brace-expansion 5.0.11 (with balanced-match 4.0.4), and undici 6.28.1.
Complete code and upstream licenses are retained; the base CLI versions are
unchanged. The reproducible build inputs are in `deploy/runtime/tooling-security`.
Their Dockerfiles are in `deploy/hardened/`: system packages receive vendor
security updates, PostgreSQL's gosu 1.19 is rebuilt with Go 1.27.1, Elasticsearch
8.19.22 receives checksum-pinned Jackson 2.21.7 and jsoup 1.23.2 bytecode, and
Docling Serve uses the RQ backend and includes the contextualized table-token
and heading-context chunking fixes from
[Docling Core 2.108.0](https://github.com/docling-project/docling-core/releases/tag/v2.108.0).
Original component licenses and notices remain in the images. The modified
Elasticsearch binaries retain ELv2 terms. No application data or database
migration is altered by these packaging changes.

This list covers the top-level third-party images selected by the release
scripts, not every package inside those images or the LinkSense images. Review
the upstream terms for your distribution and deployment model, especially if
you modify or redistribute an upstream image or provide one of its services
directly to others. The release manifest and the software inside each image
remain the authority for the exact installed version and its notices.

## React Bits interface effects

The card spotlight decoration in `apps/web/src/components/ui/card-spotlight.ts`
and its stylesheet adapts React Bits SpotlightCard at commit
[`e12c22192ac7b4b452c5e2feb9b586d74765d696`](https://github.com/DavidHDev/react-bits/blob/e12c22192ac7b4b452c5e2feb9b586d74765d696/src/ts-tailwind/Components/SpotlightCard/SpotlightCard.tsx).
Copyright (c) 2026 David Haz. It retains the upstream MIT + Commons Clause terms,
which are included in [the shipped notice](apps/web/public/licenses/react-bits.txt)
and served at `/licenses/react-bits.txt`. It is part of the LinkSense interface;
it is not added to downloadable application, plugin or site templates. These
third-party portions are not relicensed under CPAL-1.0.
