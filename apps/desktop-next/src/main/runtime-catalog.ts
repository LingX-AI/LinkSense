import { agentCdnDomain, localRuntimeCdn, localRuntimeVersions, type AgentId } from '../shared/local-agents.ts'

export interface RuntimeAsset {
  directory: string
  executable: string
  format: 'tar' | 'zip' | 'binary'
  urls: readonly string[]
  mirror?: string
  bytes: number
  sha256: string
  tree?: string
}

// Digests come from the tagged GitHub Release assets and Anthropic's signed
// manifest.json. The optional tree pin covers the extracted CLI and all helpers.
export function runtimeAsset(
  agent: AgentId, platform: NodeJS.Platform = process.platform, arch: string = process.arch,
  domain = localRuntimeCdn,
): RuntimeAsset | null {
  const target = platform + '-' + arch
  if (target !== 'darwin-arm64' && target !== 'win32-x64') return null
  const mac = platform === 'darwin'
  const version = localRuntimeVersions[agent]
  const directory = [agent, version, target].join('-')
  const mirror = (file: string) => domain
    ? `https://${agentCdnDomain.parse(domain)}/linksense/agent-packages/desktop/${target}/${agent}/v${version}/${file}`
    : undefined
  switch (agent) {
    case 'codex': {
      const executable = mac ? 'aarch64-apple-darwin/bin/codex' : 'x86_64-pc-windows-msvc/bin/codex.exe'
      const filename = `codex-npm-${target}-${version}.tgz`
      return {
        directory, format: 'tar', executable: 'package/vendor/' + executable,
        mirror: mirror(filename),
        // GitHub's platform npm release includes the sandbox and code-mode helpers.
        // The registry publishes the identical archive and uses the same hash check.
        urls: [
          `https://github.com/openai/codex/releases/download/rust-v${version}/${filename}`,
          `https://registry.npmjs.org/@openai/codex/-/codex-${version}-${target}.tgz`,
        ],
        bytes: mac ? 141431477 : 165918406,
        sha256: mac ? '38ebfe0d774a57c9daa20db059291349f08ed8ef703497140551bd125da59131'
          : '1974a4c0f4d21b92f01a957c4f98b638abf82c98232c66830743048e4dcbffb1',
        tree: mac ? '46dd081e31875e70ea7cbe887290988f418e0d1415f63d5df2491876ab0194c5'
          : '43557048356db6ad3eb48678ac400af843555f1806b0f3d94e543b134d14da53',
      }
    }
    case 'pi': {
      const filename = mac ? 'pi-darwin-arm64.tar.gz' : 'pi-windows-x64.zip'
      return {
        directory, format: mac ? 'tar' : 'zip', executable: mac ? 'pi/pi' : 'pi.exe',
        mirror: mirror(filename),
        urls: [`https://github.com/earendil-works/pi/releases/download/v${version}/${filename}`],
        bytes: mac ? 48220918 : 62081072,
        sha256: mac ? 'f62b267c3f5a47b5cf2c560f883b599f530be1729e5a33b4df4769e9b32b1f8f'
          : 'ebfb395df6253aebf410f1efb27c8bc763d126b525f6a6b0adef6b952e5761cb',
        tree: mac ? 'a93e45140e782acceea1a90582f9434b1af6dc4c0f89090a944cf0114e9c24f0'
          : '6cda6f8f91aea38e682a3319b352bea1aa2c256cd79f8ea5982bec421a221256',
      }
    }
    case 'claude': {
      const executable = mac ? 'claude' : 'claude.exe'
      return {
        directory, format: 'binary', executable,
        mirror: mirror(executable),
        urls: [`https://downloads.claude.ai/claude-code-releases/${version}/${target}/${executable}`],
        bytes: mac ? 199011264 : 218504864,
        sha256: mac ? '64590d7d9d9c189d33fb3dfa58c5408eaf2a10fe556bd84155d95efaab46b60e'
          : '190a5fe1a2a0c76176cd4e387a2c3555220ca7acadda295d2d45cdbc562bd400',
      }
    }
    case 'dsh':
      // Upstream publishes Node packages, not a standalone desktop executable.
      return null
  }
}
