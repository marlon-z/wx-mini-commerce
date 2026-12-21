# 订单请求

`order.checkout` 及相关版本见 [接口版本](../../contracts/versions.json)。从 `order-requests.js` 注入商品、订单视图、尝试、核验、权益、时钟与数据库所需能力。用 `handle(event, wx)` 接收经过服务端身份验证的用户动作，`sales` 仅用于本进程的会员页聚合，不能由调用方指定。

- 一个业务单可以有多次支付尝试。下单幂等键与交易凭据分别处理。续付时保留业务单，不能拿最后一次尝试替代原本的实付。
- 金额为分，业务时间为 UTC 毫秒。申请核验用 `orderId` 与 `tradeId` 限定目标，回读订单核对应用、环境和买家。尝试不匹配时保持原状态，返回相应错误或未知结果。
- 关闭、退出与主动核验只由订单用例调用既有尝试和账本。管理复查只接受已审计的任务 ID。订单模块不能自行向支付平台发起退款。
- 示例为 `handle({action:'orderHistory', orderProtocol:2, numberedTrades:true}, verifiedWx)`。预期只返回本使用者的订单及当前可用操作。用 `node --test tests/benefits-buyout.test.js tests/client.test.js` 验证。
- 修改涉及核验、凭据绑定或账本时按依赖表同时构建 Order 和 Payment，回退需检查历史格式及回调兼容性。

`checkPaymentTask` 复用任务编号及负责人鉴权，区分 check 与 refund。退款仅消费 Admin 审计过的任务，支付模块负责预检、请求和结果核验。退避、时效、并发与回退见[退款决策](../../docs/decisions/2026-12-21-owner-refunds.md)。

## 退款进度

在 Order 入口用 [withBuyerRefunds](buyer-refunds.js) 包装 createOrderActions 的结果，传入已有 store 和 target。先通过原身份校验并取得本人的订单页，再按主键批量读取该页已付款项及对应的退款进度。与 Admin 共用 [refund-progress](../../core/refund-progress.js)。返回订单可显示 `refunding` 和原商户单号。买家刷新仍走 syncOrder，不能提交或消费负责人退款任务。没有符合条件的付款时跳过进度读取，无定时轮询。
