# 小程序订单与支付客户端

模块标识为 `client.checkout`，随[通用库](../package.json)一起版本化。入口为 [index.js](index.js)，可独立运行[客户端测试](../tests/client.test.js)。入口仅加载客户端纯函数及工厂，宿主在构建期分别选择收银台、云请求、缓存和页面适配器。

| 模块 | 责任 |
| --- | --- |
| [identifiers](identifiers.js) | 客户端和服务端共用订单号、商户支付尝试号校验。编号分配和顺序核对由[服务端](../core/order-ids.js)负责 |
| [checkout](checkout.js) | 校验商品与签名载荷的一致性、发起支付、确认、继续付款、报告退出和迟到回调 |
| [order-storage](order-storage.js) | 按宿主环境保存待核对单号和本次尝试的提交、退出线索。兼容历史单号字符串 |
| [order-actions](order-actions.js) | 查询列表、恢复本机线索、确认后按版本关闭或隐藏、按原支付尝试查退款 |
| [order-state](order-state.js) | 订单状态、操作权限和停止追踪条件。宿主决定标题、按钮、价格格式和说明 |
| [checkout-deadline](checkout-deadline.js) | 以服务端截止时间与创建后 15 分钟的较早值为准，续付不延长时限 |
| [cashier](cashier.js) | 可选的正式微信适配器。开发构建只注入宿主的模拟实现，不包含正式适配器 |

## 接入

构建时把入口依赖的 JS 放进小程序主包，保持相对路径。每个应用、环境只实例化一套，订单页和购买页共用。下例假设宿主已经实现适配器。

```js
const sdk = require('./commerce-sdk/index')
function createClient({ cache, call, ui, cashier, device, appInfo, describe }) {
  const storage = sdk.createOrderStorage({ ...cache, describe })
  const checkout = sdk.createCheckout({ storage, call, ui, cashier, device, appInfo, describe })
  const orders = sdk.createOrderActions({ storage, call, checkout, describe })
  return { storage, checkout, orders }
}
```

- `call(action, data)` 返回 Promise。按固定服务映射调用 `status`、`createOrder`、`checkoutExited`、`syncOrder`、`orderHistory`、`closeOrder`、`hideOrder`。身份、归属、最终支付和退款事实由服务端确认。
- `cache` 提供同步的 `orderKey()`、`read(key)`、`write(key, value)`、`remove(key)`。保留宿主原有键及隔离范围。队列最多 30 条，成功提交但尚未确认的线索优先保留。订单已核实结束时清理对应尝试。无法保存可恢复的订单号时禁止打开收银台。
- `device()` 和 `appInfo(device)` 提供平台、系统和微信版本。收银台提供 `supported()`、`login()` 和 `open(options, reference)`。后者仅把签名原文和所需回调交给平台。金额为人民币分，时间为 UTC 毫秒。可注入 `now()` 供离线测试。
- `describe(code)` 只负责错误提示。宿主将未知错误映射为安全短文案，禁止展示底层请求、凭证或回调原文。`onFailure(code)` 可接收数字错误码。
- 业务号代表一笔购买。编号订单的继续支付要求同一业务号和下一个商户号。旧格式的商户号由服务端查表确认归属。支付成功回调只产生核验线索，客户端无法发货、授予或扣回权益。

## 页面约定

`session` 是同一页面生命周期内稳定的对象。SDK 将其传给以下 `ui` 方法，不依赖页面结构。

| 方法 | 约定 |
| --- | --- |
| `visible(session)`、`epoch(session)` | 只允许可见页面发起。遮挡、离开或取消时递增确认序号并关闭弹窗 |
| `getIntent(session)`、`setIntent(session, value)` | 保留本次下单意向，响应丢失重试沿用。收到响应后清空 |
| `confirm(session, details)` | 普通确认只接受 `confirm`。旧协议的 `choose` 阶段返回 `resume` 或 `replace`。取消返回空字符串 |
| `waiting(session, stop, independent)`、`endWaiting(session)` | 挂接与移除中断处理。缺失原生回调时调用 `stop()`，不视作用户取消 |
| `isCurrent(session, row, options)` | 检查页面可用性、当前业务号和尝试号。返回假时停止前台复查 |
| 可选的 `cashierStarting`、`submitted`、`unloaded`、`latePayment` | 分别更新尝试、进入核验、检测卸载、处理迟到成功。迟到事件无法匹配当前页面时返回 `false`，SDK 只查询原尝试 |

新购调用 `checkout.startCheckout(session, card, status)`，未确认时返回空值。收到订单引用后用 `checkout.confirmOrder(session, ref, ref, true)` 查询协议 2 的可信结果。原生成功才有额外两次短延迟重试。取消、恢复和手动刷新只查一次。继续支付直接调用 `checkout.resumeOrder(session, row)`，返回的 `result` 为查询结果，`options` 为本次尝试信息，宿主据此呈现状态。

订单列表用 `orders.history(cursor, knownIds)` 读取，`orders.recover(map)` 原地合并本机线索，`orderState(row, now)` 计算可用操作。宿主按服务端能力和设备进一步限制按钮。用户确认后重新计算当前视图，再调用 `orders.change(original, fresh, hide)`。仅隐藏时传入 `true`。查进度调用 `orders.sync(row)`，退款时优先核对原支付尝试。

## 验证与回退

在库根目录运行 `node --test tests/client.test.js`。接入方还需验证打包后的模拟与正式通道隔离、旧缓存、双击、退出、续付、退款和原生回调。客户端升级由宿主重新构建、审核和发布。回退使用上一已验收版本重新构建，保留订单数据和缓存，避免中断在途支付。
