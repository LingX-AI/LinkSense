import { relative, sep } from "node:path"
import { BaseSequencer, type TestSpecification } from "vitest/node"

// Median file durations from PR #175 (50004378946) and main (50005663000).
// Keep files at or above 8 s and use project medians for the rest. Weights include
// estimated per-file worker overhead from the runs' import, environment and setup times.
const measuredDurations = new Map([
  ["application/src/App.test.tsx", 12363],
  ["application/src/test/application/administration.test.tsx", 14106],
  ["application/src/test/application/artifacts.test.tsx", 11380],
  ["application/src/test/application/editing.test.tsx", 10848],
  ["application/src/test/application/new-task.test.tsx", 17749],
  ["application/src/test/application/planning.test.tsx", 18800],
  ["application/src/test/application/projects.test.tsx", 29186],
  ["application/src/test/application/sidebar.test.tsx", 22690],
  ["application/src/test/application/submission.test.tsx", 16320],
  ["application/src/test/application/task-actions.test.tsx", 12777],
  [
    "components/src/features/admin/image-generation-settings-form.test.tsx",
    19283,
  ],
  ["components/src/features/admin/model-channel-editors.test.tsx", 44810],
  ["components/src/features/admin/model-protocol-detection.test.tsx", 12455],
  ["components/src/features/admin/model-setup-flow.test.tsx", 16750],
  [
    "components/src/features/applications/application-create-publication.test.tsx",
    26227,
  ],
  [
    "components/src/features/applications/applications-workspace-panel.test.tsx",
    13908,
  ],
  [
    "components/src/features/conversations/conversation-composer.test.tsx",
    18344,
  ],
  ["components/src/features/conversations/conversation-thread.test.tsx", 18843],
  [
    "components/src/features/privacy-masking/privacy-masking-settings.test.tsx",
    10200,
  ],
  ["components/src/features/web-sites/web-sites.test.tsx", 11095],
  ["components/src/pages/admin-audit.test.tsx", 12272],
  ["components/src/pages/admin-required-fields.test.tsx", 10092],
  ["components/src/pages/conversation-pages.test.tsx", 35444],
  ["components/src/pages/knowledge-base-management.test.tsx", 15526],
  [
    "shared-components/src/features/admin/model-provider-settings-form.test.tsx",
    24373,
  ],
  ["shared-components/src/pages/admin-knowledge-base-page.test.tsx", 22844],
  ["shared-components/src/pages/admin-settings.test.tsx", 40174],
  ["shared-components/src/pages/capability-marketplace.test.tsx", 32351],
])

const medianDuration = new Map([
  ["application", 5790],
  ["components", 2618],
  ["node", 510],
  ["shared-components", 2261],
])

export default class CiTestSequencer extends BaseSequencer {
  async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const shard = this.ctx.config.shard
    if (!shard || shard.count === 1) return files

    const tests = files
      .map((file) => {
        const { name, config } = file.project
        const testPath = relative(config.root, file.moduleId)
          .split(sep)
          .join("/")
        const key = `${name}/${testPath}`
        return {
          file,
          key,
          duration:
            measuredDurations.get(key) ?? medianDuration.get(name) ?? 1000,
        }
      })
      .sort((a, b) => {
        if (a.duration !== b.duration) return b.duration - a.duration
        if (a.key < b.key) return -1
        if (a.key > b.key) return 1
        return 0
      })

    // Assign slower files first to the runner with the least estimated work.
    const shards: { files: TestSpecification[]; duration: number }[] =
      Array.from({ length: shard.count }, () => ({ files: [], duration: 0 }))
    for (const test of tests) {
      const next = shards.reduce((lightest, candidate) =>
        candidate.duration < lightest.duration ? candidate : lightest
      )
      next.files.push(test.file)
      next.duration += test.duration
    }
    return shards[shard.index - 1].files
  }
}
