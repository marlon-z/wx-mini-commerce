# 独立商业服务

不依赖任何业务仓库。Node.js 22 在库根目录即可离线验收。

```sh
node examples/standard
node examples/buyout
node --test tests/runtime.test.js
node tools/assemble.js ../commerce-preview
```

第一个示例使用内存库和本地签名通道，实收 1200 分，重放通知仍为 1200 分，部分退款 400 分后净额为 800 分且权益有效，累计全额退款后净额为 0 且这笔权益失效。第二个示例演示非会员商品按项撤销。测试还覆盖空库、商品发布、权限授予和收回、手动权益、同笔重试、缺失通知时的定时对账以及组装后的页面与服务联调。均无真实付款、外发或线上数据改动。

## 接入项目

1. 将项目自己的配置、扩展和接入脚本保存在项目仓库。每次在新目录组装，构建后用接入脚本填充以下文件。不要将生成的商业系统副本放入版本控制。
2. 单函数入口为 `cloudfunctions/commerce/index.js`。按 `application.json` 填入自己的 `appid`、`envId` 和 `scope`。模板默认空配置，返回 `NOT_CONFIGURED`。客户端 `miniprogram/utils/commerce-target.js` 的连接配置为 `{mode:'live',env:环境ID,cloudName:'commerce'}`。离线预览只提供查看体验，不能生成订单或收款。
3. 一个小程序使用自己的环境、数据库和凭据。按 `collections.json` 里对应作用域创建私有集合，禁止客户端直接读写。订单对账按 `nextCheckAt` 升序，运营核验任务按 `status,createdAt` 升序，用户订单查询按 `appid,env,openid,createdAt,_id`（时间及编号降序）准备索引。人员、审计和报表等其他组合索引按项目查询启用。开发使用 `dev`，正式使用 `live`，禁止重用其他应用的记录或凭据。
4. 使用 Node.js 20 或更新的事件函数，按生成的 package.json 安装 SDK。仅开放微信小程序鉴权入口，禁止公网调用。微信身份取自本次调用上下文和 SDK 校验。管理员、APPID、环境、支付来源均不能由客户端自报。
5. 负责人在本应用取得自己的 OpenID 后，在受信任的本地流程计算 UTF-8 SHA-256 十六进制小写前 32 位，作为服务端 `ADMIN_OWNER_DIGEST`。空值关闭后台。管理写操作须显式开启 `ADMIN_WRITES=on`，`ADMIN_DISABLED=on` 关闭管理入口。授权其他人员前，对方需在本应用查看用户 ID，身份凭据 24 小时有效。管理员账号失效后服务端在下一请求重新检查。
6. `cards` 默认空数组，声明商品后还须在后台保存、核实并发布，单独写入配置不会上架。仅月度会员的示例为 `[{"id":"month","title":"月卡","days":30,"price":1200,"productId":"monthly_pass"}]`。金额为整数分，会员天数 0 表示永久。指定的道具编号固定，不填时由负责人发布时核实绑定。不得重复使用已绑定商品的编号变更价格或权益。
7. 真实虚拟支付由项目负责人配置，仅服务端使用 `XPAY_APP_ID`、`XPAY_APP_SECRET`、`XPAY_APP_KEY`、`XPAY_OFFER_ID`、`XPAY_ENV=0`。正式购买另需 `XPAY_PURCHASES=on` 和 `XPAY_LIVE_PUBLIC=on`，苹果渠道另需 `XPAY_IOS_PURCHASES=on`。关闭销售开关后应保留处理在途通知和历史退款所需凭据。开发作用域不会接受正式支付。不要把任何密钥传到前端、日志或发行包。
8. 在正式开售前核对原绑定与回退入口。每个应用仅绑定一处 `xpay_goods_deliver_notify`、一处 `xpay_refund_notify` 和一个对账定时器，单函数模式下都交给 `commerce`，触发器名称与 `triggerName` 一致，默认 `reconcile`。构建不会自动安装触发器、切换通知或开售。真实支付和退款须在接入项目上另行验收。

