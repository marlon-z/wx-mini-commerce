# 搭木 DamuKit · 界面图集

[回到项目首页](../../README.md) · [让 AI 接入](../../README.md#让-ai-接入) · [本地预览](../../README.md#先看效果)

以下 15 张图使用搭木 2.0.4 的页面模板和示例数据离线渲染。金额、订单、用户及 CloudBase 用量均为虚构样例，点击图片可查看原图。

## 工作台与交易

| 管理工作台 | 订单中心 | 云资源 |
| :---: | :---: | :---: |
| [<img src="dashboard.png" width="168" alt="管理工作台，按日期汇总收款、退款、会员和云资源">](dashboard.png) | [<img src="orders.png" width="288" alt="订单中心，在七天内按订单号或流水片段查询付款结果">](orders.png) | [<img src="resources.png" width="210" alt="云资源，查看 CloudBase 资源点余量和用量分布">](resources.png) |

## 订单售后与对账

| 订单详情 | 发起退款 | 收支对账 |
| :---: | :---: | :---: |
| [<img src="detail.png" width="210" alt="订单详情，查询付款凭据、权益变化和时间线">](detail.png) | [<img src="refund.png" width="282" alt="发起退款，核对原付款可退金额和退款原因">](refund.png) | [<img src="finance.png" width="173" alt="收支对账，对照累计收支、期间净收和逐笔记录">](finance.png) |

## 买家与商品

| 会员中心 | 我的订单 | 商品管理 |
| :---: | :---: | :---: |
| [<img src="member.png" width="231" alt="会员中心，查看会员状态、卡种价格和期限">](member.png) | [<img src="history.png" width="223" alt="我的订单，买家查看已完成与已退款订单">](history.png) | [<img src="products.png" width="211" alt="商品管理，核对会员卡的销售状态和渠道">](products.png) |

## 用户与权限

| 用户档案 | 人员与权限 | 操作审计 |
| :---: | :---: | :---: |
| [<img src="users.png" width="203" alt="用户档案，查看会员概览和有效期">](users.png) | [<img src="personnel.png" width="231" alt="人员与权限，查看负责人和工作人员授权">](personnel.png) | [<img src="audit.png" width="231" alt="操作审计，按操作号和处理状态查找后台操作">](audit.png) |

## 搜索与维护

| 全局查找 | 更多 | 版本记录 |
| :---: | :---: | :---: |
| [<img src="search.png" width="222" alt="全局查找，按订单号、交易单号或用户 ID 查找记录">](search.png) | [<img src="settings.png" width="222" alt="更多，进入版本、人员和审计页面">](settings.png) | [<img src="versions.png" width="222" alt="版本记录，查看当前版本、检查更新及 AI 接入指令">](versions.png) |

## 复核布局

在商业库根目录，用 macOS、Node.js 22、微信开发者工具稳定版自带的 wcc 和 Chrome 运行以下命令。第一条生成全部参考图，第二条检查小屏。生成目录显示在输出的最后一行。

```sh
node tools/screens/preview.js . 390
node tools/screens/preview.js . 320 dashboard resources orders versions
```

工具只在临时目录组装游客工程。它用实际页面控制器、WXML 编译结果与 WXSS 生成本地页面，以 2 倍像素输出。订单详情和退款表单只提供演示用查询。工作台与版本页展示两端同版的示例，未连接真实服务。测试脚本、图片和演示数据均不装配进应用。微信原生控件、字体、遮罩、键盘和安全区仍需在微信内检查。详见[验收清单](../acceptance.md)。
