# 交易管理与权限

管理云函数通过 [index.js](index.js) 装配。版本取自宿主锁定的商业库版本和构建清单。客户端只使用[管理界面模型](../../admin/README.md)。

```js
const {createTradeAdmin, createAccess, createAdminGateway} = require('./modules/admin/index')
const trade = createTradeAdmin({
  cards: {unlock:{title:'编辑器授权'}},
  accessForOrder: ({ order, rights }) => ({permanent: rights?.items?.includes(order.cardId) === true}),
  reviewEnabled: false, financeEnabled: false
})
const staff = createAccess({services:['order','admin']})
const handle = createAdminGateway({
  store, target, runtime, version, modules:{trade,staff}
})
```

这里的宿主提供可信依赖。示例只允许读取，关闭核对及财务模块时对应动作不会注册。网关默认禁止写入。启用上述能力时还须按下表提供服务或存储。

| 入口 | 约定 |
| --- | --- |
| `createTradeAdmin` | 商品键与订单的 `card` 一致。宿主提供 `title`，可自定 `fallbackTitle` 和 `labels.replaced/start/partial`。核对和财务默认启用。通过 `actions` 暴露动作，宿主聚合查询可调用 `orders.exact` 和 `reports.summary(ctx,p,memberTotals)` |
| `createAccess` | 固定服务白名单，提供人员预览、授权、审计和部署凭据。只允许负责人管理。不能给自己或负责人改权限。新增和重新授权需核实当前应用内近期身份。部署记录来自同环境私有配置，按服务校验时间、版本和摘要，缺项留空 |
| `createAdminGateway` | `store` 提供数据库、确定性键函数和文档读取，`target` 固定应用、环境、负责人及集合映射。宿主的 `runtime.allowed` 检查可信应用身份和请求来源，`staff` 重查有效角色，`run` 执行用例。传给 `handle(event,wxContext)` 的第二个参数只取本次平台上下文 |
| `route` 和 `permissionsFor` | 注册显式角色、函数与读写属性。扩展模块必须包含负责人角色。权限根据当前角色、写开关和注册动作重算。仅负责人和获单独授权的财务能导出。客服只能按完整编号查订单 |
| 扩展 | 可通过 `member.view` 接入订单展示策略，产品专属能力从 `extend` 注入。每次写入均检查 `writable()`。写用例通过 `ctx.atomic` 落库。仅对宿主已自行保证幂等的外部动作显式配置 `externalActions`，禁止在重试事务内调用外部服务 |

## 历史收支时间核对

启用 `createTradeAdmin({cards,timeReviews:true})` 且未禁用财务模块时，负责人可调用 `finance.resolve`。日报、月报和指定期间按北京时间统计。平台凭据时间有效时优先采用；历史记录没有准确时间且已由负责人处理时，按服务端首次确认时间手动入账。累计数据单独从全量已确认凭据计算，同一付款和退款凭据分别去重。确认时间未知的收退款不会再加减一次。待付款、在途退款、口头说明不算已确认的收退款。

* `orders.detail` 的逐笔 `gaps` 提供摘要、金额、允许结果、建议结果及最早退款时间。已确认的收款或分笔退款只能确认对应结果及金额。仅对旧协议单次付款、平台未给出明确结论且标记缺失或待对账的历史记录，负责人可依据凭证选择已收款、未收款或已退款。普通未付、取消、凭据冲突及退款中的订单不开放这种选择。
* `finance.resolve` 的 `mode: 'outcome'` 记录财务结论，新客户端传 `at:0`。服务端只读取同一凭据的 `ledger.createdAt` 作为 `bookingAt`，仅旧记录没有该字段时才读 `updatedAt`。不采用操作人设备时间。兼容旧版 `handled` 和带凭据时间的 `date`。重复请求沿用原 requestId。事务复核角色、订单版号、原交易、凭据和金额，单笔结果存入原有私有 ledger，操作记录进入 operations 和 audit。平台回执优先，补录不改支付和权益。手工记录不会执行真实收退款。
* `finance.report`、工作台、分组与导出按有效日期入账。无日期且未处理的收退款仍在待处理列表。处理后返回 `manual:true`、`bookingAt` 和原 `at:0`。历史未决单的已收款和实退分开入账，未收款不计。手动记账时间不能作为微信账单的匹配时间。后到平台凭据替换原统计，不叠加。期间查询先用时间范围限定的处理记录补齐旧订单候选，再按原交易及凭据核实。沿用原 ledger 与分页汇总，无新集合或定时任务。
* `finance.lifetime` 向负责人、财务和只读角色提供累计收款、退款、盈利和缺少实际成功时间的收款及退款（人民币分）。不接受期间限制，不返回用户或票据。数据不完整或凭据冲突时金额为 null。若 truncated 为真，负责人或财务可用当前 token 逐次调用 `finance.lifetimeRollup` 并重新读取。汇总沿用分批游标、短期缓存和增量复查机制。无需常驻计时器。

