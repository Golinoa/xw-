# 2027-01-02 M3+P0 提交 ccae8a9 第四轮对抗式复核（前端）

## 今日完成

- 核验 `order-itinerary-section.vue` diff 列表 `v-for :key="day.key"` 与 `ItineraryDiffDay.key: string`；全仓 `.vue` 无 diff 列表使用 dayIndex 作键的残留。
- 新增 `order-itinerary-diff-key.review4-adversarial.test.ts`（5 例，全过）：全仓 diff v-for 键检查、旧接口响应缺 key 被契约拒绝、空 key 被拒、补齐 key 后同序号 added+removed 可解析且 key 唯一。
- 回归：`vue-tsc --noEmit --skipLibCheck` exit 0；admin-clean 根目录 eslint 对改动/新增 4 文件 0 错；order 目录 vitest 19 文件 272 例全绿；e2e 9 支 77 例三轮 77/76+1/77，唯一失败为既有 `openEditModal` 的 `force: true` 动画竞态（trace 显示点到了相邻申请按钮），与本提交前端改动无关。

## 关键决策

- 前端修复成立；契约 `key` 必填，要求前后端同版本发布（旧 API + 新前端会校验失败）。
- e2e 抖动非本提交引入；建议后续去掉 helper 的 force click 或等 drawer 动画结束。

## 遇到的问题

- 在 web-antd 子目录单独 eslint 测试文件会因 tsconfig.node.json 不含测试文件报 Parsing error，需在 admin-clean 根目录执行（既有现象）。

## 下一步计划

- 后端栈可用时补跑 diff 同序号 added+removed 的端到端 UI 验证。
