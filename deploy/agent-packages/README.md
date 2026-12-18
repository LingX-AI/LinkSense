# Agent package builder

`Publish Agent Packages` uses `deploy/docker/Dockerfile.agent-packages` and
`builder.lock.json`, not the product image baseline or
`deploy/docker/Dockerfile.runner`.

The lock pins the Node and Worker images used to compile native dependencies
and exercise the resulting archives. Update it only when the Agent packages
require a newer Node, libc, or base image. Product baseline maintenance remains
independent.

The workspace install covers Runner, adapter, and shared. The archive stages
compile the adapter and shared. The smoke stage compiles the Runner and uses
its `AgentPackages` installer to verify the signed manifest, download, cache
layout, extraction, and entry checks. It starts Codex, Pi, DeepSeek Harness,
and Claude Agent as the task user and runs the DeepSeek Harness runtime smoke
suite. AI SDK ships inside the Runner package and has no signed runtime archive.

The workflow builds the smoke image once per native architecture and copies
the tested archives from that image after the offline checks pass. The
standalone `agent-packages` target also exports the archives. The release
workflow scans the artifacts before signing, publishing, and mirroring them.

Main CI checks that these builder images match the currently verified Worker
runtime in `deploy/baselines/images.lock.json`. Updating that verified runtime
therefore requires updating this lock as a separate compatibility step; the
package release workflow itself does not run or depend on product baseline
maintenance.
