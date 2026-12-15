# Personal assistant MVP

The personal assistant is an opt-in, per-user workspace built on the existing LinkSense conversation, automation, notification, and Runner infrastructure. It does not add an external webhook, connector framework, team-shared memory, or a second Agent engine.

## Enable for internal validation

Set the same variable for the API and Runner and restart both services:

```dotenv
LINKSENSE_PERSONAL_ASSISTANT_ENABLED=true
```

The default is `false`. When disabled, the navigation item and public assistant routes are not registered, the frontend route returns to the ordinary task page, and assistant MCP modules are not exposed.

Apply the checked-in Prisma migration before enabling the feature:

```bash
pnpm prisma migrate deploy
```

Never replace this with `prisma db push` for an upgrade. New installations and upgrades use the same migration.

## Included workflows

- `/assistant` creates or resumes one pinned home conversation per user.
- The home conversation receives trusted assistant instructions through the existing conversation instruction channel; no Runner prompt pipeline was rewritten.
- `/assistant/todos` provides a private todo ledger with priority, due date, completion, deletion, and linked tasks.
- An unlinked todo can be dispatched once into a pinned LinkSense task. Repeated dispatch opens the existing link instead of creating duplicates.
- Four Core MCP tools (`assistant_todo_list`, `assistant_todo_create`, `assistant_todo_update`, and `assistant_todo_complete`) share the same service and ownership checks as the UI.
- Existing automation tools provide scheduled daily/weekly briefings and configured notification delivery.

The Runner broker requires the current conversation, active projection turn, and managed token. List is available in Default and Plan modes; writes require Default mode. The API independently verifies the active user, owned active conversation, running turn, and collaboration mode.

## Optional local Skills

Three importable Skill sources are provided under `packages/assistant-skills`:

- `assistant-core`
- `assistant-follow-up`
- `assistant-briefing`

They are deliberately not added to the global built-in Skill list. Import them through the existing capability management UI when explicit `$assistant-*` invocation is desired. The home conversation already contains a compact baseline of these workflows.

## API surface

- `POST /api/v1/assistant/bootstrap`
- `GET|POST /api/v1/assistant/todos`
- `PATCH|DELETE /api/v1/assistant/todos/:id`
- `POST /api/v1/assistant/todos/:id/complete`
- `POST /api/v1/assistant/todos/:id/dispatch`
- `POST /internal/assistant/execute` (Runner shared-secret boundary only)

Every todo query includes `ownerId`. Conversation links must reference an active, non-application conversation owned by the same user. There are no database foreign keys or cascade deletes, matching the project convention.

## Validation and acceptance

At minimum, verify:

1. Disabled-by-default behavior with no menu, public API, or MCP tools.
2. Idempotent home bootstrap and recovery after reload.
3. Todo create/list/update/complete/reopen/delete through both UI and tools.
4. Two-user isolation and rejection of another user's conversation link.
5. Plan-mode read-only behavior and running-turn authorization.
6. Todo dispatch creates one task and starts one turn; a repeated call is idempotent.
7. Scheduled briefing uses existing automations and notification targets.
8. Fresh installation and upgrade migration, typecheck, lint, tests, and production builds.

Phase two may add one generic verified inbound event contract and separate read-only adapters. External writes remain separate and require explicit human confirmation.
