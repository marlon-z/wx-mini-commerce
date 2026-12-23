# 搭木 DamuKit

**专注你的业务，剩下的交给搭木。**

搭木是一套开源的**微信小程序商业开发套件**，基于腾讯云开发（CloudBase），提供微信虚拟支付、订单管理、会员权益和退款对账。用户在小程序里购买和查单，负责人可直接在小程序的管理后台处理售后、查看收支。

DamuKit is an open-source WeChat Mini Program commerce kit for virtual payments, orders, memberships and refunds, with a mobile admin dashboard.

[**让 AI 接入**](#让-ai-接入) · [本地预览](#先看效果) · [功能](#功能清单) · [升级](#扩展与升级) · [FAQ](#常见问题) · [文档](#开发文档)

[正式版 v2.0.4](https://github.com/marlon-z/wx-mini-commerce/releases/tag/v2.0.4) · [MIT 许可证](LICENSE.md) · [更新记录](CHANGELOG.md)

## 界面预览

| 工作台 | 订单中心 | 云资源 |
| :---: | :---: | :---: |
| [<img src="docs/screens/dashboard.png" width="179" alt="微信小程序管理工作台，汇总期间收支、云资源和会员情况">](docs/screens/dashboard.png) | [<img src="docs/screens/orders.png" width="307" alt="订单中心，按日期和单号片段查询付款与退款记录">](docs/screens/orders.png) | [<img src="docs/screens/resources.png" width="224" alt="CloudBase 套餐余量、资源点消耗分布和数据库读写次数">](docs/screens/resources.png) |
| 看收支 | 查退款 | 看余量 |

点击图片查看原图。页面由实际模板离线渲染，用户、交易和资源用量均为示例数据。[查看全部 15 张界面图](docs/screens/README.md)

<details>
<summary><strong>支付与售后</strong> · 付款核验与退款入账</summary>

| 核对原订单 | 发起退款 | 查看收支 |
| :---: | :---: | :---: |
| [<img src="docs/screens/detail.png" width="210" alt="订单详情中的付款明细、权益变化和事件时间线">](docs/screens/detail.png) | [<img src="docs/screens/refund.png" width="282" alt="负责人核对原付款的可退金额并选择退款原因">](docs/screens/refund.png) | [<img src="docs/screens/finance.png" width="172" alt="按日期查询收款、退款、净收和逐笔对账记录">](docs/screens/finance.png) |

先确认是哪一次付款，再核对可退金额。平台确认退款后，收支按实际退款金额计算。[查看退款流程](docs/decisions/2026-12-21-owner-refunds.md)

</details>

<details>
<summary><strong>会员与商品</strong> · 选卡、查会员与管理商品</summary>

| 会员中心 | 用户档案 | 商品管理 |
| :---: | :---: | :---: |
| [<img src="docs/screens/member.png" width="245" alt="买家在会员中心比较月卡、季卡和年卡的价格与期限">](docs/screens/member.png) | [<img src="docs/screens/users.png" width="224" alt="会员管理页中的有效会员数、即将到期人数和用户档案">](docs/screens/users.png) | [<img src="docs/screens/products.png" width="224" alt="会员商品列表中的定价、在售状态和支付渠道">](docs/screens/products.png) |

按项目配置商品和权益。销售开关控制本小程序的购买入口，微信平台的道具仍在微信后台管理。

</details>

<details>
<summary><strong>人员与维护</strong> · 授权、审计与检查更新</summary>

| 人员权限 | 操作日志 | 版本记录 |
| :---: | :---: | :---: |
| [<img src="docs/screens/personnel.png" width="224" alt="负责人查看和管理后台工作人员权限">](docs/screens/personnel.png) | [<img src="docs/screens/audit.png" width="224" alt="操作审计页按操作号、对象和处理结果筛选">](docs/screens/audit.png) | [<img src="docs/screens/versions.png" width="224" alt="版本记录页展示客户端和商业系统版本、检查更新及 AI 指令入口">](docs/screens/versions.png) |

按工作职责授权。检查更新时能分别核对客户端、商业系统和已部署服务的版本。

</details>

## 让 AI 接入

用 Codex、Claude Code 或 Cursor 等 AI 编程工具打开**目标小程序的项目目录**。选择下面一条指令，复制到新对话即可。

### 1. 首次接入或替换旧系统

```text
阅读 https://github.com/marlon-z/wx-mini-commerce 的 README.md 和 SKILL.md，按照规范为当前微信小程序完整接入最新兼容的正式版，完成测试后给我验收。
```

可以补上一句业务需求，例如「沿用现有商品和会员期限，切换前先核对历史订单」或「做一张 12 元的月卡，有效期 30 天」。

### 2. 升级已有项目

```text
阅读 https://github.com/marlon-z/wx-mini-commerce 主分支最新的 SKILL.md 和 docs/upgrade.md，将当前小程序的搭木升级到最新兼容正式版，按实际部署和客户端构建补齐遗漏，测试「检查更新」及原有功能后给我验收。
```

兼容的云端修复可以独立部署。涉及页面或客户端代码时，AI 应准备新版预览，并说明哪些改动要等微信审核通过并发布后才对用户生效。

### 3. 扩展专属功能

```text
阅读 https://github.com/marlon-z/wx-mini-commerce 的 SKILL.md 和 docs/extensions.md，按我补充的需求在当前小程序中开发专属功能，复用现有菜单、权限和审计，验证升级后仍能使用。
```

把活动规则、奖励条件或想看的报表追加在指令后。扩展放在小程序仓库，公共模块由搭木统一维护。

**接入时需要你做什么？** AI 可以先检查项目、复用已登录的开发工具、装配页面和运行测试。遇到扫码登录、授权或支付配置时，在相应平台完成操作。真实收退款、线上切换和发布按你的授权执行。

**完成后看什么？** 请 AI 给出[逐项验收表](#逐项验收表)，分开列出本地测试、云端部署和真机结果。项目接入后，也可以在「管理工作台 → 更多 → 版本记录 → 接入 AI 开发工具」复制指令。

> **AI 编程助手**　先读 [SKILL.md](SKILL.md) 和 [AGENTS.md](AGENTS.md)，再根据任务查看[接入步骤](docs/integration.md)、[标准工作台](docs/admin-standard.md)、[接口契约](contracts/README.md)或[升级与恢复](docs/upgrade.md)。以 [GitHub 正式发行](https://github.com/marlon-z/wx-mini-commerce/releases)核对实际版本。

## 为什么选择搭木

假设用户付了 12 元买月卡，网络中断后又收到两次发货通知。搭木按平台核实的交易发放一次权益。后来用户退了 4 元，后台显示净收 8 元。在默认会员示例中，部分退款保留会员，累计退满 12 元后只撤销这笔付款的权益。你可以用[离线示例](#先看效果)复现这个过程。

| 你的项目 | 可以直接复用 | 由你的项目决定 |
| --- | --- | --- |
| 工具类小程序 | 选卡、付款、续费、到期管理 | 卡种、价格和付费功能 |
| AI 应用 | 订单、收退款、对账和用户查询 | 积分或 Token 的发放、消耗和退回 |
| 数字内容 | 购买记录和[按件授权示例](examples/buyout/) | 书籍、课程或其他内容的访问规则 |
| 已有付费业务 | 管理后台、权限、日志和升级工具 | 旧数据映射、历史订单处理和切换时间 |

### 实际应用案例

- **语控提词器**以搭木管理订单和会员。赠卡活动、语音跟读额度由提词器自己维护。
- **实时语音翻译器**复用付费、订单查询和售后管理，翻译功能与计费规则保留在自己的项目中。

两个应用分别使用自己的 AppID、云环境、数据库和支付凭据。搭木发布新版后，各项目可以独立选择升级时间。

## 先看效果

准备好 **Node.js 22** 和**微信开发者工具**。在本地执行下面的命令即可生成独立的游客预览工程。输出目录需要是新目录。

```sh
git clone --branch v2.0.4 --single-branch https://github.com/marlon-z/wx-mini-commerce.git
cd wx-mini-commerce
node tools/assemble.js ../commerce-preview
node tools/verify-console.js ../commerce-preview/miniprogram
```

在微信开发者工具中导入 **`commerce-preview/` 根目录**，选择包含 `project.config.json` 的那一层。可以打开会员中心、我的订单和管理工作台。游客模式只读，商品和订单默认为空，无需连接正式云环境。

想验证交易流程，在商业库根目录运行下面的示例。结果输出到终端，不会向预览工程写数据或发起真实扣款。

| 命令 | 预期结果 |
| --- | --- |
| `node examples/standard` | 月卡付款、重复通知、部分退款和全额退款。净收依次为 12、12、8、0 元，终端以分显示。 |
| `node examples/buyout` | 买两本书，退掉其中一本。另一本仍可阅读。 |

## 功能清单

对照下表区分搭木提供的公共能力与项目需要配置的部分。详细行为见[接口契约](contracts/README.md)和[回归测试](tests/)。

| 模块 | 搭木提供 | 小程序自己决定 |
| --- | --- | --- |
| [标准工作台](docs/admin-standard.md) | 按日期查看收支和会员数据、搜索订单或用户、隐藏金额、调整快捷入口 | 可选业务栏目 |
| [云资源](docs/admin-standard.md#数据约定) | 套餐余量、云函数调用、数据库读写、存储用量和查询时间 | 本应用环境及读取授权 |
| [设计系统](docs/ui-standard.md) | 主题、组件、公共会员模板和管理页面 | 业务首页与权益内容 |
| [订单](modules/order/README.md) | 创建、续付、关闭、换购、历史查询、支付中断恢复 | 购买入口、商品展示、业务文案 |
| [支付与发货](modules/payment/README.md) | 微信虚拟支付、付款核验、发货、通知去重、自动对账 | 微信道具、渠道开关、支付配置 |
| [退款与售后](docs/decisions/2026-12-21-owner-refunds.md) | 普通虚拟支付的部分和全额退款、进度查询、入账及权益核对 | 适用渠道、部分退款后的权益规则 |
| [会员与权益](modules/membership/README.md) | 限期会员、永久会员、续费、按付款发放与撤销，支持替换权益策略 | 卡种、定价、单项授权或用量计费规则 |
| [交易管理](modules/admin/README.md) | 订单搜索与筛选、逐笔核验、商品管理、用户查询、权益调整 | 商品清单、上下架安排、授权范围 |
| [财务管理](modules/admin/README.md#历史收支时间核对) | 收款、退款、净额、累计收支、账单核对 | 核对周期、专属报表 |
| [后台权限](modules/admin/README.md) | 负责人、人员授权与撤销、操作日志 | 具体人员及其角色 |
| [版本与维护](docs/remote-update.md) | 版本记录、检查更新、提审提示、负责人手动升级 | 可选的远程工作流、部署授权及升级时间 |
| [AI 开发接入](SKILL.md) | 接手项目、首次接入、扩展功能、检查升级、反馈公共问题 | 项目开发规范、验证命令和扩展位置 |
| [业务扩展](ui/README.md) | 菜单注册、页面插槽、授权动作和权益接口 | 邀请、签到、赠卡、积分、广告奖励等具体玩法 |

## 常见问题

### 搭木可以免费商用吗？

可以。源码按 [MIT 许可证](LICENSE.md)开放，允许使用、修改、分发和商用。分发副本或实质性部分时需保留版权和许可声明。云资源与第三方服务费用由各平台另行计算。

### 需要购买域名或服务器吗？

本地预览不需要。标准方案使用微信小程序和腾讯云开发 CloudBase 云函数，无需为搭木单独购买常驻服务器或配置自有域名。上线前需要准备自己的小程序、云环境和支付配置。

### 不熟悉代码，可以让 AI 帮忙吗？

可以。打开目标项目，复制[首次接入指令](#让-ai-接入)。AI 根据项目实际情况检查依赖、接入服务并测试。账号授权、商品开通、真实付款和发布仍由项目负责人把关。

### 更换系统时能保留老用户和历史订单吗？

支持接入已有项目。先核对微信用户标识、订单、退款和剩余权益，确认哪些数据可直接沿用。字段或权益规则有差异时，先确定映射、迁移和回退方案。详见[旧系统替换验收](#旧系统替换验收)。

### 微信虚拟支付和 Apple IAP 都可以在后台退款吗？

符合条件的普通虚拟支付可由负责人按单笔付款发起全额或部分退款。申请受理后显示「退款中」，可查询进度，成功后按确认金额入账。Apple IAP 由用户向 Apple 申请退款，后台提供申请指引。[查看受理条件](docs/decisions/2026-12-21-owner-refunds.md)

### 可以用自己的积分、Token 或奖励规则吗？

可以。使用[扩展接口](docs/extensions.md)接入业务规则，积分余额与用量记录由应用维护，现金账只记录实际收退款。未注册的活动不显示菜单，也不创建活动数据。

### 升级会覆盖我的活动和专属页面吗？

按扩展规范开发时，活动、计费、报表和业务页面留在自己的仓库。更新只替换公共依赖和生成文件。直接写进依赖目录或生成文件的修改可能被覆盖，升级前应核对差异并回归测试。

### 怎么检查新版本？升级后要重新提审吗？

负责人进入「管理工作台 → 更多 → 版本记录」，点击「检查更新」。默认由管理服务匿名读取[公开版本清单](https://marlon-z.github.io/wx-mini-commerce/latest.json)，失败时改查 GitHub API。查看工作台不会触发外部检查。手机发起部署需要另行[配置工作流和授权](docs/remote-update.md)。

| 本次改了什么 | 如何生效 | 微信提审 |
| --- | --- | --- |
| 应用已有的云端配置 | 核对配置与实际行为 | 无需重新提交客户端 |
| 兼容旧客户端的云端修复 | 部署受影响的服务并验证 | 无需重新提交客户端 |
| 页面、管理分包或客户端 SDK | 构建新包，验收后提审并发布 | 需要，可随下一次小程序更新提交 |

**升级到 2.0.4** 时，先更新管理服务，原客户端可以继续使用。要看到新的版本展示，需将 2.0.4 客户端随小程序提审并发布一次。以后遇到兼容的纯云端修复，就能直接看到生效版本，无需为改版本号单独提审。[查看升级步骤](docs/upgrade.md)

### 为什么客户端和云端的版本号不同？

例如从 2.0.2 升到 2.0.3 只改了管理服务，手机里原有的包仍内置 2.0.2。此后用 2.0.3 源码重新生成的预览应显示内置 2.0.3，线上旧包仍为 2.0.2。

从 2.0.4 起，工作台根据当前客户端和已核实的云端部署显示生效情况。需要补齐某一端时，到「版本记录」分别查看。发布了新版搭木、更新了项目依赖或生成了预览，都不能证明线上用户已用上新版。

## 接入与验收

| 场景 | 接入方式 |
| --- | --- |
| 全新小程序 | 用 [assemble.js](tools/assemble.js) 在新目录生成工程。默认提供 `commerce` 云函数入口。把项目配置、接入脚本和扩展放在自己的仓库，确保能从源码重新构建。 |
| 已有小程序 | 按[页面接入约定](ui/README.md)使用 [client-files.js](tools/client-files.js) 的 `collect()`、`materialize`、`validate` 装配公共页面与 SDK。合并标准路由，交接旧工作台，保留业务首页和专属扩展。已有分服务架构可继续使用。 |
| 替换原有商业系统 | 先保留可恢复的代码、配置和原服务，按下方步骤核对历史交易。交接前确认原有购买、续费和售后入口仍能正常使用。 |

从 1.x 升级时，按[接入步骤](docs/integration.md)交接工作台文件、管理接口和页面路由，保留应用专属入口。

在商业库执行 `node tools/verify-console.js 小程序代码目录`。本地装配通过后，再使用[验收表](docs/acceptance.md)检查实际服务、权限和资源样本。

### 旧系统替换验收

1. **核对数据。** 记录用户与商品的对应关系，核对业务订单号、商户单号、平台交易号、已退款金额、授权记录和剩余权益。先确定哪些数据可以沿用，确需迁移时再确认范围。
2. **验证历史业务。** 用脱敏样本验证旧单查询、续费、迟到的发货通知、退款和重复通知。核对切换前后的订单数、实收、实退、有效权益及在途订单，逐项解释差异。
3. **核对切换与回退。** 确认每类通知只有一个有效接收入口，对账任务只有一份。标明旧客户端和在途交易由谁处理。回退时保留新增交易和审计记录。

### 逐项验收表

每项功能单独一行。**已接入**写明入口、验证方法和实际结果，**未接入**说明阻塞点及下一步，**不适用**说明业务原因。尚未真机验证的项目标为「真机待验收」。以下为填写示例。

| 功能 | 接入状态 | 验证结果或原因 | 下一步 |
| --- | --- | --- | --- |
| 全额退款 | 已接入 | 管理后台订单详情可发起退款。模拟重复通知只入账一次，真机待验收 | 负责人实测退款并核对权益和净额 |
| 检查更新 | 已接入 | 负责人核对了内置版本、云端部署和 GitHub 最新正式版 | 在目标环境验证网络异常时的提示 |
| 手机升级 | 未接入 | 工作流尚未获得部署授权 | 配置权限后验证升级和回退 |
| 会员续费 | 不适用 | 本项目按单项买断，没有会员期限 | 验证单项授权和撤销 |

验证时可直接参考本库的[支付中断与续付](tests/client.test.js)、[发货与对账](tests/runtime.test.js)、[退款进度与到账](tests/refund-integration.test.js)、[后台权限与收支](tests/admin.test.js)、[单项买断](tests/benefits-buyout.test.js)和[升级判断](tests/update-policy.test.js)。在目标项目中另行验证页面、云端配置和历史数据。

### 上线核对清单

- [ ] **可复现构建**　项目记录商业库来源、版本、提交号和摘要。重新检出后可按项目说明还原同一套代码。
- [ ] **身份与权限**　核对本应用的 AppID、环境和私有集合。负责人能进入后台，普通用户无法访问他人订单或管理接口。
- [ ] **商品与收款**　核对商品编号、价格、权益和渠道。完成商品发布，支付凭据仅配置在服务端。单独填写 AppID 不会开通收款。
- [ ] **通知与对账**　核对现有绑定和回退路径。每个应用的发货、退款事件各有一个接收入口，自动对账只运行一份。
- [ ] **交易与售后**　验证退出收银台后继续购买、重复通知、延迟到账、部分退款和全额退款。核对用户权益、管理端收支及另一台设备的订单状态。
- [ ] **检查更新**　用负责人账号在「管理工作台 → 更多 → 版本记录」点击「检查更新」。分别对照构建信息、GitHub 正式发行和云端部署记录，无法读取时标明原因。
- [ ] **上线记录**　分别记录本地测试、云函数部署、真机支付退款、微信审核和发布结果。未执行的项目保留待验收状态。

配置文件、权限开关、索引和通知名称见[独立商业服务接入手册](modules/runtime/README.md)。离线示例通过后，仍需由项目负责人在自己的环境中完成授权和真机验收。

## 扩展与升级

**公共问题修复一次，各项目按需升级。** 应用仓库保存自己的业务代码、接入脚本、配置模板、子模块指针和版本锁。构建生成的公共代码不重复提交。

- **扩展业务**　按[扩展约定](docs/extensions.md)注册菜单、页面和服务端权限。例如把赠卡活动放在提词器项目，其他应用不会因此多出活动入口。
- **升级版本**　用[升级指令](#2-升级已有项目)核对实际变更。日常构建使用锁定提交，各应用由负责人决定何时升级。[升级与回退](docs/upgrade.md)
- **反馈问题**　可以[提交 Issue](https://github.com/marlon-z/wx-mini-commerce/issues)，附上版本、脱敏复现步骤、预期和实际结果。请去掉用户标识、真实订单、业务源码和密钥。

### 更多 AI 指令

<details>
<summary><strong>复制给 AI · 接手一个已接入的项目</strong></summary>

```text
请先只读检查当前小程序。阅读项目 AGENTS.md、商业库 SKILL.md 和版本锁。
告诉我商业库实际版本、订单和支付入口、专属功能放在哪里，以及本地、云端和已发布客户端是否一致。
列出项目已有的验证命令和下一步建议，不修改文件或云环境。
```

</details>

<details>
<summary><strong>复制给 AI · 检查是否可以升级</strong></summary>

```text
阅读 https://github.com/marlon-z/wx-mini-commerce 主分支最新的 SKILL.md 和 docs/upgrade.md。
核对当前项目依赖、云端部署、已发布客户端和最新兼容正式版，逐版检查 release.json、接口契约和实际构建差异。
列出受影响的云函数、客户端、专属活动、历史数据及回退方法。明确能否只升级云端、是否需要微信提审。
这次只给检查报告，不切换版本、不部署、不发布。
```

</details>

<details>
<summary><strong>复制给 AI · 反馈公共问题</strong></summary>

```text
请对比当前项目使用的商业库和最新兼容稳定版，判断问题属于项目定制还是公共模块。
整理脱敏复现步骤、预期与实际结果、影响版本和最小回归测试。已有修复时指出包含修复的版本。
只生成反馈草稿，不上传业务源码、用户资料或支付凭证。
```

</details>

## 开发文档

| 阅读目的 | 文档 |
| --- | --- |
| 让 AI 按规范接入 | [AI 工作指南](SKILL.md) · [工程规范](AGENTS.md) · [模块说明模板](docs/templates.md) |
| 查看 2.0 标准工作台 | [功能标准](docs/admin-standard.md) · [页面与操作清单](contracts/console.json) · [配色及组件](docs/ui-standard.md) · [界面图集](docs/screens/README.md) |
| 接入界面与 SDK | [页面装配](ui/README.md) · [客户端](client/README.md) · [管理端](admin/README.md) |
| 对接微信和云开发 | [服务配置](modules/runtime/README.md) · [微信适配器](adapters/wechat/README.md) · [CloudBase 存储](adapters/cloudbase/README.md) |
| 测试与上线 | [接入步骤](docs/integration.md) · [验收清单](docs/acceptance.md) · [检查更新](docs/remote-update.md) · [升级与回退](docs/upgrade.md) |
| 核对兼容性 | [接口契约](contracts/README.md) · [接口版本](contracts/versions.json) · [发行声明](release.json) · [更新记录](CHANGELOG.md) |

<details>
<summary><strong>维护者指南 · 版本选择、测试和打包</strong></summary>

### 选择依赖

接入项目通过 [stable.js](tools/stable.js) 选择兼容版本。调用方提供 GitHub Releases 和升级评估。只接受已发布、非草稿、非预发布的 `vX.Y.Z`，并核验标签对应的提交和发行说明中的 `commerce-commit`、`commerce-sha256`。只看到分支或标签时，不能据此认定稳定版。

首次接入优先选择能覆盖需求的最新兼容稳定版。日常构建固定发行标签对应的提交，主分支的后续文档变动不改变已发行的源码摘要。记录实际提交和摘要，日常编译使用已锁定的提交。升级前按[升级判断](modules/admin/README.md#升级判断)核对当前版本之后至目标版本的全部发行声明。缺失声明时保留缺项供检查，不能跳过。恢复旧版本时保留线上新增交易与审计记录。

### 验证和打包

在商业库根目录执行。打包前先提交变更并确认工作区干净，输出目录不能已有同名文件。

```sh
node --test tests/*.test.js
node examples/standard
node examples/buyout
node tools/release.js digest
node tools/release.js pack dist
```

打包生成源码归档及校验清单，包含提交、版本声明、逐文件摘要、内容摘要和归档摘要。打包不会创建 GitHub Release、部署云函数或发布小程序。

### 发布声明

同步更新 [package.json](package.json)、[release.json](release.json) 和 [CHANGELOG.md](CHANGELOG.md)。按[版本维护清单](docs/decisions/2026-12-23-effective-version.md)更新实际改动一端的兼容声明，验证前一个正式版与新版本的组合。发行声明字段必须完整，版本使用三段数字。

| 字段 | 维护要求 |
| --- | --- |
| `version`、`minimum` | 本次库版本和允许直接升级的最低库版本 |
| `notes` | 面向管理员的变更说明，每项一行 |
| `cloud`、`client`、`review` | 标明云端和客户端变化。客户端变化时，`client` 和 `review` 同时为 `true` |
| `compatible`、`migration`、`rollback` | 说明兼容性、迁移要求和回退能力，在变更记录中写清可恢复范围 |
| `cloudOnly` | 是否允许先交付兼容旧客户端的云端部分。纯客户端更新填 `false` |

</details>

## 许可证

Copyright (c) 2026 marlon-z。仓库中由本项目拥有版权的内容，包括 v2.0.2 及此前发行的版本，均按 [MIT 许可证](LICENSE.md) 授权。分发软件副本或其实质性部分时，请一并保留版权和许可声明。第三方依赖遵循各自的许可条款。

为便于已接入项目核验源码，历史标签和压缩包保持原样。使用旧包时如看到 `UNLICENSED`，请随包保留[本次发布的授权文本](https://github.com/marlon-z/wx-mini-commerce/blob/main/LICENSE.md)。根目录 `package.json` 的 `private: true` 用于防止误发到 npm。
