---
title: Check for and install LinkSense updates
description: Review official releases, schedule maintenance, and run a safe upgrade on the deployment host.
---

# Check for and install LinkSense updates

:::info Administrator action
Go to **Settings → System update**. The web page checks and displays versions; it never downloads or installs an update silently.
:::

## Check version status

Automatic update checks are enabled by default. The page checks official LinkSense releases and shows the current and latest versions, check time, publication time, and release notes. Select **Check now** to refresh or open the GitHub release page for complete information.

Turning off **Check for updates automatically** stops automatic requests; manual **Check now** remains available. A failed check does not affect other product features. LinkSense distinguishes an unavailable update service, rate limiting, and an unrecognized response. Repair server egress or wait for the limit to clear before retrying.

Administrators see a product notice when an update is available. Dismissing it applies only to that administrator and release; a later release displays a new notice.

## Prepare for the upgrade

1. Read release notes from the current version through the target version.
2. Schedule a low-traffic window and notify users under **System settings → System maintenance**.
3. Verify disk capacity, Docker services, and the PostgreSQL backup location on the host.
4. Wait for or stop tasks that should not span the upgrade and make sure an administrator can still open System health.

## Run on the deployment host

Linux:

```bash
curl -fsSL https://linksense.org/raw/LingX-AI/linksense/main/deploy/install/upgrade.sh | sudo sh
```

macOS (do not use `sudo`):

```bash
curl -fsSL https://linksense.org/raw/LingX-AI/linksense/main/deploy/install/upgrade.sh | sh
```

The script detects Core or Full, waits for running tasks, and creates and verifies a PostgreSQL backup before database migration. Save the backup location printed by the script. A failure after migration begins does not automatically roll back the database.

## Instances deployed from main

Instances using `deploy/production/deploy-production.sh` switch versions without waiting for tasks to finish. Images build first; maintenance and task shutdown begin afterwards. Existing conversations and files are retained. Unfinished and queued requests are not replayed automatically: users should review actual progress before continuing manually. Messages already sent or other external changes are not undone.

Task shutdown uses a short shared grace period rather than a separate wait for every task. Backups, migration approval and health checks remain required. If shutdown or task-state persistence fails, deployment reports an error and keeps maintenance enabled. Resolve the error and rerun deployment instead of restarting the previous services directly.

## Verify after upgrading

Open **System health** and verify API, database, Redis, storage, Runner, knowledge parsing, and search. Run one minimal task to check the execution path. Then end maintenance early or let the window expire.

If upgrading fails, retain the terminal output and backup location for a deployment operator. Do not repeatedly rerun the script before confirming database state.
