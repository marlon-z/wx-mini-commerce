# 微信虚拟支付适配器

| 项目 | 约定 |
| --- | --- |
| 标识与消费方 | 支付模块的微信适配器，供正式 Order 和 Payment 使用。版本与部署范围见模块版本清单和构建摘要 |
| 入口 | [createXpayClient](xpay-client.js) 接收可替换的请求实现，返回 `checkoutSession`、`signCheckout`、`queryOrder`、`acknowledge`、`refundOrder`。仅供受信任的服务端用例调用 |
| 输入与权限 | 服务端读取本应用配置。下单签名使用已确认的商品快照、价格分值和本次商户单号。平台查询使用订单归属人与环境。任何密钥、会话或令牌都不能返回客户端或写日志 |
| 输出与边界 | 只按发送的精确字节签名。现网请求 `env=0`，查单若返回 `env_type` 必须为 1。发货确认允许空成功响应。适配器只负责传输，业务层核实交易、记账并处理权益 |
| 恢复 | 请求超时 5 秒。同一实例的并发令牌请求合并，应用或凭据切换会隔离在途请求。查单和发货确认遇到令牌失效时重取并重试一次。退款申请禁止跳转和自动重试。`XPAY_ORDER_NOT_FOUND` 仅表示经核对的记录缺失，不能作为关单凭据 |
| 定制与验证 | 用 `createXpayClient(mockFetch)` 替换传输层。运行 `node --test tests/payment.test.js tests/ios-receipts.test.js tests/xpay-refund-transport.test.js` 验证双应用隔离、签名、查单、退款受理和超时 |
| 发布与回退 | 复测两个消费服务，保持同一支付配置和历史交易查询能力。仅恢复代码无需重绑通知或回滚订单数据 |

## 退款申请

调用 `refundOrder(config, input)` 前，服务端须确认负责人权限，复查原单属于当前应用和用户、现网普通虚拟支付（`order_type=0`），并持久化唯一退款单号。任何重入都先查原退款单。苹果订单沿用苹果退款流程。

- 输入为 `openid`、原商户支付单号 `order_id`、`refund_order_id`、查得的可退金额 `left_fee`、本次退款金额 `refund_fee`（均为整数分）和原因字符串 `refund_reason`（`'0'` 至 `'5'`）。传入原微信单号 `pay_wx_order_id` 时会一并校验回执。请求固定人工客服来源 `req_from='1'` 和空 `biz_meta`。
- [微信发起退款](https://developers.weixin.qq.com/miniprogram/dev/server/API/VirtualPayment/api_refund_order)受理后返回原响应，核对支付单和退款单两组编号。最终结果以[查单](https://developers.weixin.qq.com/miniprogram/dev/server/API/VirtualPayment/api_query_order)验证的退款凭据为准，用户侧收款完成状态为 8。
- 错误读取 `error.code`。`REFUND_REJECTED` 仅用于发送前参数校验失败，或退款接口明确拒绝（数字 `error.errcode` 为 268490002 参数错误、268490013 已核销、268490016 余额变化）。更正后仍须重新核实原单。其余失败统一为 `REFUND_UNCERTAIN`，包括处理中、凭证失效、超时和编号不符。保留申请并查原单，不另发退款。
