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

type DesktopPins = Record<'darwin-arm64' | 'win32-x64', Pick<RuntimeAsset, 'bytes' | 'sha256' | 'tree'>>

// Pins are keyed by release so a change to the Adapter target requires matching archive metadata.
// Older verified releases remain valid cache candidates; downloads always use the Adapter target.
const desktopPins: {
  [A in Exclude<AgentId, 'dsh'>]: Record<(typeof localRuntimeVersions)[A], DesktopPins> & Record<string, DesktopPins>
} = {
  codex: {
    '0.178.0': {
      'darwin-arm64': {
        bytes: 144187423,
        sha256: 'e373d2a57b44c972dc8083d9d722e53a0276528c7e0291f3b44de6ca019dbcf9',
        tree: '548cbb64c878cf8008e9195d7c4f5987cdebb26eb292bbbcc9cb71a826b6b000',
      },
      'win32-x64': {
        bytes: 169649929,
        sha256: 'f46df8a75169eb560dc97aad9d1d70dd25a485a92327d876e22920607ea4f440',
        tree: '0686b1eac64c89c6c2845979a534159571a2a077e6109f0625ad9b0f6cd150dc',
      },
    },
    '0.177.4': {
      'darwin-arm64': {
        bytes: 141431477,
        sha256: '38ebfe0d774a57c9daa20db059291349f08ed8ef703497140551bd125da59131',
        tree: '46dd081e31875e70ea7cbe887290988f418e0d1415f63d5df2491876ab0194c5',
      },
      'win32-x64': {
        bytes: 165918406,
        sha256: '1974a4c0f4d21b92f01a957c4f98b638abf82c98232c66830743048e4dcbffb1',
        tree: '43557048356db6ad3eb48678ac400af843555f1806b0f3d94e543b134d14da53',
      },
    },
  },
  pi: {
    '1.10.0': {
      'darwin-arm64': {
        bytes: 48220918,
        sha256: 'f62b267c3f5a47b5cf2c560f883b599f530be1729e5a33b4df4769e9b32b1f8f',
        tree: 'a93e45140e782acceea1a90582f9434b1af6dc4c0f89090a944cf0114e9c24f0',
      },
      'win32-x64': {
        bytes: 62081072,
        sha256: 'ebfb395df6253aebf410f1efb27c8bc763d126b525f6a6b0adef6b952e5761cb',
        tree: '6cda6f8f91aea38e682a3319b352bea1aa2c256cd79f8ea5982bec421a221256',
      },
    },
  },
  claude: {
    '2.1.257': {
      'darwin-arm64': {
        bytes: 199011264,
        sha256: '64590d7d9d9c189d33fb3dfa58c5408eaf2a10fe556bd84155d95efaab46b60e',
      },
      'win32-x64': {
        bytes: 218504864,
        sha256: '190a5fe1a2a0c76176cd4e387a2c3555220ca7acadda295d2d45cdbc562bd400',
      },
    },
  },
}

export function runtimeCacheVersions(agent: AgentId): string[] {
  if (agent === 'dsh') return []
  const current = localRuntimeVersions[agent]
  return [current, ...Object.keys(desktopPins[agent]).filter(version => version !== current)]
}

// Digests come from the tagged GitHub Release assets and Anthropic's signed
// manifest.json. The optional tree pin covers the extracted CLI and all helpers.
export function runtimeAsset(
  agent: AgentId, platform: NodeJS.Platform = process.platform, arch: string = process.arch,
  domain = localRuntimeCdn,
): RuntimeAsset | null {
  const target = platform + '-' + arch
  if (target !== 'darwin-arm64' && target !== 'win32-x64') return null
  // DeepSeek Harness publishes Node packages, not a standalone desktop executable.
  if (agent === 'dsh') return null
  const mac = platform === 'darwin'
  const version = localRuntimeVersions[agent]
  const pin = desktopPins[agent][version]?.[target]
  if (!pin) throw new Error('RUNTIME_INTEGRITY')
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
        ...pin,
      }
    }
    case 'pi': {
      const filename = mac ? 'pi-darwin-arm64.tar.gz' : 'pi-windows-x64.zip'
      return {
        directory, format: mac ? 'tar' : 'zip', executable: mac ? 'pi/pi' : 'pi.exe',
        mirror: mirror(filename),
        urls: [`https://github.com/earendil-works/pi/releases/download/v${version}/${filename}`],
        ...pin,
      }
    }
    case 'claude': {
      const executable = mac ? 'claude' : 'claude.exe'
      return {
        directory, format: 'binary', executable,
        mirror: mirror(executable),
        urls: [`https://downloads.claude.ai/claude-code-releases/${version}/${target}/${executable}`],
        ...pin,
      }
    }
  }
}
