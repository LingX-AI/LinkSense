import { agentCdnDomain, localRuntimeCdn, localRuntimeVersions, requiresCli, type CliAgent, type AgentId } from '../shared/local-agents.ts'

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
  [A in CliAgent]: Record<(typeof localRuntimeVersions)[A], DesktopPins> & Record<string, DesktopPins>
} = {
  codex: {
    '0.179.0': {
      'darwin-arm64': {
        bytes: 146070789,
        sha256: '0877c27c872a62c2eddf45f7d55653fea678608c65bf58393450a11d54eaf93f',
        tree: 'fcec10e3aee126190f6b9c5f83b15c2b4e336376f8f167a1d60ef9b0e3ca8810',
      },
      'win32-x64': {
        bytes: 171569812,
        sha256: 'af7baa2ba1106e278cb26da29cb6e3f9b7fc8d358e6ed5363aa3a50313889799',
        tree: '485ff2f33610b74135cf5152b87ef29eb3a13aeb16180b2f1668f68724dd7a1c',
      },
    },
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
  claude: {
    '2.1.353': {
      'darwin-arm64': {
        bytes: 337297328,
        sha256: 'c4b5965ddbc5a048f030e4a4ffc7afe572c85de113ecaf26f1ed1dbe2b125de5',
      },
      'win32-x64': {
        bytes: 326468768,
        sha256: '133e0a0bcd1da2ce0184474e050d8976e76b8697e499b46b537adb4af905c9db',
      },
    },
    '2.1.352': {
      'darwin-arm64': {
        bytes: 332306800,
        sha256: '366bea1a9845844a54b928f99fb746a1c1924c3eaceac684b9f601e7a65d5148',
      },
      'win32-x64': {
        bytes: 321807008,
        sha256: '4302cbd6697cfa9e0d91c268092968c0b1b0b4e4a3865000d87e0d8c8381a7e7',
      },
    },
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
  if (!requiresCli(agent)) return []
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
  if (!requiresCli(agent)) return null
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
