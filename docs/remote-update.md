# 负责人手机检查与手动升级

只在服务端注册。以 `updateActions(access,services)` 覆盖同一 `createAccess` 实例的 `studio.version`。网关的 `extend` 必须注入当前管理函数所带的 `commerce.version`、`commerce.sha256`。权限源是本次可信应用身份、负责人、写开关和网关事务，不采信客户端自报身份。

## 只检查版本

2.0.2 起，未启用远程工作流时，负责人可从「管理工作台 → 更多 → 版本记录」点击「检查更新」。打开页面和下拉刷新只读取当前构建、已有记录和本实例缓存。检查不需要启用写入、登记升级计划、配置 GitHub Actions 或新增定时器。

### 公开仓库的默认设置

1. 让提供 `studio.version` 的管理服务可通过 HTTPS 访问 `marlon-z.github.io` 与 `api.github.com`。2.0.3 起优先匿名读取[版本清单](https://marlon-z.github.io/wx-mini-commerce/latest.json)。网络失败、内容异常、缺少所需版本或部署摘要不符时，自动改查 GitHub 的[正式发行记录](https://docs.github.com/en/rest/releases/releases#list-releases)和[发行声明](https://docs.github.com/en/rest/repos/contents#get-repository-content)。
2. 负责人点击「检查更新」，核对当前客户端、实际部署和最新正式版。检查不会启动部署，无需手工写入 `commerce_update`。默认不设置 `COMMERCE_RELEASE_TOKEN`。已有的只读令牌仅供备用 API 使用，不会传到 Pages。
3. 两个来源都不可用时，稍后重试并核实服务端网络。若提示商业库授权不可用，检查备用 API 已配置的令牌。版本链缺失时核对 GitHub Releases。远程部署仍需要各项目自行授权。

2.0.2 继续通过 REST API 检查。切换到新路径需要更新管理服务及对应部署摘要，原版客户端可继续使用。未升级的应用不会随商业库发行自动改变。

### 判断与缓存

服务按数字版本号选择最高正式发行，忽略草稿和预发行。分别从客户端和管理服务所在版本核对到最新正式版，使用各次发行声明判断两端是否需要更新。只改客户端时可保留原云端，反之亦然。已发布的小程序版本仍以微信渠道记录为准。升级前按[升级手册](upgrade.md)核查宿主实际受影响的服务。

同一实例合并相同的并发检查，成功结果保留 5 分钟，网络或授权失败后等待 15 秒再试。实例冷启动后重新点击即可。两条路径共用 6.5 秒超时预算，Pages 最多等待 2.3 秒，清单上限 512 KiB。备用 API 最多读取 4 页发行记录，每页 100 项。若目录可能截断、部署摘要不匹配、版本未正式发行、跨越超过 8 个版本或涉及不兼容改造，交由升级工具完整核验。详见[检查边界](decisions/2026-12-22-release-check.md)与[清单发布及恢复](decisions/2026-12-22-pages.md)。

## 启用远程工作流

- `studio.version` 的 `update.remote` 和 `update.checking` 反映原有远程能力与检查进度。已配置工作流时优先使用受控检查。
- `studio.check` 仅负责人显式调用，入参为空对象。私有配置集合的 `commerce_update` 文档一次只保存一个检查请求，30 分钟内禁止重复检查。准备计划期间不允许执行旧计划。
- `studio.update` 接受固定计划编号与 `full`、`cloud` 或 `cancel`。需要客户端审核时完整任务只准备客户端。兼容的云端部分需明确单独选择。排队可撤销，运行状态需核实执行回执。未发布客户端保留待审提示。
- 远程派发只在事务完成后进行。应用内只使用固定的 GitHub API 域名和 `commerce-upgrade.yml`。服务端配置 `COMMERCE_CI_ENABLED=on`、`COMMERCE_GITHUB_REPO`（组织/仓库）、`COMMERCE_GITHUB_REF`（受保护默认分支）及 `COMMERCE_GITHUB_TOKEN`（仅该宿主仓库 Actions 写权限）。授权失效时检查云端任务，不盲目重发。
- 检查请求和升级任务复用已有私有配置、审计、操作记录；不增加集合、索引或定时器。检查编号、任务编号、操作人摘要及生命周期写入单条记录，后续计划覆盖旧记录。审计与请求去重沿用应用保留策略。普通用户不接触此记录。鉴权失败、版本冲突和超时均不得放宽权限。
- 平台和云端配置在各项目独立授权。部署工具必须校验实际使用中的项目、环境、操作者和制品；完成回读后才能确认成功。关闭功能前先核实在途任务。后续退回旧版时保留审计、订单和权益，不以历史库覆盖当前数据。

本地运行 `node --test tests/catalog-build.test.js tests/release-check.test.js tests/remote-update.test.js tests/ui.test.js`。手机连接、远程工作流与实际部署必须另行验收。
