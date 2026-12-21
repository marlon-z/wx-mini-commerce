# 应用扩展

通用代码和样式在本库修复。各应用维护自己的配置、入口、数据、扩展和计费策略。

| 扩展点 | 约定 |
| --- | --- |
| 菜单与权限 | 运行时注册 extensions，动作名使用 ext.模块.动作。应用的 extensionPage 必须返回本地已注册的 /admin/extensions/模块/index。服务端再次核验权限 |
| 概览 | 由 workspaceExtension 声明 fields 和 overview。服务端限制角色，返回声明的投影字段。客户端 overviewPanel 输出标题、入口、状态、字段和空提示。禁止覆盖金额、日期或角色 |
| 综合搜索 | scopes 逐项声明允许的角色，lookup 返回允许范围内的结果。客户端声明 searchScopes、matchesSearch 和固定路由。不要发送原始身份或完整记录到日志 |
| 快捷与导航 | 在 admin/application.js 配置 shortcutsAfter、shortcutAliases、shortcutParams、nav、navTargets、markers、more 和 settings。无注册时返回空列表或空值 |
| 业务栏目 | 公告用 overviewPanel 展示标题及跳转，专属内容、发布策略及投放位置留在应用。渠道分析通过扩展页、统计字段和筛选器接入，明确周期与归因 |
| 会员专属内容 | 会员头图、权益对比、额度、活动、赠卡及补偿规则由业务提供。共用选卡模板、账户服务及订单中心。业务字段使用 admin/commerce 的 extra 插槽 |
| 计费 | 基础会员按确认付款授予权益。非会员产品可替换 benefits，参考 [按件授权](../examples/buyout/)。积分、时长和 Token 使用单独的用量记录，现金只计真实收退款 |

工作台扩展可参阅 [服务测试](../tests/workspace.test.js)，页面导航参阅 [组装测试](../tests/ui.test.js)。未注册活动时，不建立活动数据，不显示占位菜单。已注册但无权限的扩展不能通过直接调用访问。
