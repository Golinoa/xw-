# 目标站实测证据（2026-12-07，账号 admin_55）

> 采集方式：Playwright + Chrome，登录 https://trip.lipseo.com/login（字段 username/password/remember/_token，
> 按钮文案「登 录」），逐页读取渲染结果并直接请求 JSON / CSV 端点。以下全部是**真实响应**，不是推测。

## 1. 菜单与路由（登录后左侧导航）

仪表盘 / ；CRM管理 /leads（含 /leads/list）；审核工作台 /review；散拼业务 → 新建订单 /orders/create、
散拼订单 /orders；地接业务 → 新建团期 /orders/create?business_type=local_tour、地接订单 /local-tours、
报名管理 /local-tours/registrations；出团资源 /travel-resources；导游排期 /guide-schedule；
导游报账 /guide-fund-records；财务管理 → 收款管理 /customer-payments、付款管理 /supplier-payments、
批量结算 /supplier-payments/batch-settle、账户余额 /account-balances；数据分析 → 经营分析 /reports、
业绩统计 /statistics；基础数据 → 地区管理 /regions、供应商管理 /suppliers、线路管理 /routes、
客户管理 /customers；系统设置 → 操作日志 /audit-logs、系统设置 /settings/company、用户管理 /users、
角色权限 /roles。页脚「飞途OMS v3.8.18 © 2026」，服务有效期提示「有效期至 2026-12-14」。

系统设置二级导航（真实存在，复刻版缺多个）：
公司设置 /settings/company、附件管理 /settings/attachments、操作安全 /settings/operation、
付款方式 /settings/payment-methods、线路类型 /settings/route-types、供应商类型 /settings/supplier-types、
审批流程 /settings/approval、出发城市 /settings/departure-cities、客户来源渠道 /settings/customer-sources、
订单管理 /settings/order、地接设置 /settings/tour-options。

## 2. 订单导出（GET /orders/export）—— F29

响应头：`content-type: text/csv; charset=UTF-8`、`content-disposition: attachment; filename="orders_20261207_203305.csv"`。
带 UTF-8 BOM，CRLF 换行，**31 列，列序如下**（原文，一字不差）：

```
订单号,状态,团号,客户姓名,客户电话,客户邮箱,证件号,客户来源,线路/产品,线路类型,出发城市,天数,出发日期,成人,儿童,人数,产品详情,订单金额,已收款,未收款,供应商应付,已付款,未付款,收款笔数,付款笔数,应付款,预估利润,创建人,创建时间,修改时间,备注
```

样例行（注意 客户电话/邮箱/证件号/客户来源 在导出里是**空值**，尽管详情页有真实手机号 13560472198）：

```
ORD2026120700021,进行中,HN-WZS-1207,陶宇轩,,,,,海南三亚五指山五日度假,,,,2026-12-25,2,0,2,,1.00,0,1,0,0,0,1,0,4200,-4199,温,"2026-12-07 02:54","2026-12-07 03:03",
```

字段映射（逐列）：1 订单号 2 状态 3 团号 4 客户姓名 5 客户电话 6 客户邮箱 7 证件号 8 客户来源
9 线路/产品 10 线路类型 11 出发城市 12 天数 13 出发日期 14 成人 15 儿童 16 人数 17 产品详情
18 订单金额 19 已收款 20 未收款 21 供应商应付 22 已付款 23 未付款 24 收款笔数 25 付款笔数
26 应付款 27 预估利润 28 创建人 29 创建时间 30 修改时间 31 备注。
金额不带千分位、两位小数；时间格式 `YYYY-MM-DD HH:mm`（本地时间，不是 ISO）；含逗号的值用双引号包裹。

## 3. 订单日历（GET /orders/calendar-data?year=2026&month=12&business_type=standard）—— F16

200 `application/json`。**以日期字符串为键的 map**，只含有出发或回团的日期（实测 8 天 / 17 出发 / 17 回团）：

```json
{"2026-12-15":{"dep":[{"id":1481,"order_no":"ORD2026120700019","name":"王志远","product":"桂林阳朔漓江四日纯玩团","amount":1,"status":"active"}]}}
```

- 键名：`dep`（出发）/ `ret`（回团），值是数组。
- 条目字段：`id`（订单主键，数字）、`order_no`、`name`（客户名）、`product`（产品名）、
  `amount`（订单金额，数字）、`status`（`active` 等英文状态码）。
- 请求参数除 year/month 外还有 `business_type`（`standard` / `local_tour`），列表页切到日历视图时自动带上。
- 日历 UI：标题「2026年12月」+「今天」按钮，图例「🔵 出团 / 🟢 回团」，说明「团期：行程进行中 /
  点击有安排的日期查看详情」，格子内显示「N出团」「N回团」。

## 4. 订单列表工具栏（/orders）—— F17

