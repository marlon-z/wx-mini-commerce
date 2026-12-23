# 公开契约与兼容样例

本目录用于记录通用商业系统需要保持的语义。[接口版本](versions.json)由每个接入项目核对，项目分别登记受影响服务。已部署版本需要有精确包摘要和回读时间，构建清单本身不表示已发布。

| 约定 | 有效调用 | 拒绝或恢复 |
| --- | --- | --- |
| 用户查询 | 当前应用的认证上下文，服务端根据已允许的动作查本用户数据 | 伪造身份、错环境和无本次调用凭据均不得取得数据 |
| 下单 | 意向 ID、商品、报价版本、支付渠道、当前协议和合法凭据 | 交易号未知不得提前发放。价格变动需重新确认 |
| 续付 | 业务号保持，商户号从 `-01` 到 `-10`，历史旧单保留原格式 | 同一请求重放不另扣，独立实付款各自记账 |
| 回调和对账 | 平台直接投递或唯一计划触发。绑定已核实的交易后提交订单、凭据和权益 | 拒绝客户端仿造通知。通知延迟时定时对账仍使用同一账本，不依赖销售开关 |
| 会员与退款 | 1200 分实付先退 400，再凭另一退款退 800。宿主采用部分退款保留权益策略 | 重放首笔退款不再加 400。累计全退仅还原该笔变动，时间不明留待核对 |
| 管理请求 | `{action, payload, requestId}`，写入操作在事务内复核角色和幂等记录 | 同一操作 ID 变更参数时拒绝。查单用任务 ID，不能由前端指定收款凭据 |
| 管理端订单详情 | 会员项目沿用原到期判断。单项商品通过[商品权益策略](../modules/admin/README.md)展示当前可用性 | 财务不可见。缺少判断依据可隐藏。不更改发放、退款或账本 |
| 历史收支核对 | 可选的 `finance.resolve` 接受 `{orderId,tradeId,version,key,mode,at,confirmed:true,reason}`。mode 取 outcome 时增加 outcome（paid、unpaid 或 refunded）与 refundAmount（实退整数分，其他为 0）。at 是退款成功时间毫秒或 0。兼容 handled 和 date。`finance.report` 以 unknown 和 handled 区分两类明细 | 仅负责人可写。金额、账号、原始证据均由服务器读取。拒绝未决、冲突、过时和重复处理。原始平台时间优先。没有真实时间的人工入账返回 `manual:true, bookingAt`（首次确认的 UTC 毫秒），原 `at` 保持 0。期间收支按入账时间筛选，禁止客户端指定 bookingAt |
| 累计收支 | `finance.lifetime` 返回 gross、refunds、net、undatedReceipts 和 undatedRefunds（分）。缺少实际时间的实收实退已包括在累计收支中，手动入账不重复累计 | 只读角色只看汇总。truncated 时用 finance.lifetimeRollup 逐页汇总后再读。冲突或截断期间不返回不完整金额 |
| [升级判断](../modules/admin/README.md#升级判断) | 管理服务核对完整发行声明及宿主差异，兼容云端可单独更新。客户端变动需提审 | 声明缺失、实际差异超出声明、迁移或回退风险一律阻止。保留现有 `admin.v1` 和数据格式 |

独立回归在 [tests](../tests)，包括两种授权、苹果退款凭据、客户端中断、权限和报表。接入侧另用旧客户端回归，不把真实记录或密钥提交到本库。

[独立服务装配](../modules/runtime/README.md)说明单函数入口、角色、业务扩展与权益策略。[独立入口清单](standalone.json)仅列出分服务宿主不加载的三个装配文件，业务工厂仍由各宿主按实际引用登记。

## 1.6 负责人退款（兼容新增）

- `orders.detail` 的 trades 增加 canSubmitRefund、refundState、refundHint、refundTaskAmount 和可选 refundTaskId。以服务端逐笔授权和 maxRefund 为准。
- `orders.submitRefund` 请求示例为 `{orderId,tradeId,version,amount:400,refundReason:'3',reason:'用户申请'}`，金额单位为分。只能以原请求 ID 重试同一载荷。返回 `{queued:true,id}` 表示记录了申请。旧 `orders.refund` 仍只登记。
- `checkPaymentTask` 仅传 taskId。返回 status 和 outcome。queued、processing、uncertain 均未确认成功。failed 需先核对再新申请。completed 搭配 partial 或 refunded 表示本次所选交易的部分或全部退款。详见[退款决策](../docs/decisions/2026-12-21-owner-refunds.md)。

## 2.0 标准后台

[client.v2 清单](console.json)列出基础路由、负责人只读核验所需动作和会员模板。服务端在原 admin.v1 上提供 studio.overview、studio.search 和 ops.health。客户端权限根据原有角色和服务端可用动作获取。无扩展时不依赖运营模块。工作台读取失败区域必须显式标出。资源无有效样本返回空，未配置时可附 unconfigured。CloudBase 适配器只从目标环境采集聚合数据。详见[业务边界](../docs/extensions.md)与[验收规则](../docs/acceptance.md)。

## 检查更新（2.0.2 起）

2.0.3 沿用以下客户端契约。服务端优先读取[公开清单](../docs/decisions/2026-12-22-pages.md)，备用来源为 GitHub REST API。例子中的客户端和服务端版本可不同。

负责人沿用 `admin.v1` 的 `studio.version`。示例请求为 `{"kitVersion":"2.0.2","envVersion":"develop","checkRelease":true}`。新标志可选，未提供时不访问 GitHub。禁止客户端传入仓库、目标版本、令牌或地址。读取可在管理写开关关闭时使用。

未启用远程工作流且管理函数带有版本和摘要时，返回可选的 `catalog`。示例为 `{"state":"current","current":"2.0.2","server":"2.0.2","target":"2.0.2","checkedAt":1797878400000}`。时间为本次核对成功时的 UTC 毫秒。内置版本、服务端商业模块版本和最新正式版分别为 `current`、`server`、`target`。

| state | 展示方式 |
| --- | --- |
| idle | 尚未检查，展示内置版本 |
| current | 已是最新或各端无需更新 |
| available | 按 `cloud`、`client`、`review` 提示更新与提审范围 |
| unverified | 来源或兼容性待核实，查看 `reason` |
| error | 本次未能取得有效结果，查看 `reason` |

`catalog` 不包含任务、授权或升级编号。旧服务没有该字段时，客户端提示更新管理服务。已有的 `update` 升级计划、`studio.check` 工作流及 `studio.update` 权限保持原样。详见[接入与验收](../docs/remote-update.md)。

## 当前生效版本

2.0.4 在 `admin.v1` 的 `studio.overview` 和 `studio.version` 增加可选响应 `edition`。请求可传当前包内置的 `kitVersion`。无该字段的旧请求保持原响应。工作台的宿主扩展保留字段名 `edition`。客户端不能指定云端版本、生效版本或部署权限。

```json
{"edition":{"state":"pending","effective":"2.0.3","client":"2.0.2","server":"2.0.4","needsClient":true,"needsCloud":false}}
```

`active` 表示当前组合满足相应版本，`pending` 显示已满足的版本与缺失端，`unknown` 时生效版本为空。旧服务无该字段时显示待核实。最新正式版只取自独立核实的发行信息。详见[判断与维护](../docs/decisions/2026-12-23-effective-version.md)。
