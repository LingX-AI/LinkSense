# LinkSense security at a glance

[简体中文](./security-one-pager.zh-CN.md)

**Your organization can inspect the code, host LinkSense, grant access to individual users, and process sensitive tasks on its own network. Audit records help you trace key actions.**

## Four layers of control

| Question | What LinkSense supports |
| --- | --- |
| Can we inspect how LinkSense handles data? | The [source code](https://github.com/LingX-AI/LinkSense) is public. Your technical team can review authorization checks, model requests, and audit logic. |
| Where does our data live? | Host the workspace on your servers or in a private cloud. Choose where to keep databases, files, knowledge bases, and backups. |
| Who can use each resource? | Grant and revoke access to knowledge bases and applications by user or group. Administrators need the appropriate permissions to read the content they manage. |
| Can sensitive data stay on our network? | Yes. Use trusted internal models and restrict outbound traffic. If your policies allow cloud services, you can also route requests according to sensitivity. |

## How a team analyzes payroll

HR puts a payroll spreadsheet in a restricted knowledge base and grants access to selected employees. In an internal deployment, approved services on the organization’s network parse the document, retrieve relevant passages, and analyze the data. When an employee changes roles, an administrator checks both individual and group grants, revokes the last effective grant, and verifies that the original link no longer gives the employee access.

Administrators can review permission changes, outcomes, and task summaries by actor and time. Operations staff can compare model service records with outbound network logs to verify where processing occurred. The audit log does not need to contain anyone’s salary.

## Choosing a deployment

- **If cloud models are allowed**, you can host the system and storage yourself, mask text in model requests, or route sensitive requests to a local model. Context approved for cloud processing still leaves your network.
- **If data must stay on your network**, use internal models, restrict outbound traffic from the execution environment and downstream services, and test normal operation and failures before launch.

Ordinary execution allows internet access by default. Detection rules can miss sensitive values, and gateway masking leaves task history unchanged. Use the deployment configuration and test results to establish the actual data boundary.

[Security and privacy guide](./security-and-privacy.en-US.md) · [Deployment options](./secure-deployment.en-US.md) · [Report a security issue](../../.github/SECURITY.md)