视图切换：列表 / 日历 / 回收站 / 导出 / 汇总 / 列设置。
状态页签：全部 21 / 预订单 0 / 进行中 21 / 已锁团 0 / 已取消 0 / 待锁团 0。
筛选：状态下拉（全部状态/预订单/进行中/已锁团/已取消/待锁团）、日期类型（出团日期/创建时间/回团日期/修改时间）、
全部供应商、全部计调、更多筛选、查询、重置。
**批量操作按钮（真实存在）**：确认对账、取消对账、**批量锁团**、批量删除、取消选择、全选 / 取消本页。
另有：卡片 / 完整表格 视图、每行「展开更多」。

列表列（表头原文）：订单号 / 客户 / 客户来源 / 产品·地区 / 出发日期 / 供应商 / 订单金额 / 未收款 /
应付款 / 预估利润 / 收付款进度 / 状态 / 创建人 / 创建·修改时间 / 操作。
分页：显示第 1 到 15 条，共 21 条记录；每页可选 10/13/15/20/30/50/100。

## 5. 订单回收站（/orders/trash）—— F37

标题「订单回收站」+「返回订单列表」。列：订单号 / 客户 / 产品 / 订单金额 / **原状态** / 创建人 / **删除时间** / 操作。
空态文案「回收站为空」。页面有 `batch_action` 隐藏字段（支持批量），彻底删除走操作密码弹窗
（`opPasswordConfirm`「确认删除」+ 密码框），即「彻底删除」是独立于「恢复」的第二个动作。

## 6. 订单管理设置（/settings/order）—— F35

三块，表单字段名是真实的：

**A. 散拼订单列表显示列**（`section=standard_columns`、`column_order` JSON、`columns[]` 复选框）
团号 tour_code、客户 customer_name、客户来源 customer_source、产品/地区 product_name、出发日期 departure_date、
供应商 local_agent、订单金额 total_amount、已收款 paid_amount、未收款 unpaid_receipt、应付款 total_payable、
已付款 supplier_cost、未付款 unpaid_payment、预估利润 net_profit、毛利率 est_margin、收/付款进度 receipt_progress、
状态 status、创建人 creator、创建/修改时间 timestamps。每列可勾选「显示」+ 拖拽排序（⠿）。按钮「全选/全不选/保存设置」。

**B. 地接团期列表显示列**（`section=tour_columns`）
团号、团名/报名、出返日期、酒店住宿 resource_hotel、景点门票 resource_ticket、导游服务 resource_guide、
旅游保险 resource_insurance、车辆服务 resource_vehicle、签证 resource_visa、餐费 resource_meal、其他成本 resource_other、
当前应收、成本、收/付款进度、预计利润、状态、负责人、创建/修改时间。

**C. 订单业务设置**
- `order_auto_complete`（复选框）标题「收付款均达 100% 后自动锁团」。说明原文：
  「关闭时：需在订单列表手动点击"待锁团"标签，勾选订单后批量锁团，锁团按钮仅对拥有"锁团"权限的角色可见。
  开启时：当收款和付款均达到 100%，系统自动将订单标记为已锁团。」
  另有「提成规则在 业绩统计 → 员工提成核算 设置。」
- `business_mode`（下拉）标题「订单使用方式」，选项原文：仅散拼订单 / 仅地接订单 / 散拼订单与地接订单并用。
  说明「按所选模式显示业务菜单与新增入口；已有订单及财务记录保留。」

## 7. 审批流程设置（/settings/approval）—— F34

**收款与付款是两条独立的审批流**，字段名成对出现：

- 收款：`receipt_role_0`、`receipt_user_0`、`receipt_role_1`、`receipt_user_1`、
  `receipt_executor_enabled`、`receipt_executor_role`
- 付款：`payment_role_0`、`payment_user_0`、`payment_role_1`、`payment_user_1`、
  `payment_executor_enabled`、`payment_executor_role`
- 按钮：「增加审批级」（可加到第 2 级）、「保存设置」。

角色下拉选项原文：管理员 / 计调员 / 财务 / 销售（是**角色**，不是 permission 字符串）。
指定人下拉默认「任何人」，可指定具体成员（如「温」）。

## 8. 地接设置（/settings/tour-options）

- `partner_stores_enabled` 复选框（同行门店）。
- 团期状态字典 `items[<code>][name|position|active]`，实测 8 项：preparing 筹备中(10)、collecting 收客中(20)、
  formed 已成团(30)、closed_sales 停止收客(40)、travelling 行程中(50)、returned 已返程(60)、
  cancelled 已取消(70)、financial_closed 已封账(80)。
