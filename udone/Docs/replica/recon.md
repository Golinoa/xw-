# UdoneOMS 阶段1行为侦察（初稿）

日期：2026-12-07（Asia/Shanghai）
分支：replica/udone-oms
唯一行为真源：D:/Coding/UdoneOMS/udone/Docs/REPLICATION_SPEC.md
目标站：trip.lipseo.com（授权测试租户；2026-11-20 用户明确不再登录、不再清理目标站数据）
工作口径：视觉外观可不同；业务逻辑、布局、交互逻辑、页面结构对齐。复用 D:/Coding/UdoneOMS/udone 作为业务骨架，UI 验收对象为 D:/Coding/UdoneOMS/admin-clean/apps/web-antd。

## 1. 证据口径

按 REPLICATION_SPEC.md:19-32，禁止给整个模块笼统打“完成”：

- WIRE_VERIFIED：存档有 method、URL、请求字段或响应元数据；只证明已保存字段，不等于完整响应或业务成功。
- PAGE_VERIFIED：DOM/截图可证结构、字段、枚举、按钮与文案；HTML required 不等于服务端必填。
- EXECUTION_RECORD：历史记录有提交与回读，但无独立报文或最终快照；复刻系统必须重放验收。
- UNVERIFIED / DESIGN_PROPOSAL：证据不足或属于新系统设计选择；不得写成目标站既有事实。

features.csv 采用属性级证据标签，混合形式如 `WIRE_VERIFIED(request-only; response-not-archived)`、`PAGE_VERIFIED + EXECUTION_RECORD`、`EXECUTION_RECORD(no-wire)`。旧 ACTUAL_API_CATALOG 的 capture/confirmed 标签不继承。

## 2. 信息架构

### 2.1 登录与全局壳

- 登录页：标题“旅行社订单管理系统 / 欢迎回来”，字段 username、password、remember、隐藏 _token；仅 Bootstrap CSS 与 Bootstrap Icons；对应 public 截图证据。
- 登录后左侧纵向导航，顶栏展示用户、角色、公司与服务期限；公司侧栏主题有 dark/light，字号与 Logo 有配置字段。
- 证据：REPLICATION_SPEC.md:36-48；D:/Coding/feituOMS/replica/screens/trip-lipseo-public-01/README.md、capture.json；D:/Coding/feituOMS/replica/screens/trip-lipseo-authed-01/README.md、capture.json。

### 2.2 目标菜单 / 路由

业务导航：仪表盘 /、新建订单 /orders/create、散拼订单 /orders、新建团期 /orders/create?business_type=local_tour、地接订单 /local-tours、报名管理 /local-tours/registrations、出团资源 /travel-resources、导游排期 /guide-schedule、导游报账 /guide-fund-records、收款管理 /customer-payments、付款管理 /supplier-payments、批量结算 /supplier-payments/batch-settle、账户余额 /account-balances、审核工作台 /review、经营分析 /reports、业绩统计 /statistics、CRM /leads。
基础资料：地区 /regions、供应商 /suppliers、线路 /routes、客户 /customers、操作日志 /audit-logs。
系统：公司设置 /settings/company、用户 /users、角色权限 /roles、修改密码 /#、使用帮助 /docs、更新记录 /docs/changelog。
CRM：线索列表 /leads、公海 /leads/pool、回收站 /leads/trash、设置 /leads/settings。
订单快捷入口：/leads/list、/orders、/reports。
证据：authed capture.json links；REPLICATION_SPEC.md:957-976、1125-1136。

### 2.3 页面结构模式

列表页统一由筛选、状态页签、汇总、表格、分页组成；无记录显示空态与新增入口；高影响操作有确认文案；被引用供应商删除按钮禁用并说明原因；订单支持列表与日历。订单详情是业务聚合入口，承载财务项目/流水、游客、附件与状态操作。

## 3. 核心流程

### F01 登录、会话与权限入口（P0）

页面字段与登录请求元数据有证据；成功进入仪表盘、停用用户登录被拒有执行记录。退出、改密、会话即时失效、并发会话仍需复刻系统自行验收。角色代码 company_admin / operator / finance，权限页 60 项；不能由计数推导完整矩阵。

### F02 基础资料与客户（P0/P1）

供应商创建、回读、被引用删除保护有执行记录；线路创建与回读有执行记录；客户创建、空名服务端拒绝、删除有执行记录。客户生日落库、性别来源、标签关联、来源层级维护仍需补测或按新设计实现。订单内快捷新增客户/线路/供应商在 2026-10-02 补测中返回 200 并回填选择项。

### F03 订单生命周期（P0）

枚举：booking、active、completed、cancelled、to_lock。新建正式订单 -> active，新建预订单 -> booking；booking -> active 为 POST /orders/{id}/confirm-booking；active -> completed 为 /complete；completed -> active 为 /unlock 且 reason 必填；active -> cancelled -> active 为 /cancel、/recover；active -> booking 为 /mark-booking；对账 /batch-reconcile、/batch-unreconcile 仅改对账标记；删除进入回收站。to_lock 生成条件、自动锁团、取消对历史财务与报表影响未确认。

### F04 订单表单与金额（P0）

新建为同一长表单，order_type 切换正式/预订单；分区为客户与人数、线路与团期、基础及其他应收、基础及其他应付、合同附件、金额摘要。成人/儿童人数与单价联动，total_amount 可手填覆盖。应收/应付来自订单明细，利润=应收-应付，毛利率=利润/应收，客单价=订单总额/人数。服务端是否重算篡改金额未证明，复刻系统必须做负向用例。

