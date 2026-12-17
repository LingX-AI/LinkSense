# Agent package builder

`Publish Agent Packages` uses `deploy/docker/Dockerfile.agent-packages` and
`builder.lock.json`, not the product image baseline or
`deploy/docker/Dockerfile.runner`.

The lock pins the Node and Worker images used to compile native dependencies
and exercise the resulting archives. Update it only when the Agent packages
require a newer Node, libc, or base image. Product baseline maintenance remains
independent.

The package build does not copy or build `apps/runner`. A separate smoke-only
consumer stage uses the Runner's actual `AgentPackages` installer to verify the
signed manifest, download, cache layout, extraction, and entry checks. The
workflow builds `agent-packages` for both architectures and runs that `smoke`
target on each native runner. It also starts Codex, Pi, and DeepSeek Harness as
the task user and runs the DeepSeek Harness runtime smoke suite. Signing,
GitHub Release creation, OSS mirroring, and CDN verification stay in the
release workflow.

Main CI checks that these builder images match the currently verified Worker
runtime in `deploy/baselines/images.lock.json`. Updating that verified runtime
therefore requires updating this lock as a separate compatibility step; the
package release workflow itself does not run or depend on product baseline
maintenance.