- 付款类型字典 `items[<code>][name|color|position|active]`，实测 4 项：company 公司直付(#3b82f6,10)、
  advance 导游备用金(#8b5cf6,20)、personal 个人垫付(#f59e0b,30)、credit 供应商挂账(#10b981,40)。
- 每项可删除（`_method=DELETE` + `code`）。

## 9. 操作安全（/settings/operation）

`operation_password` 密码框 + `clear_operation_password` 隐藏字段；说明「当前未启用，敏感操作仅弹窗确认」。
勾选清单 `checkpoints[]`（实测 21 项）：order.delete、order.complete、order.cancel、order.recover、
order.unlock、order.force_delete、customer.delete、customer.force_delete、supplier.delete、supplier.force_delete、
payment.delete、payment.force_delete、region.delete、route.delete、resource.delete、route.force_delete、
user.delete、role.delete、audit.clear、audit.delete。

## 10. 出发城市 / 客户来源渠道 / 付款方式

- 出发城市：字段 `name`、`sort_order`、`is_active`；实测 19+ 条（北京 1、上海 2、广州 3、深圳 4、成都 5、
  重庆 6、杭州 7、南京 8、武汉 9、西安 10、昆明 11、三亚 12、厦门 13、青岛 14、大连 15、沈阳 16、哈尔滨 17、长沙 19…）。
  说明「添加线路时可直接下拉选择出发城市，修改后即时生效」。
- 客户来源渠道：`parent_id`（**两层树**）、`name`、`sort_order`、`is_active`。实测一级：旅游平台(OTA)、
  实体门店与地推、老客户转介绍、新媒体与短视频、异业联盟合作、达人与KOL/KOC、企业与团队业务(B2B)、
  搜索引擎营销、社交与信息流广告、私域；二级如 携程/去哪儿/飞猪/同程旅行/美团酒旅/Booking·Agoda。
- 付款方式：`name`、`type`、`icon`（图片文件）+ `icon_path`；实测「收款方式」「付款方式」两组各 17 条
  （招商银行、建设银行、农业银行、中国银行、平安银行、邮政银行、交通银行、浦发银行、深圳农商银行、
  中信银行、广发银行、PayPal、云闪付、工商银行、微信、支付宝、现金）。

## 11. 新建订单表单（/orders/create）—— F13/F12/F15/F38

隐藏字段与控件名（真实）：`from_ai`、`order_type`（radio：正式订单 / 预订单）、`customer_id`、
`customer_name`、`customer_phone`、`adult_count`、`child_count`、`number_of_people`、`region_id`、
`route_id`、`product_name`、`tour_code`、`booking_date`、`departure_date`、`return_date`、
`product_details`、`order_unit_price`、`order_child_unit_price`、`total_amount`、`order_total_remark`、
`supplier_id`、`supplier_adult_unit_price`、`supplier_child_unit_price`、`supplier_cost`、
`supplier_people`、`supplier_cost_remark`、`contract_files[]`、`aiParseBtn`。

页面分区原文：订单阶段（正式订单/预订单）→ 客户与联系人（选择已有客户 / 客户名称* / 联系电话* / 成人·儿童）
→ 线路与团期（目的地树、线路/产品名称*、团号、预定日期*、出团日期*、回团日期*、产品详情及备注）
→ 基础应收费用（成人单价* × 成人 N 人 = ¥、订单金额*、订单金额备注）→ 其他应收费用（添加）
→ 基础应付成本（供应商*、成人单价*、成本总额*、成本金额备注）→ 其他应付成本（添加）
→ 合同附件（图片/PDF/Word，单文件最大 20MB）→ **AI 智能填写**（按钮「分析并填入表单」）
→ 订单摘要（团款应收/其他应收/应收合计/成本应付/其他应付/应付合计/预计利润/利润率，底部「保存后可申请收付款」）。

## 12. 订单详情（/orders/1483）

分区：头部（状态 + 订单号 + 客户 + 产品 + 出发日期 + 人数）+「打印与单据 / 修改 / 申请收款 / 申请付款」；
订单信息（客户与联系人、行程与团期）；金额与成本（应收项目表：# / 项目名称 / 金额 / 备注，
备注形如「报价：¥5,360.00 = ¥2,680.00×2人」；应付项目备注形如「成本小计：¥4,200.00 = ¥2,100.00×2人」）；
资金流水（应收/已收款/未收款/应付/已付款/未付款 + 收款记录表）；资金进度（收款/付款进度条 0% ¥0.00 / ¥1.00）；
利润核算（收入明细、成本明细、成本合计、预估利润「基于订单金额与计划成本计算」、净现金流「基于已收款与已付款计算，随收付款动态变化」）；
快捷操作（返回列表 / 转为预订单 / 锁团 / 取消订单 / 操作日志）。

## 13. 附件管理（/settings/attachments）

筛选：关键词 `q`、上传年份 `year`、业务类型 `category`（订单合同/客户资料/收款凭证/付款发票·报账/付款凭证/工作表附件）、
格式 `format`（图片/PDF/Word/其他）、排序 `sort`（大文件优先/最新上传）；表头：文件名称 / 关联单据 / 大小 /
上传日期 / 操作（预览 / 下载）；统计「共 N 个文件」「存储用量 已用 X / 共 1.00 GB」。
关联单据文案形如「收款 RCP2026120700001 · ORD2026120700021」「订单 ORD2026120700014」。
