## 今日完成

- 新增独立公开分享页：`share.html` + `src/share/main.ts` + `src/share/share.css`，meta `noindex, nofollow`、无后台 SPA bundle；Vite 多页入口产出 `dist/share.html`，构建实测分享 JS `5.96 kB`、CSS `4.14 kB`。
- 新增 `public/robots.txt`（`Disallow: /s/`）；`public/_headers` 仅对 `/share.html` 追加 `X-Robots-Tag` / `Cache-Control`，不并入全局 `/*`，保持与 API `SECURITY_HEADERS` 强制相等。
- 新增通用 `ShareLinkModal`（可选有效期、显示项开关、生成并复制链接、列表显示访问次数/最近访问时间/撤销）；线路列表行操作「分享」、订单详情右上「分享给客户」接入；中英文语言包同步。
- 提取纯函数 `share-link-display.ts` 并补单测。

## 关键决策

- 公开页采用原生 TS + DOM 渲染，零 Vue/Antd 依赖；不引用 `@erp/contracts` 运行时代码以控制体积。
- 线路分享弹窗不显示价格开关并强制 `showPrice=false`；订单分享默认 `showPrice=true/showContact=true`。
- `ShareLinkModal` 复用同一组件承接线路/订单，避免两套入口逻辑漂移。

## 遇到的问题

- 首轮 eslint 暴露 import 排序、catch 参数命名、嵌套三元、URL 相对路径风格问题，已全部修复至 0 告警；`vue-tsc --noEmit` 0 错。
- 相关单测（trade/share、trade/routes、trade/order）28 文件 332 用例全绿。

## 下一步计划

- 真实后端联调分享弹窗与公开页（应用迁移、本地 API + 静态站）并补浏览器真链路冒烟；当前 e2e 为契约桩。