### F05 收付款、审批与确认（P0）

收付款按订单分组，先选订单再选应收/应付项目；付款自动带出供应商联系人。测试配置为财务 -> 公司管理员两级审批，最终自动确认，无独立人工确认步骤。实际路由 /review/{customer-payments|supplier-payments}/{id}/reject|approve|undo-approve，驳回字段 reject_reason。待审收款占用额度，超额服务端拒绝并提示“金额超出项目剩余可收”，驳回释放，undo-approve 后已收回滚但在途占用保留。申请撤回、退款/冲正、关闭自动确认、重复提交、并发审批、同一级自审/越级/代理均未完全验证。

### F06 批量结算与余额（P0）

批量结算 POST /supplier-payments/batch-settle：选应付明细、填写日期/方式/金额、第二层复核明细后提交；样例应付 2300 -> 已付 2300 / 未付 0。审批是否跳过、重复结算、月结规则待补测。账户余额按付款方式分账户：期初 + 已确认收款 - 已付款；样例微信 +3000、建设银行 -4800，总余额 -1800。

### F07 报表、业绩与审计（P0/P1）

经营分析含总览、订单明细、供应商统计，可切日期范围与日期字段；订单总数口径为进行中 + 已锁团，已取消不计入。业绩按创建人等维度展示。审计显示时间、操作者、对象、动作与详情。下钻、CRM 漏斗有数据态、零分母、取消状态影响、角色过滤仍需验证。

### F08 CRM（P1/P2）

线索字段包含姓名/联系方式、目的地、出发城市、日期、人数、预算、来源、出游类型、意向、阶段、跟进、创建人/负责人。阶段可见新线索、需求沟通、报价中、方案确认、已成单、已放弃。目标站新线索完整字段提交返回 HTTP 500，列表无新增，因此跟进之外的认领、分配、回收、转客户/订单、去重没有成功链证据。

### F09 游客、附件、导入导出（P0/P1）

游客弹窗支持逐行填写与 CSV 导入；模板 /templates/tourist_import_template.csv，表头姓名、手机、证件类型、证件号、成人/儿童、年龄、性别、备注；导入为追加模式；人数不匹配只警告，不强制一致。合同与凭证 PDF 上传成功；认证会话下载 200，未登录重定向登录页；对象级授权未验证。订单 CSV 导出返回 UTF-8，31 列；筛选与角色过滤待测。

### F10 系统设置（P1）

公司设置含公司信息、操作安全、付款方式、线路类型、供应商类型、审批流程、出发城市、客户来源、订单设置。侧栏主题保存与回读有执行记录；Logo、字号、全部资料与配额待测。审批配置字段包括角色、指定人、自动确认与撤回开关；两级角色/撤回开关已读取，保存未执行。

### F11 AI 与租户边界（P2 / P0 工程门禁）

POST /orders/ai-parse 请求字段 raw_text，响应含 success、data、fields(ok|required|suggested)、enriched。历史回读显示解析同时创建客户与线路并返回 _customer_id/_route_id，未创建订单。推荐“解析建议 -> 用户复核 -> 显式创建/关联”属于 DESIGN_PROPOSAL。租户隔离、同租户本人/全部范围、文件/导出鉴权、停用会话即时失效均为复刻系统 P0 工程验收，不从目标站推导事实。

## 4. 优先级建议

- P0：登录与壳、客户/供应商/线路基础 CRUD、订单创建/编辑/详情/状态机、应收应付与金额、收付款申请与两级审批、批量结算、余额、核心报表、附件上传、角色权限基础、租户与金额工程门禁。
- P1：标签/来源/地区/字典/用户/权限矩阵细化、CRM 线索与跟进、公海、通知、导入导出、审计、公司设置、订单设置、回收站、导游/地接/出团资源等扩展菜单。
- P2：AI 解析、AI CRM 建议、统计深下钻、复杂报表口径、外部支付/消息/OTA/电子合同。

## 5. 旧 ERP 复用映射（初判）

- 后端模块可直接承接：D:/Coding/UdoneOMS/udone/apps/api/src/modules/orders、customers、suppliers、routes、finance、finance-applications、approvals、settlements、balances、reports、crm、tourists、tenant-attachments、audit、notifications。
- 前端业务视图可承接：D:/Coding/UdoneOMS/udone/apps/web/src/views/orders/*、customers/*、suppliers/*、routes/*、finance/*、settlements/*、balances/*、reports/*、crm/*、audit/*。
- UI 验收入口：D:/Coding/UdoneOMS/admin-clean/apps/web-antd；wrangler assets.directory 指向 ../admin-clean/apps/web-antd/dist。
- 共享契约真源：D:/Coding/UdoneOMS/udone/packages/contracts。
- 技术栈保持不变：Vue 3 + TypeScript + Vite + Ant Design Vue + Hono on Cloudflare Workers + Supabase Auth/Postgres/RLS/RPC。

## 6. 未决事项

- 用户说“组件颜色可不同，业务逻辑/布局/交互逻辑/页面结构一样”，因此视觉差异不进入像素级验收，但布局结构、按钮位置关系、信息层级与流程必须对照页面证据。
- 目标站不再登录、不再清理；所有补测只在复刻系统做。
- 不提交 secrets、真实个人财务数据，不写臆造目标行为。
- 三个只读子任务中 evidence-audit 已交付；pm-recon 与 arch-map 结论待并入后再更新本文件与 features.csv。