## 云资源读取

[云函数适配器](../../adapters/cloudbase/function.js)在创建服务时注入 `reader(target.envId)`。直接调用 `createCommerce` 的应用可传入同一[资源读取器](../../adapters/cloudbase/resources.js)作为 `resources`。在函数初始化时创建一次，避免反复创建缓存。只使用服务端临时身份和固定环境，不接收客户端传入的云 API、凭据或环境名。

服务包包含 `tencentcloud-sdk-nodejs-tcb`。云函数角色按目标环境核对 `DescribeQuotaData`、`DescribeBillingInfo`、`DescribeBaasPackageList`、`DescribeEnvAccountCircle`、`DescribeCreditsUsage`、`DescribeCreditsUsageDetail` 读取权限。查询只在已授权的 `ops.health` 请求发生时启动。同一实例合并并发读取，成功缓存 15 分钟，失败后 2 分钟再尝试。旧值最多保留 1 小时，跨北京时间日期失效。界面显示查询时间，未授权或无数据时不得以零代替。详见[工作台接口和角色](../admin/README.md#统一工作台)。

## API 和扩展

`createCommerce(options)` 在服务端初始化，返回 `order`、`member`、`admin`、`payment` 四个函数。前两者成功直接返回业务字段，失败返回 `{error}`。管理请求传 `{action,payload,requestId}`，响应为 `{ok,profile,data}` 或 `{ok:false,code,message}`，同一写操作重试沿用 requestId。客户端通过 `service` 选择前三者。支付事件只能由平台回调或定时触发，不能选择 `service:'payment'`。示例见 [用例](../../tests/runtime.test.js) 和 [调用方](../../examples/standard/index.js)。

| 入口 | 动作 |
| --- | --- |
| order | status、createOrder、orderHistory、checkoutExited、syncOrder、closeOrder、hideOrder、checkPaymentTask |
| member | status、identity |
| admin | profile、orders、finance、products、members、staff、audit、studio 等动作，按 profile.permissions 显示 |
| payment | 查单、通知、退款和对账共用同一结算及权益规则 |

无扩展时不显示菜单，也不创建活动、配额和奖励数据。项目在自己的云函数入口将受信任代码传给 `createHandler({target,cloud,extensions,benefits})`，不从网络获取代码。独立的 `extensions` 数组中每项声明唯一 id、version、actions 及可选 menu。菜单必须引用同一扩展的读取动作。原生页面路径在自己的 `admin/application.js` 中由 `extensionPage(id)` 映射到 `/admin/extensions/<id>/index`，并随项目一起注册到小程序。示例仅声明接口。

```js
const extensions = [{
  id: 'usage', version: 1,
  menu: {title: '用量', action: 'ext.usage.read'},
  actions: {
    'ext.usage.read': {roles: ['owner', 'viewer'], write: false, run: readOwnReport}
  }
}]
```

动作必须含 owner 角色。写入动作在 `ctx.atomic(async tx => …)` 内完成写入并使用 `ctx.audit` 记录摘要，事务内复核操作者权限。额外集合通过 `target.names` 扩展当前作用域完整映射，禁止覆盖公共表。扩展代码与主应用同属信任边界，不支持执行用户提交的脚本。

替换会员计费策略时同时提供 `grant`、`recalculate`、`activeDays`、`entitlement`、`canPurchase` 和 `accessForOrder`。缺失方法则启动失败。退款时公共账本移除对应交易的授权，再由 `recalculate` 汇总剩余授权。项目保留已售商品历史绑定。非会员策略不显示会员管理动作，应由项目提供对应的展示与扩展。参见 [按项授权](../../examples/buyout/index.js)。

已有分服务的小程序直接引用相同的订单、支付、会员、管理工厂，按角色保留独立权限和部署边界。`contracts/standalone.json` 只标记独立装配入口。升级时核对实际引用模块、接口版本和部署摘要，保留历史版本与原始数据，不能将组装成功视为云端已经生效。
