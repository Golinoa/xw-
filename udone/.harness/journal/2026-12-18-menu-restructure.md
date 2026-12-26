# 菜单重组：顶部 15 项 → 左侧 8 个一级菜单

日期：2026-12-18

## 今日完成

按客户确认稿 §一 表 1 的「8 个一级菜单」，把 `AppLayout.vue` 的顶部横排 15 项
`RouterLink` 改成左侧 `a-layout-sider` + 顶栏 + 面包屑。

- **新增 `router/nav-config.ts`**：菜单唯一真源。8 个一级（首页 / 产品管理 /
  订单管理 / 销售管理 / 供应商管理 / 财务管理 / 其他分类 / 管理员管理），
  二级项带权限码；`visibleMenu()` 按权限过滤；`breadcrumbFor()` 给面包屑；
  `UNLISTED_PATHS` 显式登记「有意不挂菜单」的页面（通知、客户回收站）。
- **`AppLayout.vue` 重写**：侧栏 208px；权限从 `authorizationForRole` 在
  computed 里算一次（此前 6 个页面各自重算，菜单是第 7 个消费者）。
- **通知移出菜单** → 顶栏铃铛（客户 8 项里没有它；路由保留）。
- **兜底路由改 404**：原 `redirect: '/'` 在菜单重组后成了陷阱——某二级菜单若
  指向未做的页面，用户看到首页会以为「系统坏了」。新增 `NotFoundView.vue`。
- **供应商四视图接上 `?view=`**：`SupplierListView` 读 `route.query.view` 映射成
  `type` 并发给 `listSuppliers`；并 `watch(activeType)` 换视角时重新拉数据。
- **为此给 listSuppliers 加了 `type` 筛选**（契约 + 后端 service/routes + 前端）：
  原来前后端都没有类型筛选，菜单里的 `?view=hotel` 点进去不会有任何筛选效果。
- **补 `a-breadcrumb` 的 antd 注册**：`antd-registration.test.ts` 抓到——漏了不会
  构建失败、不会类型报错，只会渲染成空白标签。
- **新增 `nav-config.test.ts`**（6 条）：菜单 path 都能解析到真实路由；路由表里
  没有「既不在菜单也不在白名单」的孤儿页；8 个一级菜单顺序与客户一致；
  无权限用户只看到首页。

## 关键决策

- **菜单结构抽成配置文件，不写在模板里**。三个消费者（渲染 / 权限 / 面包屑）各写
  一份必然漂移。测试断言的是「菜单 path ↔ 路由表」双向一致，不是手写数组。
- **`?view=` 而不是 `?type=`**：view 是「页面视角」，type 是「数据字段」。今天恰好
  同名；将来「机票」若是多个 type 的并集，改的是映射表不是数据字段。
- **不加菜单入口的页面要显式登记**（`UNLISTED_PATHS`）：让「有意不挂」和「漏了」
  能区分开——测试正是靠这个才查出了 `/finance` 真的漏了。
- **不为菜单加权限就放宽服务端**：`visibleMenu` 只是入口收敛，真正授权仍在
  RLS + `requirePermission`。

## 遇到的问题

- **测试帮忙抓到两处真实缺口**：
  1. `a-breadcrumb` 没注册成 antd 组件（会渲染成空白标签）；
  2. `/finance`（应收应付明细页）没挂菜单——测试断言「孤儿路由」时查出来的，
     已补进财务管理二级（叫「应收应付明细」）。
- 我自己在测试里写了个不存在的 `child.modal` 属性，已改成 `child.label`。
- 通配路由 `/:pathMatch(.*)*` 被孤儿路由断言误报，已排除（它不是页面）。

## 下一步计划

1. 菜单重组已完成。下一步按计划做**团号规则**（加 2 位年份 + 产品类别表 +
   国家代码表 + 当天序号），它是客户满意度最高的一块，但依赖主数据先建。
2. `?view=` 的四个值（flight/ground/hotel/ticket）与公司设置里的 `supplierTypes`
   默认值（driver/hotel/ticket/other）**不一致**——「机票」「地接」不在默认字典里。
   需要在供应商类型设置里补这两项，否则四个视图里有两个筛不出数据。
3. 首页岗位视图、定时提醒、封团审批流、客户分类（同业/直客）、导游两步分类、
   供应商地接四类/门票三渠道、附件 15MB/10 张 均未做。

## 验证

| 项 | 结果 |
|---|---|
| `pnpm typecheck` | 0 |
| `pnpm test` | 182 files / 2989 tests（+6 条菜单测试） |
| `pnpm lint` | 通过（含 css:tokens:check） |
| `pnpm format:check` | 通过 |
| 提交 | `943f624` |