# Self-hosting LinkSense and defining data boundaries

[简体中文](./secure-deployment.zh-CN.md)

**Decide which data may go to external services before choosing models and network rules.** Core and Full determine whether your installation includes built-in knowledge base services. The options below determine which services may receive data. Either option works with Core or Full.

| Decision | Option A · Allow cloud models | Option B · Use internal services only |
| --- | --- | --- |
| When to use it | Your organization allows specific providers to process selected content | Designated business data must stay within an approved network |
| Inference | Cloud models, with optional local models for sensitive tasks | Internal models only, including auxiliary models |
| Network policy | Allow only approved services and verify what each receives | Deny outbound traffic by default and allow only necessary internal dependencies |
| External features | Approve search, connectors, and other services individually | Use internal alternatives or disable features. Some workflows require internet access. |
| Acceptance criteria | Destinations and content match approvals. Sensitive requests take the intended route. | Workflows run internally. No unapproved outbound connection succeeds during normal operation or failures. |

## Prepare for either deployment

1. **Define the scope.** List task entry points, data types, approved recipients, and owners. Locate the browsers, execution environments, storage, logs, backups, and model services involved. Prepare synthetic test data.
2. **Install LinkSense.** On a Docker host that meets the [resource requirements](../../README.md), choose Core or Full in the [terminal installer](../../deploy/release/MANAGER.md). Record the release and image digests. Version checks, downloads, and image pulls may require internet access. Arrange approved download and update channels in advance for restricted environments. An internal runtime can still require network access during installation.
3. **Initialize the instance.** Have the first administrator complete [initial setup](../../Install.md#choose-the-default-agent-after-installation). Configure models and networking for your chosen option before introducing real data. Set up HTTPS, restrict administrative access, protect credentials and the encryption master key, and review access to volumes and backups.
4. **Check resource permissions.** Create test accounts A and B. Grant A access to a test resource. Confirm that A can access it and B cannot. Revoke all effective grants for A and confirm the next request is denied. Use a restricted knowledge base in Full or a shared application in Core.

## Option A — Self-host LinkSense and allow cloud models

### Configure cloud processing

1. Under **Settings → Model settings**, add an approved channel. Verify the provider, region, Base URL, and protocol. Enter credentials in the admin interface, add and test a chat model, then select the default. Verify the actual recipients for automatic task naming, memory extraction, knowledge base processing, and multimedia features.
2. Allow outbound connections only to approved services. For each external service, document permitted data types, purpose, retention terms, and how to disable it. Search, MCP, email, and other tools can send content independently.
3. For text protection, open **Settings → Privacy masking**. Select rules and preview replacements or blocking with synthetic examples. Enable masking and save. This leaves stored task content unchanged.

### Route sensitive tasks to local models

First add a working internal chat model in Model settings. Set up a decision service with a System One compatible interface on a trusted network. It receives the task context under review. If the instance has only cloud models, keep data that must stay internal out of that instance.

1. In the administration section of Settings, open **Sensitive data handling** (`/admin/sensitive-data`). Turn on **Enable sensitive data handling**. Select local models whose service addresses you have verified and choose a default local model.
2. Enter the decision model service URL, model ID, and any required credentials. Use **Custom detection prompt** to add organization rules, such as requiring internal processing for employee compensation details.
3. Under **When to check**, select a timing option and save. For tasks that read files, knowledge base content, or tool results, choose **Before each request to an external model**. With **At the start of each turn**, the initial approval can cover material retrieved later in the same turn.
4. Members can open their personal **Sensitive data handling** page (`/settings/sensitive-data`) and choose **Ask every time** or **Use the default model**. This preference applies when several models are available. LinkSense can select a single eligible model directly.

**Verify the routing.** Create separate ordinary and sensitive test tasks. Confirm that an ordinary request reaches the approved cloud test service. Have the second task read a file with synthetic payroll data. Confirm that the internal service handles the sensitive request and the external test service receives none of the protected content. Test a decision service timeout and a change to the local channel address. Verify that protected requests never fall back to the cloud. After a channel change, verify the endpoint and its binding before saving the policy again.

## Option B — Self-host LinkSense with internal services only

Your organization enforces this boundary through the deployment infrastructure. Use it from the first upload for data that must stay internal, even if a detector misses the content.

### Restrict outbound access before adding data

1. **Operations staff** should cover the API, Runner, dynamically created user Workers, downstream services, and managed clients. Deny connections to unapproved destinations by default. Allow only necessary internal services such as name resolution, authentication, storage, and models. Check proxies, DNS, IPv6, and container forwarding paths.
2. **Administrators configuring models** should use only internal channels. Check that services behind internal addresses do not forward requests externally. Verify chat, task naming, memory extraction, and any enabled image or speech features individually. Keep the decision service internal if sensitive data checks are enabled.
3. **Administrators configuring knowledge bases in Full** should verify document parsing and indexing, then configure an internal embedding model. Use internal models for reranking and document image understanding if enabled. Check **Settings → System health** before importing documents.
4. **Application owners** should review destinations for search, plugins, MCP, messaging channels, external sign-in, notifications, updates, and log collection. Disable or block features that cannot operate within the boundary. Tell users which workflows this affects.
5. **Operations staff** should check databases, object storage, user work directories, indexes, logs, backups, and restored copies. Verify permissions, retention rules, and the location of restore targets.

**Two settings deserve special attention.** Turning off **Available in conversations** hides a model from the conversation picker. Other features may still use it. The release also configures separate Worker control and outbound networks. Inspecting only the control network or inbound host ports leaves outbound access unverified. See [Model settings](../../apps/docs/i18n/en-US/docusaurus-plugin-content-docs/current/admin-guide/model-settings.md), the [release network configuration](../../deploy/release/compose.common.yml), and [Docker firewall guidance](https://docs.docker.com/engine/network/packet-filtering-firewalls/).

### Move an existing instance from option A to option B

Pause new sensitive uploads and requests. Review running and scheduled tasks, existing model selections, connectors, and historical copies. Apply outbound restrictions first, then change models and dependencies. Switching the embedding model invalidates existing knowledge base indexes. Schedule a maintenance window and rebuild all indexes in [System health](../../apps/docs/i18n/en-US/docusaurus-plugin-content-docs/current/admin-guide/health.md) before testing retrieval. Handle data previously shared with external providers separately. The configuration change cannot recall earlier requests.

## Prelaunch verification

Use a dedicated test environment and synthetic records with unique markers. Start with a harmless control request to confirm that monitoring works. Record the test window, version, receiving service, task or request ID, and outcome. Remove message contents, credentials, and internal addresses from evidence shared for review.

| Check | Pass criteria |
| --- | --- |
| Normal operation | Upload, analysis, and output generation succeed. In Full, parsing, indexing, and retrieval also succeed. Recipients match the selected option. |
| When data enters the workflow | Test the first message, attachments, later tool results, and enabled auxiliary models separately. Confirm destinations using receiving service records and outbound logs. |
| Failure handling | Simulate an unavailable model in isolation. Sensitive requests stay within the approved scope, wait, or fail explicitly. No request falls back to an unapproved service. |
| Network boundary | Under A, only approved external services receive permitted data. Under B, a harmless connectivity check to a controlled external test receiver is denied. No unapproved outbound connection succeeds during ordinary operation or failures. |
| Records | Check grants, revocations, and task records by user, resource, and time. Ensure audit exports contain neither the original test content nor credentials. |

Cross-check model endpoint records against outbound network logs. A local model indicator or the absence of a visible marker in encrypted traffic cannot establish data residency on its own. If an unexpected recipient appears, pause the affected workflow, retain redacted evidence, review configuration and forwarding paths, correct the issue, and repeat the tests.

[Back to security and privacy](./security-and-privacy.en-US.md)
