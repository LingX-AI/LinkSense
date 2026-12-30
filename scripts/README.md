# Engineering scripts

English | [简体中文](./README.zh-CN.md)

From the repository root, run `pnpm dev` to start the development environment and `pnpm dev:stop` to stop it. See [package.json](../package.json) for other commands. To run a script directly, find its directory below.

| Directory | Purpose |
| --- | --- |
| [dev](dev/) | Development setup, process management, hot reload, and web formatting |
| [installer](installer/) | Installer packaging, terminal manager, cross-platform tests, and installation and upgrade checks |
| [deployment](deployment/) | Compose, production deployment controls, and service and task lifecycle checks |
| [images](images/) | Image baselines, build caches, dependency patches, and build artifact checks |
| [release](release/) | Release manifests, image assembly, publishing, mirroring, and source snapshots |
| [agents](agents/) | Agent package builds, distribution, and compatibility with earlier runtime versions |
| [runtime](runtime/) | Worker isolation, Codex, plugin, and session tests |
| [benchmarks](benchmarks/) | Response latency, knowledge base load, and startup cache measurements |
| [database](database/) | Database migration tests and application environment conversion |
| [security](security/) | Secret scanning, dependency audits, and image security policies |
| [repository](repository/) | Repository layout, contributors, licenses, README files, and CI checks |
| [fixtures](fixtures/) | Test models, test services, and legacy parsers |

## Running tests

Before running deployment tests for the first time, run `pnpm --filter '@linksense/ai-adapter...' build`. Some tests also require the Docker CLI, Compose, and Buildx.

- `pnpm test:deployment` runs all `*.test.mjs` files in this directory and its subdirectories. To test the conversation model fixture separately, run `node --test scripts/release-installation-smoke.test.mjs`.
- `uv run --no-project python -m unittest discover -s scripts/images -p 'test_patch_*.py'` runs the image patch tests.
- Full installation and upgrade checks start containers, write installation state, and restart services. Run them only in an isolated, disposable environment following the [release guide](../.github/RELEASING.md).

## Adding scripts

Choose a directory by purpose and keep related tests alongside the script. When adding installer platform tests, check both the [platform test list](installer/installer-platform-tests.mjs) and the [workflow path filters](../.github/workflows/installer-platforms.yml).

Some release and build scripts need stable paths at the top level. The [release workflow](../.github/workflows/release.yml) can check out source revisions that predate the workflow. The [image baseline](../deploy/baselines/tools/baseline-images.mjs) checks the paths and contents of selected scripts and `deploy/runtime`, where the font guide references `worker-fonts.test.mjs` directly. Before moving these files, verify that releases from older revisions still work and that the baseline fingerprint remains valid.