## 统一工作台

[公共工作台模块](admin-workspace.js)提供三项只读操作。默认单函数由 [createCommerce](../runtime/index.js) 组装，分服务项目将 `workspaceSource({trade,members})` 的方法注册在进程内的 `commerce` 服务，注册 `workspaceActions({core:trade.core,access,hasMembers,permanent,extension})` 及 `'ops.health':resourceAction()`。每个动作只注册一次。没有会员计费时将 `hasMembers` 设为 false，无永久卡时将 `permanent` 设为 false。

| 操作 | 权限和输出 |
| --- | --- |
| `studio.overview` | 北京时间区间左闭右开，默认今天，最长 93 天。负责人可看收支和会员，财务只看收支，运营只看会员，只读可看两类概览但不能进入明细。客服只用查找和授权入口。金额取原对账模块，累计额沿用 `finance.lifetime`。失败模块列在 `failed`，不补零。已投影的完整结果最多缓存 48 组，按应用、分区、操作者、角色、日期分开，普通查询 60 秒、手动刷新 10 秒，负责人完成核对后可绕过概览缓存 |
| `studio.search` | 负责人和客服可查订单及用户，财务可查交易。按权限精确匹配原始编号，保留大小写，多个结果由用户选择。允许模糊查单的角色通过原有 `orders.list` 按期间检索，自动识别时传 `skipOrders:true` 避免再次查单 |
| `ops.health` | 负责人、运营、只读可看当前云环境的汇总用量。数据与经营报表独立读取。缺少数据返回 `resources:null`，取不到的指标留空，禁止模拟补值。云环境由服务端锁定 |

### 接入业务面板

`createCommerce` 和云函数 `createHandler` 接受可信代码注册的 `workspaceExtension`，分服务模式传给 `workspaceActions` 的 `extension`。只在应用仓库实现业务逻辑。返回数据须按当前角色筛选并脱敏，不能覆盖公共统计字段。客户端通过 `admin/application.js` 的 `overviewPanel` 和 `searchScopes` 消费，页面路由在本地显式注册。

- `fields` 是可返回的顶层字段列表。提供 `overview(ctx)` 后，负责人、运营和只读角色可加载额外概览。扩展只输出本角色有权读取的汇总值，数据不完整时返回 `partial:true`。
- `scopes` 将搜索类型映射至含 owner 的角色列表。提供 `lookup(ctx,{q,kind})` 返回一条 `{section,id,title,subtitle}` 或 null。仅当角色能查所有扩展类型才允许合并为 `auto`。未注册的查询不触发应用读库。
- [权限和报表验证](../../tests/workspace.test.js)及[云资源验证](../../tests/cloud-resources.test.js)均可离线执行。

## 检查正式版

`studio.version` 在没有远程工作流时调用[发行检查](release-check.js)。只接受负责人点击后传入的版本信息与显式检查标志。客户端版本仅供展示和比较。服务端从本次部署的版本与摘要识别云端，通过 [GitHub 适配器](../../adapters/github/releases.js) 优先匿名读取 Pages 的 `latest.json`，缺少有效依据时回退到 GitHub REST API。和构建工具共用[正式发行筛选规则](release-record.js)。沿用原网关的读取权限及审计。无新集合和索引，无升级、支付或授权副作用。错误状态和恢复见[远程更新说明](../../docs/remote-update.md)。

## 升级判断

宿主的构建工具和管理服务使用同一套纯函数。版本取自已验证的锁文件和[发行声明](../../release.json)，不能信任客户端提交的目标版本、服务列表或判断结果。宿主负责校验数据来源及权限、检查文件差异、记录任务、执行部署和回退。本模块不写库，也不下载或执行远端代码。

```js
const {assessUpdate, validateRelease, compareVersions} = require('./modules/admin/index')
const candidate = validateRelease(require('./release.json'), '1.3.0')
const result = assessUpdate({
  current:'1.2.0', target:candidate.version, releases:[candidate],
  diff:{
    client:false, server:['modules/admin/admin-time-reviews.js'],
    services:['admin'], incompatible:[], unregistered:[]
  }
})
// result.level === 'direct'，result.cloudOnly === true
```

`compareVersions(a,b)` 逐段比较正式版本，返回 -1、0 或 1。非法版本抛错。`validateRelease(raw,expectedVersion)` 检查字段与标定版本，失败时抛错。对候选包只静态读取 JSON，避免载入待升级包的脚本。

