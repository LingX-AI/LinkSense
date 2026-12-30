# LinkSense security and privacy review record

[简体中文](./security-and-privacy.zh-CN.md)

**Technical review of the documentation is complete. Organizational sign-off is pending.** The review checked the product description and deployment steps against revision `356071faa`. This record is for internal review. Conclusions about a specific environment require evidence from that deployment.

The review covers [LinkSense security at a glance](../product/security-one-pager.en-US.md), [Security and privacy](../product/security-and-privacy.en-US.md), and [Self-hosting and data boundaries](../product/secure-deployment.en-US.md).

## Scope reviewed

| Topic | Evidence | Findings |
| --- | --- | --- |
| Source and deployment | [License](../../LICENSE), [base services](../../deploy/release/compose.common.yml), [additional Full services](../../deploy/release/compose.full.yml), [execution boundaries](../../.github/SECURITY.md) | The guides distinguish installation profiles from permitted data flows and document default internet access during ordinary execution. |
| User access | [Knowledge base access tests](../../apps/api/test/knowledge-retrieval-access.test.ts), [application access tests](../../apps/api/test/applications.service.test.ts) | The guides cover individual and group grants and distinguish revoking one grant from removing all effective access. |
| Sensitive data | [Admin form](../../apps/web/src/features/sensitive-data/settings-pages.tsx), [decision request](../../apps/api/src/modules/sensitive-data/decision-model.ts), [task routing](../../apps/api/src/modules/sensitive-data/service.ts), [gateway forwarding](../../apps/runner/src/model-gateway/model-gateway.ts) | The guides explain setup order, what the decision service receives, checks per request versus per turn, and the network controls required for internal processing. |
| Traceability | [Policy writes](../../apps/api/src/modules/sensitive-data/settings.ts), [audit filtering](../../apps/api/src/modules/audit/service.ts), [audit queries and exports](../../apps/api/src/modules/audit/routes.ts) | Policy change events are searchable. The output allowlist for this event excludes the stored policy revision, enabled state, and check timing. Task routing events are stored internally. Confirm actual destinations against service records. |

An independent review led to corrections to the order of setup steps, visible audit fields, the meaning of checksum presence, and administrator role descriptions. The guides avoid extending desktop-specific behavior to all deployments.

All 306 targeted local tests passed, including 123 API tests and 183 Runner tests. The review used the following commands.

```sh
pnpm --filter @linksense/api test test/knowledge-retrieval-access.test.ts test/knowledge-admin.test.ts test/applications.service.test.ts test/audit.routes.test.ts test/sensitive-data.service.test.ts test/sensitive-data-settings.test.ts test/sensitive-data-decision-model.test.ts
pnpm --filter @linksense/runner test test/model-gateway-privacy-masking.test.ts test/model-gateway.test.ts
```

## Review meeting checklist

1. The product owner confirms the four security claims, applicable versions, approved recipients, and what “local” covers in this deployment.
2. Engineering and operations provide the target version, image digests, deployment option, and [prelaunch verification](../product/secure-deployment.en-US.md#prelaunch-verification) results. Existing records may be cited if differences in version and environment are documented.
3. The security reviewer uses one redacted case to trace a grant, access, model selection, actual invocation result, revocation, and subsequent denial. Check that audit records and exports exclude the test content and credentials.

### Reconcile operation records

List all in-scope events and applicable outcomes before checking the records. For each, verify the user or system actor, time, target, action, outcome, and correlation ID. Count each event and outcome combination once, even if several records describe it. Report 100% coverage only when every agreed combination can be verified.

| Event category | Outcomes to check | Evidence ID and finding |
| --- | --- | --- |
| Identity and resource access | Account status changes, effective grants, denied unauthorized access, and access after revocation | Evidence pending |
| Data handling | Policy changes, model selection, actual processing endpoint, masking or blocking, and errors | Evidence pending |
| Execution and auditing | Task or tool outcomes, audit exports, and retained records after business data deletion | Evidence pending |

### Sign-off

| Item | Record during review |
| --- | --- |
| Version, environment, deployment option, and evidence index | Pending. Reference controlled evidence by ID only. |
| Product, engineering, operations, and security reviewers and dates | Pending |
| Open issues, owners, and retest results | Pending |
| Documentation decision and scope | Awaiting sign-off |
| Deployment verification result and untested paths | Awaiting environment evidence |

If the review uncovers unauthorized access, unapproved data transfer, untraceable critical actions, or sensitive values in audit logs, document the impact and retest. Defer acceptance of the affected environment until the issues are closed. Documentation approval alone does not establish that a deployment has passed verification.
