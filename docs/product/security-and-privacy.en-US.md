# LinkSense security and privacy

[简体中文](./security-and-privacy.zh-CN.md)

This guide helps organizational leaders, security teams, and administrators evaluate LinkSense. For a brief overview, see [LinkSense security at a glance](./security-one-pager.en-US.md). For setup instructions, see [Self-hosting and data boundaries](./secure-deployment.en-US.md).

**Your organization can inspect the source, host the system, control each user’s access, and choose where sensitive data is processed.** Administrators can trace key actions through audit records. In this guide, “local” means network, compute, and storage resources that your organization approves and controls. These can include your own servers or a private cloud. When a task runs on an internal server, data travels from the employee’s device to that server.

## Layer 1 — Source code review

LinkSense publishes its own code under [CPAL-1.0](../../LICENSE). Your technical team can find the source for the deployed release in the [public repository](https://github.com/LingX-AI/LinkSense) and inspect resource authorization, request forwarding, data storage, and auditing. See the [third-party notices](../../THIRD-PARTY-NOTICES.md) for other components. Review each external model provider’s terms and your organization’s agreements to determine how the provider retains and uses data.

## Layer 2 — Self-hosting

Run the workspace on your own infrastructure. Core includes tasks, applications, tools, and organization management. Full adds built-in knowledge base services for document parsing, indexing, and retrieval. Both support cloud models and compatible local chat models.

| Data | Main processing or storage location | What to verify |
| --- | --- | --- |
| Accounts, grants, task history, and audit events | Application database | Administrative access, backup locations, and retention policies |
| Attachments, task artifacts, and working files | Object storage and user work directories | Download permissions, snapshots, backups, and restored copies |
| Knowledge base documents and indexes | Object storage, document parsing, and retrieval services in Full | Which embedding, reranking, and image understanding models receive document excerpts, queries, or images |
| Model input and tool results | Task execution environment, model gateway, and services receiving the requests | What each decision model, inference model, and external tool receives and retains |

When automatic update checks are enabled, the server sends a random instance ID, current version, edition, runtime architecture, and operating system to the LinkSense update service to return the latest release and count instances without duplicates. Requests exclude accounts, tasks, files, and model settings. The service stores a keyed digest rather than the raw instance ID, never stores raw IP addresses, and deletes inactive instance records after 90 days. Disabling automatic checks stops automatic requests; an explicit manual check still sends one check.

For ordinary tasks, the user’s Worker is the execution isolation boundary. Tasks owned by the same user can access that user’s shared files. Ordinary execution allows outbound internet access and runs commands without individual approval. Web pages, attachments, and tool results can contain instructions that mislead an agent. Limit available tools, credential privileges, and network access. See the [execution boundaries](../../.github/SECURITY.md).

## Layer 3 — Access by user

Administrators manage accounts, roles, and groups. Resource owners and people with the appropriate management permissions can manage grants. The server evaluates account and resource status, ownership, and effective grants when deciding whether to allow access.

- **Individual grants** work well for temporary collaboration. Grant a member access to a specific knowledge base or application, then revoke the grant when the work ends.
- **Group grants** let teams share resources. A member can belong to several groups. After removing someone from one group, check their other groups and individual grants.
- **Check content access separately from administrative privileges.** Administrators can view knowledge base management information. The administrator role alone does not grant access to document contents, previews, or downloads.

For example, a member has both an individual grant and access through the Finance group. Revoking the individual grant leaves the group grant in effect. After revoking the last effective grant, verify that the member can no longer retrieve the material through the original link or a search tool. Previously downloaded copies remain subject to your organization’s policies.

See [roles and permissions](../../apps/docs/i18n/en-US/docusaurus-plugin-content-docs/current/admin-guide/roles.md), [user groups](../../apps/docs/i18n/en-US/docusaurus-plugin-content-docs/current/admin-guide/groups.md), and [knowledge base governance](../../apps/docs/i18n/en-US/docusaurus-plugin-content-docs/current/admin-guide/knowledge-governance.md).

## Layer 4 — Local processing of sensitive data

You can use internal services exclusively or allow cloud models for ordinary requests and route sensitive tasks to approved local models. In either deployment, verify where each service runs and whether it forwards data elsewhere.

### Using cloud and local models together

1. **Mask text.** When a user enables **Privacy masking**, the task model gateway applies rules to recognized secrets, personal information, and custom terms. Depending on the rule, the gateway can replace matches or block a request. It can restore known placeholders before the response reaches the runtime.
2. **Check sensitivity.** When an administrator enables **Sensitive data handling**, requests that need classification send the context under review to the configured decision service. Where both features apply, the gateway masks text first. Host the decision service in a trusted environment because it may still receive content that masking rules miss.
3. **Route the request.** Requests approved for external processing can proceed to the external model. When local processing is required, LinkSense uses an approved local model or waits for the user to choose one. Without approval to send data externally, a protected request can only run locally, wait, or be blocked. Requests already using an approved local model can run directly.

Both settings are off by default. Personal masking covers text sent through the applicable task model gateway. Task history and events retain their original content. Check automatic task naming, web search, image generation, and knowledge base embeddings separately. Both rules and model decisions can miss sensitive content. Switching to a local model cannot recall data already sent.

### Keeping data inside an approved boundary

Use a controlled environment from the first upload, indexing operation, and prompt. Block unapproved outbound connections at the network level. Include models, tools, storage, logs, and backups within the same boundary. A model name or local processing indicator identifies the selected model. Verify the actual processing location using service and network records.

## Tracing key actions

| Question | Where to look | What you can verify |
| --- | --- | --- |
| Who changed permissions or security policy? | Settings → Audit logs → Permanent audit log | Filter by time, actor, target, action, and result. Look up changes to sensitive data settings and check the current configuration in the admin settings. |
| Who ran a task and what happened? | Audit logs → Task execution metadata | Redacted summaries of task status, capability names, and file counts |
| What remains after a task is deleted? | Audit logs → Deleted-task artifacts | Counts, sizes, whether checksums are present, and deletion times. Content download and recovery are unavailable. |
| Where did a model process a request? | Usage analytics, task routing records, model gateway logs, and destination service records | Check model and workload totals in Usage analytics. Authorized staff can correlate individual service records by time, task, turn, or request ID and compare them with outbound network logs. |

To trace an action in scope, identify the actor, time, target, action, and outcome. Include denied and failed operations in the review. Authorized administrators can export audit records as CSV. Restrict access to logs and exports. Keep message content, full tool arguments, secrets, and raw third-party responses out of these records. Some entries contain restricted metadata such as source IP addresses and browser information.

Permanent administrative audit records, task execution data, personal masking activity, and infrastructure logs are managed separately. Define retention periods, authorized readers, and deletion procedures for each. Deleting a business record does not establish that related audit records, backups, or copies held by external recipients have also been deleted.

See [Audit logs](../../apps/docs/i18n/en-US/docusaurus-plugin-content-docs/current/admin-guide/audit.md) and [Usage analytics](../../apps/docs/i18n/en-US/docusaurus-plugin-content-docs/current/admin-guide/usage.md). This guide describes product capabilities and deployment responsibilities. It does not certify the security of a deployment. Report suspected vulnerabilities privately under the [security policy](../../.github/SECURITY.md) and omit real business data and credentials.
