# Voluntary deployment statistics

Administrators can opt in during initialization or in **System settings → Privacy and statistics**. Existing deployments remain off. One administrator can claim the invitation, and closing it leaves the deployment off. The setup wizard allows withdrawal before any model is configured. The update checker is independent.

See the [service protocol](https://github.com/LingX-AI/linksense-stats/blob/main/docs/protocol.md) for fields, counting rules and retention. The dashboard displays participating deployments. It cannot measure all installations or individual users.

## Deployment and recovery

1. Verify the receiving service and its public privacy notice first. Upgrade the API before the Web client. An absent `telemetry_available` capability hides the initialization option and omits its request field. No schema migration, seed or change to existing accounts is needed.
2. Follow the [manager instructions](../../deploy/release/MANAGER.md#community-statistics) to enforce the opt-out on **every** replica. Without a valid dedicated state directory, the API also disables reporting. On a bare host, set `LINKSENSE_TELEMETRY_STATE_DIR` to an absolute, API-owned private directory outside the user-data tree. Use mode `0700`, share it across replicas of the same deployment and exclude it from database backups.
3. The encrypted system setting and independent volume marker must agree. For a move, start with reporting disabled, verify the binding is invalid, then let an administrator reconfirm. Keep the original master key and stored receipt. An independent installation needs its own database and volume. Never run a full clone with reporting enabled.
4. Withdrawal commits the local stop before it requests remote deletion. If remote deletion is unconfirmed, retry from settings when connected. A deployment ban also blocks deletion requests. When the volume was unavailable during withdrawal, keep the ban in force during recovery until the old marker is invalidated. Restoring both the old database and matching volume can restore an old decision.

## Acceptance evidence

The following checks use disposable data. The [service](https://github.com/LingX-AI/linksense-stats/blob/main/docs/acceptance.md) and [dashboard](https://github.com/LingX-AI/linksense-stats/pull/1) have separate acceptance records.

| Case | Local check and result | Remaining release check |
| --- | --- | --- |
| B01 | Missing and false choices gave zero requests after restart. Two concurrent initializations produced one administrator. Credential and initialization rejection tests passed. | Repeat in installed Core and Full. |
| B02 | A committed choice registered before model setup. The request matched the administrator preview. After a simulated model failure the setup page still allowed withdrawal. | Exercise an installed instance behind an unavailable network. |
| B03 | Missing and null decisions stayed off. Concurrent claims had one winner. A stale choice was rejected. Escape, dismissal and update priority were checked. | Check a populated upgrade. |
| B04 | Fastify refused anonymous, non-admin, disabled and malformed requests. Active administrators could update and read the result. Audit tests cover unsuccessful binding and renewed consent. | Verify access through the deployed gateway. |
| B05 | Two schedulers shared a database, Redis and one deployment directory. One registration and one heartbeat were observed after advancing the clock a day. Local Worker totals and 30-day activity changed from 1/1 to 1/0 to 1/1 across withdrawal and renewed consent. Pending registration cancellation and deferred deletion were tested. | Observe real replicas across container replacement. |
| B06 | Enforced opt-out blocked updates and outgoing requests. Reattaching a detached directory after a ban did not restart reporting. | Verify configuration and egress on all installed replicas. |
| B07 | Redirects, rate limits, malformed responses and server errors left the decision retryable. Offline periods did not accumulate reports. | Check real network timeouts and normal product operations together. |
| C01–C03 | Rendered Compose for Core, Full and production. Script tests cover host detection, policy preservation, legacy tools, repair, conversion, keep-data uninstall and ownership checks. | Run published v0.3.16 and the latest previous release through both CLI and manager upgrades to actual candidate images. Check login, old settings, tasks and API volume permissions on the target platforms. |
| C04–C05 | A database-only restore after withdrawal did not resume sending. Read-only markers stopped reports. Two isolated databases and a fresh reinstall with independent directories produced distinct identities. Each first opt-in raised the shared local total by one. | Verify the same behavior during real volume migration and clone isolation. |
| C06 | Integration requests were routed to local workerd/D1. Development and smoke configurations enforce a ban. | Independently block production statistics egress and inspect the candidate and staging networks. |
| D04 | Browser previews of product components with local responses covered 390 and 1440 CSS pixels, all six settings locales, initialization, invitation, setup withdrawal, offline removal and retry. | Check installed clients with the real gateway. |
| D05–D06 | [Homepage previews](https://github.com/LingX-AI/linksense-doc/pull/4) used sample data. README tests checked localized links and both image sources. The product client exercised the local Worker contract. | Verify public reachability, two successive real snapshots, badges, cache delays and GitHub rendering. Verify Gitee separately after manual synchronization. |

## Repeat the checks

Use Node 24, the pinned pnpm version, generated Prisma client and the workspace build. Run `pnpm --filter @linksense/api test test/telemetry.test.ts test/auth.repository.test.ts test/auth.service.test.ts test/config.test.ts test/index.test.ts`. The [API tests](../../apps/api/test/telemetry.test.ts) inject a local transport and advance a controlled clock. Run `pnpm --filter @linksense/web exec vitest run --maxWorkers=2 --changed origin/main` for an unmerged branch. Run `pnpm test:deployment` with the Docker CLI and Compose plugin for configuration checks.

For the cross-repository check, use a disposable PostgreSQL database with all migrations applied and a dedicated Redis instance. Build the statistics Worker from its own repository. Apply its migrations to an isolated Miniflare D1 binding and inject a `StatisticsClient` transport that only dispatches to that local Worker. Start two schedulers against the same database and state directory. Check the request methods and counts, trigger aggregation after each transition, and inspect the summary. Never log authorization headers, private identifiers or request bodies.
