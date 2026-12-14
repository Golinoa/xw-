# 地接报名名单（admin-clean 侧）：报名管理页重写成真名单

日期：2026-12-14

## 今日完成

- 重写 `admin-clean/apps/web-antd/src/views/local-tours/registrations/index.vue`（397 → 640 行）：
  删掉 `gapTitle`/`gapBody` 提示块（原 229-235 行）与 `alert-info`，删掉没有消费方的 `products` 状态；
  改成「团期 Select + 报名状态 Select + InputSearch + 重置 + 刷新」筛选条 → 汇总条 → 真名单表格 → 真分页。
- 新增 `registrations/registration-display.ts`（纯逻辑）：状态文案/徽章、`registrationNextAction`、`registrationPhoneText`（明文→掩码→空）、
  `departureOptions`/`isDepartureBookable`/`pickDefaultDepartureId`、`pageCountOf`/`clampPage`/`rosterNumbers`（含剩余名额）。
- 新增 `registrations/registration-display.test.ts`（23 用例）与 `registrations/registrations.parity.test.ts`（12 用例，源码文本断言）。
- i18n：`src/locales/langs/{zh-CN,en-US}/business-orders.json` 的 `registrations` 段按字母序整体重写，两语言同步；
  新增名单列/状态/分页/汇总/打码提示等键，删除 `gapTitle`/`gapBody`。
- 名单读 `listLocalTourRegistrations`（params `tourId`，body 带 page/pageSize/sort/order/keyword/status），
  状态流转读 `updateLocalTourRegistrationStatus`（params `registrationId`+`tourId`，body `status`）；报名登记仍走 `createGroupTourBooking`。

## 关键决策

- 汇总条的所有数字（条数/人数/已确认人数/上下限/剩余名额）都取服务端 `summary`，不用当前页的行累加——
  前端累加会在翻页时变，也会在服务端裁剪/筛选时对不上。
- 加载失败与空列表分开：团期失败 `loadFailed`、名单失败 `rosterFailed` 各自 alert；空态三分支
  （没选团期 / 一个团期都没有（可写时按钮跳 `/local-tours`）/ 该团期还没有报名）。
- 请求序号 `rosterSeq` 防旧响应覆盖新结果；`clampPage` 处理「取消最后一条报名后当前页越界」，夹回有效页再取一次而不是停在空页。
- 宽度类只用 `w-40`/`w-56`/`w-64`：`public/vendor/oms/oms-app.css:836-841` 只定义了这三个，`w-72` 不存在的类会静默退回默认宽度。
- 保留旧键 `colDate`/`colDeadline`/`colMax`/`colMin`/`colProduct`/`colStatus`/`maxLabel`/`minLabel`/`productLabel`/`selectDepartureLabel`：
  同段键的其他页面（`local-tours/index.vue`）还在用，删了会连带弄红别人的页面。
- 电话列统一 `displayText(registrationPhoneText(row))`：有明文用明文、否则掩码、都没有显示「—」而不是空单元格；
  无 `customer.sensitive.read` 时页脚提示「电话已打码」。

## 遇到的问题

- `vue-tsc --noEmit --skipLibCheck` 报 7 个 error，全部是他人在改的 WIP（crm/leads/settings/index.vue(188,18)、
  finance/applications/index.vue(1308,70)(1312,71)、finance/applications/trash.vue(262,62)(263,24)(266,63)、
  `udone/packages/contracts/src/routes.ts(429,3)`）。`grep local-tours` 无命中，本页零类型错误，未动他人文件。
- 本任务禁 playwright、未动 router/shell，页面没有在浏览器里跑过；空态、分页、徽章的视觉效果只有源码级断言。
- admin-clean 用 `"@erp/contracts": "link:../../../udone/packages/contracts"`，所以 udone 侧契约新增的键在本页直接可用，无需二次同步。

## 下一步计划

1. 起 dev server 在浏览器里过一遍：空名单、翻页、状态流转、明文/打码两种权限视角、报名登记后回到第 1 页能看到新行。
2. 等 `udone` 侧迁移在开发库执行后，用真实报名数据验证汇总条与剩余名额。
3. 若产品要求「抬头总数跟随状态筛选」，改为把 status 传进汇总接口——这是契约变更，需要 udone 侧同步。