`diff.client` 表示小程序包需要更新，`server` 是云端代码变动路径，`services` 是实际受影响的服务标识，`incompatible` 是存在冲突的接口标识，`unregistered` 是未登记依赖。宿主将所有中间版本的声明一并放入 `releases`，缺失项保留为 `null`。仅凭首尾版本号无法知道中间实际发过哪些版本。

| `level` | 管理端行为 |
| --- | --- |
| `current` | 同一版本且无差异，不显示升级操作 |
| `direct` | 无需重发客户端，管理员可手动发起更新 |
| `review` | 提醒重新提交微信审核。只有 `cloudOnly` 为真时可以先单独升级云端 |
| `blocked` | 禁止发起，展示 `reasons`。缺失凭据时未确认的布尔字段为 `null`，不可显示成“无需” |

每次检查合并 `notes` 和全部升级限制。任何一步不兼容、需迁移、缺少回退方案或最低版本高于当前版本都会阻止直接升级。回退使用宿主已验证的旧制品。规则变更后重建管理服务，运行 `node --test tests/update-policy.test.js tests/release.test.js` 并复核宿主发布流程。

## 订单当前权益

会员项目省略 `accessForOrder`，仍按账号的永久标记和到期时间展示。单项授权项目传入同步纯函数 `accessForOrder({order, rights, now})`。以服务端读出的商品和权益为准，权益记录可能为空。返回 `{permanent: true}` 表示该项长期有效，`{permanent: false}` 表示该项不可用，限期授权返回 `{expiresAt: 毫秒时间戳}`。缺少判断依据时返回 `null` 隐藏当前权益。结果格式不合法会报 `INVALID_ACCESS_POLICY`。

财务角色不会读取权益或调用策略。其他角色仅返回 active、permanent、expiresAt。只读取已加载的订单及权益快照，不访问外部资源，不写数据。当前商品的访问权限和原交易的退款结果分别展示。另一笔付款仍覆盖同一商品时，已退订单与仍可使用的商品可以同时存在。

## 交易与恢复

- 请求含 `action`、`payload`、12 至 64 位的 `requestId`，可带当前 `account` 检验账号切换。返回 `{ok,profile,data}` 或 `{ok:false,code,message}`。权限拒绝返回 `DENIED`。写入事务内重新检查角色和写开关，按应用、环境、操作者与请求号核对动作和参数。超时以原请求重试，改动参数后另用新号，同号冲突返回 `CONFLICT`。
- 订单、支付尝试、已核实交易及退款凭据分开处理。读 `orders/transactions/rights`，与用户端共用 [paymentHistory](../../core/payment-history.js)。兼容历史订单。金额使用人民币分，时间使用 UTC 毫秒。待核实提示不能作为收入，未知时间不能当作当日交易。
- `orders.check` 登记核对任务，宿主支付用例负责消费。未接入消费者时关闭 `reviewEnabled`。`orders.refund/release` 只登记和关闭退款记录，不向平台发起退款，不改权益。过期订单快照返回 `STALE_ORDER`，先刷新。重复任务和重复登记分别返回 `CHECK_BUSY` 和 `ALREADY_RESERVED`。
- 管理侧使用私有人员、身份、版本、任务、登记、汇总、账单摘要、操作和审计集合。复用宿主已声明的索引及保留策略。原始账单和完整个人资料不得进入审计。财务比较与导入不会替代平台支付凭据。
- 在库根目录执行 `node --test tests/admin.test.js`。变更后重建管理服务，修改共用交易投影时重建所有引用者。回退至同一数据契约的已验证包，保留新交易、审计和在途任务。

## 负责人直接退款

`orders.submitRefund` 仅在启用财务与核验模块时注册。沿用负责人可写鉴权与审计，正式环境二次确认后按商户支付尝试互斥。旧登记仅可核对和关闭。数据边界、操作和恢复见[退款决策](../../docs/decisions/2026-12-21-owner-refunds.md)。

`orders.list` 与 `orders.detail` 通过[退款进度](../../core/refund-progress.js)读取原支付对应的有效申请。普通列表、精确搜索和筛选先计算进度，再筛选状态。适用状态为 queued、processing 和 uncertain。已入账的同一笔回执优先，失败、已完成和历史登记不算在途。列表不返回任务编号。只读状态不参与净额、权益或异常判定。

## 运行版本

[edition.js](edition.js) 按兼容系列内的发布顺序计算生效版本。工作台每次完成权限检查并取得汇总后再附加结果，版本页使用相同规则。依赖锁、GitHub 发行、已发布客户端和每个服务的实际部署证据分别核对。发布补丁时按[维护清单](../../docs/decisions/2026-12-23-effective-version.md)选择需要更新的声明，保持纯云端升级独立。
