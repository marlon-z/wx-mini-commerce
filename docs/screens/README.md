# 商业系统 2.0 界面参考

**这 15 张图是离线模板参考渲染。金额、订单、用户和云资源用量均为虚构样例。** 真机和线上数据需在目标项目中独立验收。

| 工作台 | 云资源 | 订单中心 |
| --- | --- | --- |
| [![工作台](dashboard.png)](dashboard.png) | [![云资源](resources.png)](resources.png) | [![订单中心](orders.png)](orders.png) |

| 模块 | 页面 |
| --- | --- |
| 交易与财务 | [详情](detail.png) · [退款](refund.png) · [财务](finance.png) · [商品](products.png) |
| 会员 | [用户档案](users.png) · [会员页](member.png) · [我的订单](history.png) |
| 管理 | [搜索](search.png) · [更多](settings.png) · [人员](personnel.png) · [审计](audit.png) · [版本](versions.png) |

## 复核布局

在商业库根目录，用 macOS、Node.js 22、微信开发者工具稳定版自带的 wcc 和 Chrome 运行以下命令。第一条生成全部参考图，第二条检查小屏。生成目录显示在输出的最后一行。

```sh
node tools/screens/preview.js . 390
node tools/screens/preview.js . 320 dashboard resources orders
```

工具只在临时目录组装游客工程。它用实际页面控制器、WXML 编译结果与 WXSS 生成本地页面，以 2 倍像素输出。订单详情和退款表单只提供演示用查询。测试脚本、图片和演示数据均不装配进应用。微信原生控件、字体、遮罩、键盘和安全区仍需在微信内检查。详见[验收清单](../acceptance.md)。
