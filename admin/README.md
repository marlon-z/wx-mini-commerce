# 管理界面模型

[入口](index.js) 仅提供离线展示、筛选和账单解析。版本跟随宿主锁定的商业库。只将本目录的 JavaScript 文件随宿主管理分包构建，宿主页面负责调用[管理服务](../modules/admin/README.md)、文件权限、保密遮罩和错误提示。

```js
const { format, search, bill } = require('./admin/index')
const tabs = format.tabs(action => profile.permissions.includes(action))
const filters = format.orderFilters({unlock:'编辑器授权'})
const range = search.period(search.select(7))
const payload = search.lookup('1217', true, range)
```

- `format.tabs` 根据本次权限生成订单及对账入口。宿主可扩展导航项与商品名称。每次回前台须先重取权限，再恢复可见页面。客服的精确查询传 `search.lookup(fullId,false)`。服务端始终独立鉴权。
- `search.select` 支持最近 1、7、30 天，`choose` 支持自定义日期。`period` 将北京时间自然日转为左闭右开的毫秒区间。模糊查询最多 93 天。`results` 对旧服务的单条命中复核当前筛选条件。
- `bill.parse(text)` 解析 1 至 500 行，返回 `mapping/rows/assumed`。宿主读文件前检查 `bill.MAX_FILE` 字节限制。金额转为人民币分，缺币种列时提示用户核实。重复列、精度丢失的编号及非法金额抛错。确认映射后只提交服务端必需字段。
- `bill.csv(items,format.time,title)` 使用实际时间或手动入账时间，最后一列标明入账方式，保留编号并防护公式前缀。仅在导出授权仍有效时写文件并及时清理。模型不读写存储、不发网络请求。
- 在库根执行 `node --test tests/admin.test.js`，再验证宿主页面权限、搜索与账单流程。升级和回退均随宿主客户端重新构建，已发布的客户端逻辑按平台审核发布流程更新。
