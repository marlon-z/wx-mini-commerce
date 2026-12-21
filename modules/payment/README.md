# 支付与退款

[工程规范](../../AGENTS.md) · [微信支付适配器](../../adapters/wechat/README.md)

| 项目 | 约定 |
| --- | --- |
| 标识 | `payment`，版本与消费者以商业模块版本清单及构建摘要为准 |
| 边界 | 规范化平台推送，核实交易，决定发放或撤回，维护交易账本，限量对账。没有用户自助退款或后台直接发货接口 |
| 消费者 | Payment 只接发货、退款和指定定时器。Order 承接用户查单、继续付款及经授权的单笔复查。两者使用相同的核验规则和账本。开发模拟只用本地规则，不加载微信请求、通知和定时器 |
| 前置条件 | 入口从本次平台上下文确认应用、环境、身份和来源，读取私有记录。由服务端提供凭据、真实交易快照、时间与存储能力。不能凭客户端成功、付款截图或通知正文发货 |
| 数据 | 沿用订单、交易凭据、权益、赠卡、管理任务、审计及脱敏运行事件。按应用和环境限定范围，金额为人民币分，时间为 UTC 毫秒，微信 `paid_time` 为秒。无新增集合和索引 |
| 失败与恢复 | 未核实的回调返回 `ErrCode: -1`。付款交易号待补时继续复查。确认入账后才对成功通知返回 `ErrCode: 0`。退款失败通知按原协议确认收到，不能据此扣权益。重放、并发、旧结果和迟付依据同一交易绑定与账本处理 |
| 定制 | 宿主注入商品快照、单笔旧订单的补发条件、权益重算、赠卡回收、管理权限及监控。现行策略在部分退款时保留整笔权益，累计全退才撤回 |
| 发布 | 核验、签名或账本变化需复测 Order 与 Payment。平台通知和定时器归属只在单独交接时调整。恢复旧入口前先核实在途交易和原绑定，停新定时器后才恢复旧计划，保留已经入账的数据 |

## 如何定位

| 查什么 | 唯一职责与入口 |
| --- | --- |
| 通知来源及字段 | [normalizeNotification](payment-notification.js) 校验调用链、应用、发信人和支付环境。买家取 `OpenId`。退款可省略 `Env`，空值和非法数字不当作成功 |
| 查单与交易核验 | [verifyPaymentOrder、verifySettlement、deliveryEvidence](verify-transaction.js) 核对交易号、付款尝试、商品、渠道、金额和时间。最终写入前用事务内的新快照复核 |
| 发货、撤回 | [decideDelivery](payment-delivery.js) 只针对本笔 `orderId + tradeId` 计算权益变化，保留其他实付、补偿和活动来源。同一实付最多发放一次 |
| 退款通知与补查 | [createRefundVerifier](verified-refunds.js) 先查退款凭据与原付款并验证归属。通知和补查都提交给相同账本。一次补查最多请求三条未知退款凭据 |
| 退款金额 | [resolveRefund](payment-refund.js) 按退款唯一凭据去重，校验累计上限。金额冲突保留核实状态，同号异额报 `REFUND_DETAILS_MISMATCH`。缺失成功时间的款项单列待核对 |
| 多次付款尝试 | [交易同步](../../core/core-payment-sync.js) 按真实商户单号定位支付尝试。[账本](../../core/core-payment-ledger.js) 在同一事务中提交平台号与渠道号绑定、订单、金额、权益和赠卡资格。事务内不调用微信 |
| 早期单个商户号的旧记录 | [createLegacySync](legacy-payment.js) 使用旧查单和补偿规则，[createLegacyLedger](legacy-ledger.js) 写入旧格式。已有多次尝试协议的订单绝不能在绑定缺失时退回早期路径 |
| 限量对账 | [createReconciliation](payment-reconcile.js) 按 `nextCheckAt` 取到期订单，抢占 120 秒租约，每轮 12 次主查单预算，最多并发 3，10 秒发起窗口。管理任务只使用剩余预算且跳过本轮订单。销售或管理写入关闭时普通交易对账继续 |

## 最小示例与验证

下例使用已核实的退款凭据。原交易 1200 分，退款 400 分，剩余支付金额 800 分。结果应为已退 400 分、会员仍有效、没有可用于报表的成功时间。

```js
const { resolveRefund } = require('./payment-refund')
const result = resolveRefund({
  price: 1200, entry: { paidAt: 1800000000000, refundAmount: 0 },
  prior: [], payment: { status: 5, left_fee: 800 },
  refunds: [{ wx_order_id: 'fixture-refund', refund_fee: 400 }],
  now: 1800000005000
})
// result.entry.refundAmount === 400
// result.entry.refunded === false
// result.entry.refundDates.length === 0
```

### 2026-12-18　退款日期与已入账退款分开处理

退款金额以核实的原单和退款单为准。仅当可信平台推送的 `RetCode` 为 0 且两张单的身份、环境、绑定、渠道和金额都对应，才使用 `RefundSuccTimestamp` 的秒级整数。转换为毫秒后不能早于付款、早于退款开始或晚于当前时间。比如 400 分与 800 分分两天退回，应在各自成功日分别入账。单笔退款缺成功时间时只将该笔列为待核对，不以通知到达或查单时间补齐。

查单先完成、通知后到时，按原支付尝试及退款凭据补缺，已记录的时间保持不变。协议 2 写入尝试记录的 `refunds[].refundedAt`，订单保留分笔和汇总的 `refundDates`。协议 1 没有尝试记录，使用原单上的可选 `refunds` 明细。补日期不能改变金额、赠卡、会员、定时任务或核对租约。历史缺凭据仍单列。部署和恢复时同时核对 Payment、Order 的记账逻辑及 Admin 的查询投影。保留原数据和唯一支付入口。

在仓库根目录执行离线回归。线上通知归属、对账触发、微信实付与退款凭据单独验收。

```sh
node --test tests/payment.test.js tests/ios-receipts.test.js tests/benefits-buyout.test.js
```

运行中遇到旧格式回执时，仅按完全匹配的支付尝试、退款编号与金额恢复已知日期。未知日期留待核对。苹果原单状态 5 且缺少退款关联字段时，保留权益并继续核对。原单已确认为状态 8 且余额为零时，定时补查可按凭据撤销对应权益。

## 普通虚拟支付退款申请

[退款命令](refund-commands.js)只供受控任务执行。支付凭据复核、单次发送与原退款单查询分开，使用[微信退款](https://developers.weixin.qq.com/miniprogram/dev/server/API/VirtualPayment/api_refund_order)与[微信查单](https://developers.weixin.qq.com/miniprogram/dev/server/API/VirtualPayment/api_query_order)。主动查证和回调共用[最终核验](verified-refunds.js)。详见[数据与恢复约定](../../docs/decisions/2026-12-21-owner-refunds.md)。
