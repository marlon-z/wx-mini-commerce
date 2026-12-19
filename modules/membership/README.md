# 会员与商品权益

| 项目 | 说明 |
| --- | --- |
| 标识 | `membership`，版本随商业系统发行包。公开入口 [index.js](index.js) |
| 职责 | 读取、重算会员权益。付费发放和撤销由支付账本在原交易中处理。商品与附加奖励由接入项目定义 |
| 数据 | 默认保留 `grants`、`permanent`、`expiresAt` 和已有 `priorEntitlement`。时间单位为 UTC 毫秒，1 天为 24 小时，0 天表示永久。旧记录无明细时保留历史余额 |
| 身份与凭据 | 权益策略只接收服务端订单快照和当前账号权益。不能用客户端传入的天数、价格或会员标记决定发放 |
| 失败与重放 | 同一支付尝试只发放一次，部分退款保留权益，累计全退仅撤销该次发放，再按其余来源重算。重复通知不能重复扣减。策略抛错会回滚交易 |
| 验证 | 库根目录执行 `node --test tests/benefits*.test.js` 和 `node examples/buyout` |
| 发布与恢复 | 修改策略后验证订单和支付入口及所有权益读取方，检查老记录仍可读。恢复兼容版本时保留新产生的流水和授权 |

## 公开接口

```js
const { membership: { membership }, order, payment } = require('@marlon-z/wx-mini-commerce')
const store = { ...database, entitlement: membership.entitlement, recalculate: membership.recalculate }
const attempts = order.createAttempts({ store, checkout, catalog })
const ledger = payment.createLedger({ store, checkout, attempts, benefits: membership })
```

`database` 是接入项目提供的事务存储，`catalog` 和 `checkout` 为相应商品及结算实例。旧付费记录依照原协议处理。可在 [独立单项买断样例](../../examples/buyout/README.md) 查看完整的协议 2 组装步骤。

## 替换为其他权益

| 方法 | 约定 |
| --- | --- |
| `entitlement(record, now)` | 提供给存储适配器的当前权益视图。默认返回是否有效、是否永久和到期时间 |
| `canPurchase({ row, rights })` | 可选。单独传给 `order.createAttempts`。协议 2 签发前在事务内校验，只有返回 `true` 才放行。返回其他值时给出 `ALREADY_OWNED`，不影响已经发生的真实付款 |
| `grant({ row, rights })` | 提供一条授权的商品专有字段。默认仅接受合法的订单天数。返回 `null` 触发发放冲突复核。订单号、商户号、付款时间和权益起算时间均由账本绑定 |
| `activeDays(row, count)` | 本单有效授权对应的非负整数天数。永久会员、按项目买断的商品返回 0 |
| `recalculate(grants, record)` | 根据全部有效来源重新计算权益汇总对象。撤销只移除对应的实付来源。其余来源的明细由账本保存 |

策略必须是同步的纯计算，禁止外部请求。接口返回类型错误会导致 `INVALID_GRANT_POLICY`，事务不提交。附加权益如需随退款撤销，可通过账本的 `afterRefund(tx, openid, next, now)` 在同一事务中处理本项目数据。
