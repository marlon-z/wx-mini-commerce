# 负责人手机检查与手动升级

只在服务端注册。以 `updateActions(access,services)` 覆盖同一 `createAccess` 实例的 `studio.version`。网关的 `extend` 必须注入当前管理函数所带的 `commerce.version`、`commerce.sha256`。权限源是本次可信应用身份、负责人、写开关和网关事务，不采信客户端自报身份。

- `studio.version` 只读，新增 `update.remote` 与 `update.checking`。未配置 CI 时仍可查看本机版本。
- `studio.check` 仅负责人显式调用，入参为空对象。私有配置集合的 `commerce_update` 文档一次只保存一个检查请求，30 分钟内禁止重复检查。准备计划期间不允许执行旧计划。
- `studio.update` 接受固定计划编号与 `full`、`cloud` 或 `cancel`。需要客户端审核时完整任务只准备客户端。兼容的云端部分需明确单独选择。排队可撤销，运行状态需核实执行回执。未发布客户端保留待审提示。
- 远程派发只在事务完成后进行。应用内只使用固定的 GitHub API 域名和 `commerce-upgrade.yml`。服务端配置 `COMMERCE_CI_ENABLED=on`、`COMMERCE_GITHUB_REPO`（组织/仓库）、`COMMERCE_GITHUB_REF`（受保护默认分支）及 `COMMERCE_GITHUB_TOKEN`（仅该宿主仓库 Actions 写权限）。授权失效时检查云端任务，不盲目重发。
- 检查请求和升级任务复用已有私有配置、审计、操作记录；不增加集合、索引或定时器。检查编号、任务编号、操作人摘要及生命周期写入单条记录，后续计划覆盖旧记录。审计与请求去重沿用应用保留策略。普通用户不接触此记录。鉴权失败、版本冲突和超时均不得放宽权限。
- 平台和云端配置在各项目独立授权。部署工具必须校验实际使用中的项目、环境、操作者和制品；完成回读后才能确认成功。关闭功能前先核实在途任务。后续退回旧版时保留审计、订单和权益，不以历史库覆盖当前数据。

本地运行 `node --test tests/remote-update.test.js`。手机连接、远程工作流与实际部署必须另行验收。
