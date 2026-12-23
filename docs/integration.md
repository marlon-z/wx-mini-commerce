# 在新的微信小程序接入商业系统 2.0

## 1. 定位版本和项目

打开目标项目。阅读项目规则，确认主包路径、原订单入口、分包、云函数、微信身份、商品、权益及账本。记录可恢复的提交和配置。首次接入使用满足 [标准后台](admin-standard.md) 的最新兼容稳定版。在没有相应稳定版时，按用户选定的开发分支固定完整提交。通过公开的 HTTPS 地址即可读取本库。分发项目代码时保留 [MIT 许可和版权声明](../LICENSE.md)。

```sh
git submodule add https://github.com/marlon-z/wx-mini-commerce.git packages/commerce/kit
git -C packages/commerce/kit switch --detach v2.0.4
git add packages/commerce/kit
git -C packages/commerce/kit rev-parse HEAD
node packages/commerce/kit/tools/release.js digest
```

上述示例适用于首次接入。对照 [v2.0.4 发行记录](https://github.com/marlon-z/wx-mini-commerce/releases/tag/v2.0.4)，核实提交及源码摘要后再装配。已有子模块的项目复用原目录。记录提交、版本、协议、摘要和开发渠道，固定实际构建版本。不要仅修改版本号。仅想查看纯净工程时，进入商业库执行 `node tools/assemble.js ../commerce-preview`，目标应为新目录。游客工程只用于本地验收。

## 2. 交接页面与主题

1. 以 [console.json](../contracts/console.json) 注册主包与 admin 分包页面。比对 [纯净应用](../ui/standalone/app.json) 的页面注册和 [接线示例](../ui/standalone/admin/application.js)。保留目标小程序自己的启动页、原支付入口、返回栈和安全区。
2. 使用 [client-files.js](../tools/client-files.js) 的 `collect()` 读取整个映射。逐项核对项目自有文件，先将专属字段、操作、业务栏、历史单映射等提取到适配器。特别检查旧版 admin/index 同名文件。只有已移交的生成路径才能加入忽略清单，遇到未交接的同名代码先停止覆盖。
3. 调用 `materialize(小程序根目录,映射)`，由构建生成 `utils/commerce-sdk/build-info.js` 中的 build 和 kitVersion。对照 [页面装配](../ui/README.md) 补齐宿主适配器、时间线模板和空扩展。现有应用不要导入游客身份或离线服务替身。公共页面及组件不进入宿主的 Git 文件清单。
4. 会员页导入 templates/membership.wxml、membership.wxss 和 payment-confirm 模板及样式。外层加 commerce-member。按[独立会员页](../ui/standalone/pages/index/index.wxml)绑定 planPicker、commerceServices、commerceAdminEntry 和 paymentConfirm。卡片传 id、title、enabled、duration、priceLabel、description 等展示字段，保留宿主报价与购买控制器。各入口对应 onSelectCard、onOrders、openAdmin、onDevExternal、onContactError。使用页面内的授权结果控制管理入口。
5. 在 admin/application.js 声明 supportsPermanent，并保持与真实商品目录一致。设置业务适配器和权限，空项目使用空扩展。不要用全局样式覆盖主题。
6. 在宿主构建末尾执行 `require('./packages/commerce/kit/tools/verify-console').verify(小程序根目录)`。每次从干净检出重新组装，开发与正式包都要验证。

### 生成新包的内置版本

在宿主构建脚本中，向已交接的干净输出目录装配公共文件。示例使用相对宿主根目录的路径，调用方传入小程序代码目录和宿主构建号。

```js
const fs = require('node:fs')
const path = require('node:path')
const { collect, materialize, buildInfo, buildInfoSource } = require('./packages/commerce/kit/tools/client-files')

function assembleSharedClient(app, build) {
  materialize(app, collect())
  fs.writeFileSync(path.join(app, buildInfo), buildInfoSource(build), { flag: 'wx' })
}
```

`build` 是小程序自身的三段构建号，例如 `2.2.0`。`buildInfoSource` 从当前搭木依赖的 `package.json` 读取 `kitVersion`。每次预览、体验和正式构建都使用同一生成逻辑。已有脚本替换原来的写入步骤，避免重复装配。旧 `clientVersion` 可留作已发布记录，不能传给新构建。用 `verify-console.js` 核对本次生成的两个版本号。只更新兼容云端时沿用原包，无需重新生成。

## 3. 接通后台

- 单函数项目参照 [CloudBase 入口](../adapters/cloudbase/function.js)。自组装 createCommerce 的宿主将 `reader(target.envId)` 作为 resources 传入，复用服务实例及缓存。仅在服务端添加 [server-package.js](../tools/server-package.js) 所列 SDK。保留既有入口、调用身份及旧交易兼容层。
- 分服务项目从 [admin](../modules/admin/README.md) 复用 workspaceSource、workspaceActions 和 resourceAction。分别注册 studio.overview、studio.search、ops.health。传入原有交易及会员服务，避免重新计算收支和鉴权。操作按角色投影。
- 按[版本检查与远程升级](remote-update.md)接入 `studio.version`。分服务项目需注册 `updateActions(access, services)`，向管理入口提供已核实的云端搭木版本 `commerce.version` 和对应的源码摘要 `commerce.sha256`。同时核对 `studio.overview` 和 `studio.version` 的 `kitVersion` 入参与 `edition` 返回值，保留旧客户端省略新字段的调用。管理服务需能通过 HTTPS 读取 [GitHub Pages 版本清单](https://marlon-z.github.io/wx-mini-commerce/latest.json)和备用的 `api.github.com`。两者都可匿名读取，无需为宿主配置令牌或工作流。
- 分服务应用按受影响的模块列出全部部署目标，逐个核对实际包摘要和回读结果。整套部署完成后再登记新版本，未完成时保留上次完整部署记录并注明剩余服务。不能把单个管理函数的升级当成整套服务都已交付。
- 环境、权限、集合、商品、回调、对账触发器逐项核对。保持每类通知单入口、唯一对账任务。服务端更新和客户端提审按本次授权分别执行。不得用另一个项目的凭据或数据进行初始化。
- 沿用原有权益与历史订单。原业务号、支付尝试号和平台交易号均应可按现有规范查回。新旧协议混合时回归旧单售后、迟付、续费、退款、重复通知和原有账单。

## 4. 验收

运行 [验收清单](acceptance.md)。用负责人账号实际点击「版本记录 → 检查更新」，对照内置版本、最新正式版及云端部署记录。若按本版新装配并完整部署，应能在新预览核对内置和云端搭木均为 2.0.4。已有项目按[升级手册](upgrade.md)另查旧客户端兼容性与微信发布证据。单独记录检查结果和远程工作流启用情况。独立报告离线验证、目标环境、真机与发布结果。接入人不需要知道其他项目名称或历史对话。
