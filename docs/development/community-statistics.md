# Automatic update check reporting

**Check for updates automatically** defaults to on for fresh installations and
upgrades without a saved setting. The administrator web app requests update
status on load and every 30 minutes while active. The API checks for a release
when the cache is due. There is no background heartbeat, so unattended
deployments can be absent from recent activity. Turning off automatic checks
still allows **Check now**, which sends the same fields and also counts.

When a check runs, the API sends the random deployment instance ID, current
version, edition, runtime architecture and operating system to
`https://linksense.org/api/update/check/` (trailing slash required; redirects are
refused). The request contains no account,
organization, task, file or model configuration. The instance ID is generated
once and stored in the existing system settings record.

The website validates the strict request body, returns the latest GitHub
release and records the deployment using a keyed HMAC digest of the instance ID.
It stores the edition, version, architecture, operating system, first contact
and last contact. It does not store the raw instance ID, raw IP address,
request body history or individual update checks. Repeated checks from the same
deployment update its last-contact row instead of creating another deployment.
Inactive rows are deleted by the 15-minute `cleanup` after 90 days, while a
separate `update_dedup` HMAC digest prevents recounting the instance in
`daily`/`total` if it returns. Only first-time counts use `STATS_DAILY_LIMIT`.
The previous opt-in registration used a different identity. Check the legacy
total before release because an existing registration can count again on upgrade.

To prevent development, test and CI instances from polluting production
statistics, the API forces update checks off when `NODE_ENV !== "production"`,
`CI` or `VITEST` is set, or `LINKSENSE_UPDATE_CHECK_DISABLED=true` is configured.

The website caches successful checks for five minutes. During an upstream
outage it can reuse the last successful result for up to ten minutes in total.
The API uses Redis to defer the next automatic check for six hours on success
or five minutes on failure. A later web request triggers the next check.

## Verification

Use Node 24 and the pinned pnpm version:

```sh
pnpm --filter @linksense/api exec vitest run \
  test/system-update-checker.test.ts \
  test/system.update-settings.test.ts \
  test/system.routes.test.ts \
  test/config.test.ts
pnpm --filter @linksense/web exec vitest run \
  src/features/admin/system-update.test.tsx \
  src/features/admin/system-update-notice.test.tsx \
  src/i18n.test.ts
node --test scripts/installer/installer-host.test.mjs \
  scripts/installer/prepare-manager-bootstrap.test.mjs
```

In the `linksense-doc` repository, run:

```sh
pnpm test
pnpm typecheck
```
