# LinkSense 安全与隐私评审记录

[English](./security-and-privacy.en-US.md)

**文档技术复核已完成，组织签审待确认。** 本次按代码基线 `356071faa` 核对产品说明与部署步骤。以下记录用于内部评审，实际环境的验证结果由对应证据确定。

评审材料包括[安全能力一页纸](../product/security-one-pager.zh-CN.md)、[安全与隐私说明](../product/security-and-privacy.zh-CN.md)和[私有化部署与数据边界](../product/secure-deployment.zh-CN.md)。

## 已核对的范围

| 主题 | 技术依据 | 复核结论 |
| --- | --- | --- |
| 开源与部署 | [许可](../../LICENSE)、[发行版基础服务](../../deploy/release/compose.common.yml)、[Full 增量服务](../../deploy/release/compose.full.yml)、[执行边界](../../.github/SECURITY.md) | 区分安装配置和数据允许流向，注明普通执行允许联网 |
| 权限到人 | [知识库授权测试](../../apps/api/test/knowledge-retrieval-access.test.ts)、[应用授权测试](../../apps/api/test/applications.service.test.ts) | 覆盖个人与组授权，区分撤销单个来源和撤销全部有效授权 |
| 敏感处理 | [管理表单](../../apps/web/src/features/sensitive-data/settings-pages.tsx)、[决策请求](../../apps/api/src/modules/sensitive-data/decision-model.ts)、[任务路由](../../apps/api/src/modules/sensitive-data/service.ts)、[网关转发](../../apps/runner/src/model-gateway/model-gateway.ts) | 明确开启顺序、决策服务接收范围、逐请求和每轮检查的差别，以及内网模式对网络策略的依赖 |
| 操作追溯 | [策略写入](../../apps/api/src/modules/sensitive-data/settings.ts)、[审计输出过滤](../../apps/api/src/modules/audit/service.ts)、[审计查询与导出](../../apps/api/src/modules/audit/routes.ts) | 策略变更事件可查。写入时的策略版本、启用状态与检测时机未列入该事件的输出白名单。任务路由事件由系统内部保存，复核实际去向需结合服务记录 |

独立复核后已修正文档中的开关操作顺序、审计字段可见范围、校验值含义与管理员角色表述。未将桌面端专属行为推广为所有部署的通用承诺。

本地定向测试通过 306 项，其中 API 123 项、Runner 183 项。复核命令如下。

```sh
pnpm --filter @linksense/api test test/knowledge-retrieval-access.test.ts test/knowledge-admin.test.ts test/applications.service.test.ts test/audit.routes.test.ts test/sensitive-data.service.test.ts test/sensitive-data-settings.test.ts test/sensitive-data-decision-model.test.ts
pnpm --filter @linksense/runner test test/model-gateway-privacy-masking.test.ts test/model-gateway.test.ts
```

## 评审会核对事项

1. 产品负责人确认四层安全表述、适用版本、允许的接收方和“本地”的实际范围。
2. 研发与运维提供目标版本、镜像摘要、选用的部署方案及[上线前验证](../product/secure-deployment.zh-CN.md#上线前验证)结果。已有测试记录可直接引用，注明环境和版本差异。
3. 安全评审人用一项脱敏案例核对授权、访问、模型选择、实际调用结果、撤权和后续拒绝。检查审计与导出文件不含测试正文或凭据。

### 操作记录对账

先列出范围内的事件和适用结果，再逐项对照记录。每项核对操作者或系统主体、时间、目标、动作、结果和关联标识。按事件与结果组合计数，同一事件的重复记录只计一次。只有全部约定组合均可核对时，才可记录覆盖率为 100%。

| 事件范围 | 需要核对的结果 | 证据编号与结论 |
| --- | --- | --- |
| 身份与资源访问 | 账号状态变化、授权生效、越权拒绝、撤权后的访问结果 | 待关联 |
| 数据处理 | 策略变更、模型选择、实际处理端、脱敏或阻断、异常结果 | 待关联 |
| 执行与审计 | 任务或工具执行结果、审计导出、业务删除后的留存范围 | 待关联 |

### 签审

| 记录项 | 评审时填写 |
| --- | --- |
| 版本、环境、方案和证据索引 | 待填写，仅引用受控证据编号 |
| 产品、研发、运维及安全评审人和日期 | 待填写 |
| 未决问题、负责人及复核结果 | 待填写 |
| 文档评审结论及适用范围 | 待签审 |
| 部署验证结论及未覆盖路径 | 待关联环境证据 |

若出现越权访问、未获批准的数据外发、关键操作无法追溯或审计泄露敏感值，记录影响范围并复测，问题关闭前暂缓对应环境验收。文档通过评审不等同于目标环境已完成验证。
