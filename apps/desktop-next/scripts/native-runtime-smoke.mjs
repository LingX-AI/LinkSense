// Drive the real worker through the desktop's isolated, authenticated Provider gateway.
process.argv[2] ??= 'codex'
await import('./shared-provider-gui-smoke.mjs')
