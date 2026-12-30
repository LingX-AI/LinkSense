# Independent image baselines

`Maintain image baselines` builds the expensive environment independently of
product versions on GitHub-hosted native AMD64 and ARM64 runners. It stores the
images in GHCR; no additional server is required. Dispatch it from `main` after
CI and Security have passed, using the configured `LINKSENSE_RELEASE_ACTOR`.
It never creates a product Git tag or GitHub Release.

The four runtime packages contain Node/pnpm, API document-conversion tools,
Nginx, and the Worker environment respectively. The Worker baseline includes
Python and Node libraries, Chromium, native build tools and fonts. The release
Worker includes the AI Adapter. The Controller verifies the selected Codex, Pi,
DeepSeek Harness, or Claude Agent package and mounts it read-only; AI SDK runs
from the Runner package. The API and Worker share the same
LibreOffice and CJK font layer so a cold pull downloads these packages once.
Maintenance builds Node, API and Worker together on each native runner and
verifies the shared layer digest before accepting the indexes. The six vendor
derivatives retain their existing patches, licenses and native startup checks. External SILO and
BusyBox references are resolved once to dual-architecture index digests.

The Full edition's Docling image repacks the pinned CPU distribution into
system, Python and offline model layers. It includes the Transformers layout
model, accurate TableFormer and RapidOCR for LinkSense's standard conversion
pipeline. It omits Ray, EasyOCR, the alternative ONNX layout and fast table
models, and the figure classifier. When changing the API's conversion options,
check the [request tests](../../apps/api/test/docling-hybrid.test.ts) and
[model selection](../hardened/Dockerfile.docling) together. Maintenance loads
the models on both architectures in a read-only container without network
access. The Full release test then exercises conversion and retrieval.

Every candidate receives SBOM/provenance metadata. Acceptance requires both
architecture security gates, preservation of existing storage objects and
identities, and anonymous availability of every referenced image. Maintenance
scans the runtime images using the existing 13-role gate: API/Web/Worker map to
their runtimes, and Migrate/Runner map to the Node runtime. These are baseline
scans, not a replacement for scanning the final application images at release.

Vulnerability admission follows [the image security policy](../security/README.md).
External vendor and environment findings remain in the reports but do not block
maintenance or product publication. Final application findings are attributed
to immutable baseline layers; HIGH/CRITICAL findings introduced by application
layers still block. Invalid scans, unavailable images, functional failures and
storage preservation failures remain blocking.

Only a successful maintenance run produces `verified-baseline/images.lock.json`.
Commit that descriptor when adopting the baseline. It records immutable image
references, source commit, maintenance run and the complete environment recipe
fingerprint. Changes to environment dependency locks, fonts, runtime recipes or
vendor patches require a new verified baseline. After adopting the Codex-free
baseline, changes to the pinned CLI and Agent Runtime use the
[independent Worker release](../../.github/RELEASING.md#独立发布-agent-runtime).

```sh
gh workflow run maintain-baselines.yml --ref main --repo LingX-AI/LinkSense
gh run download RUN_ID --name verified-baseline --dir /absolute/empty/directory \
  --repo LingX-AI/LinkSense
pnpm --dir deploy/baselines/tools install --prod --frozen-lockfile --ignore-workspace
node deploy/baselines/tools/baseline-images.mjs verify /absolute/empty/directory/images.lock.json
node deploy/baselines/tools/baseline-images.mjs verify-proof /absolute/empty/directory/images.lock.json
```

When adopting that verified descriptor, save it as
`deploy/baselines/images.lock.json`, then run
`node scripts/images/baseline-adoption.mjs --write` and commit both the descriptor and
the mechanically synchronized Docker defaults. `--check` verifies that direct
source builds and daily release build arguments refer to the same images.

Never adopt an unverified candidate, use mutable `latest` references, overwrite
a product release, or remove runtime functionality to make a baseline pass.
Temporary registry failures can use **Re-run failed jobs** while intermediate
artifacts are valid. A new environment recipe requires a new source commit and
baseline maintenance; it cannot be silently rebuilt during an application
release. External vulnerability findings alone do not require maintenance.

Recipe maintenance is a two-phase change. Source CI first checks that the
committed Docker defaults still match the recorded baseline, and tests the
strict recipe-admission checks with isolated fixtures. It does not require a
new baseline before the maintenance workflow can build it. Application builds
and release preparation still require `baseline-adoption.mjs --check` and the
exact current recipe fingerprint: maintain the new images, adopt their verified
descriptor, pass CI and Security again, and only then publish the product.

Worker supervisor capability changes are application changes, not environment
recipe changes. Rebuild both the Runner controller and Worker application
images, and recreate existing Worker containers so their creation-time
capability policy is updated. Keep all user data volumes. The supervisor needs
`SETPCAP` in the container allowance and its inheritable/ambient sets to clear
task capability bounding sets; tasks must still have all five sets cleared.
The release and native image gates exercise this actual supervisor-to-task
chain using `pnpm test:runtime:worker-isolation <local-worker-image>`.
