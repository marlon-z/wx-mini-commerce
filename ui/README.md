# 小程序界面

[工作台标准](../docs/admin-standard.md) · [主题](../docs/ui-standard.md) · [页面交接](../docs/integration.md) · [扩展](../docs/extensions.md)

## 快速验收

在仓库根目录执行以下命令。目标目录必须尚未创建。

```sh
node tools/assemble.js ../commerce-preview
node --test tests/ui.test.js tests/assemble.test.js tests/runtime.test.js
```

将生成的 `../commerce-preview/` 导入微信开发者工具。默认以游客身份打开，调试基础库需支持自定义导航。会员中心展示空商品目录，进入「我的订单」可以查看空列表。进入「管理工作台」可访问交易、会员、财务和更多设置。在「更多 → 版本记录」中查看 AI 接入指令。

开发预览只读，无默认商品、订单、用户、活动或支付凭据。工作台中零值来自本地空集合。只有开发版或无账号的开发者工具能使用这条离线路径。未配置服务的体验版和正式版不会获得预览权限。离线入口不初始化云开发，不执行支付、客服、转发和管理写入。仅给打包工具传入 AppID 不会启用云服务。

`tests/ui.test.js` 使用组装后的页面、真实服务处理函数、本地内存库与模拟微信接口，覆盖订单确认、关闭页面中断、回调、权益发放、全额退款、只读控制、权限变更及扩展注册。只有测试会在临时目录连接这套内存库。该验证不包含真机收银台、微信通知绑定及线上部署。

## 源码归属

| 位置 | 归属及用途 |
| --- | --- |
| `ui/shared/` | 所有应用共用的管理工作台、搜索、资源详情、主题、选卡及账户入口、结算确认、订单中心、自定义导航、交易与会员后台、审计、人员、版本及 AI 指令 |
| `ui/standalone/` | 独立项目启动页、基础会员业务接线和空扩展适配器 |
| `client/` 与 `admin/` | 客户端 SDK，按工具映射分别进入主包和管理分包 |
| 宿主仓库 | 会员页的业务内容、环境与平台适配、特有栏目及运行配置 |

独立包用 `tools/client-files.js` 的 `collect({standalone:true})`。已有应用调用 `collect()`，只获取公共页面与 SDK，保留宿主适配器。使用 `materialize` 写出，补齐受信的构建信息，最后运行 `validate`。可对照独立包的目录建立适配器。公共缺陷在本库修复并补回归测试。禁止编辑宿主的生成路径。修改页面、客户端脚本或样式时记录客户端变化，按微信流程重新提审及发布。

## 接入约定

1. 宿主合并[标准路由](../contracts/console.json)，保留站点地图和会员页业务逻辑，使用[公共选卡和账户模板](shared/templates/membership.wxml)。工作台由商业库装配。管理分包不允许分享和索引。订单分享只返回公开首页。朋友圈单页不读取订单或身份。后台沿用 `admin/studio/page.js` 的可见性遮罩、重新鉴权及失效请求丢弃机制。
2. 环境由受控构建提供。独立入口的配置结构见 `standalone/utils/commerce-target.js`。仅在对应应用已配置服务端、明确允许接入时，宿主将自己的目标设置为 `{mode:'live', env:'本应用的云环境 ID', cloudName:'commerce'}`。密钥仅留在服务端。不要通过 URL、剪贴板或云返回值指定函数和环境。控制台中的 OpenID 由当前微信身份获取，不从启动参数传入。
3. 独立入口通过 `target().invoke(service, event)` 分发 `order`、`member`、`admin` 三类调用。支付回调和对账只由受信服务端触发。主包依赖 `utils/commerce-options.js`、`utils/cloud-target.js`、`utils/membership.js`、`utils/cashier.js`、`utils/timeline.js` 和 `templates/timeline.wxml`。宿主可以继续使用分立的服务入口和独立的收银台适配器。
4. 管理界面通过 `admin/application.js` 声明菜单、导航、审计与版本模块名称。扩展菜单要求服务端返回已授权的菜单，操作名前缀为 `ext.<id>.`。仅当宿主的 `extensionPage(id)` 映射到已在本地注册的 `/admin/extensions/<id>/index` 时才展示入口。扩展页自行复用管理页面权限验证，服务端仍需校验每次请求。
5. `admin/commerce/extensions.js` 提供业务栏目、编辑动作和数据投影。宿主的 `*-extra.wxml` 插槽只承载专属字段。未使用的插槽沿用空块，未注册的业务不显示、不建立数据。导出、开发演示与服务版本分别由 `export-file.js`、`simulation.js` 和 `admin/service-versions.js` 适配。
