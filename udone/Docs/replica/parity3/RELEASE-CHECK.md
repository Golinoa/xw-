# 1:1 复刻发布核查（udone 0.1.7）

## 发布结果

- 线上：`https://udone-oms-production.qq151536422.workers.dev/release.json` → component=udone, version=0.1.7, tag=udone-v0.1.7, commit=9535e6a42dc8ca92df6ee72511c9a85800a86589, releasedAt=2026-12-08T10:27:38.366Z。
- GitHub Release：https://github.com/Golinoa/xw-/releases/tag/udone-v0.1.7 存在，显示 udone 0.1.7。
- 线上首页 `<title>飞途旅游订单系统</title>`，入口 `/jse/index-index-Lo897Znf.js`；入口 JS 含品牌“飞途旅游订单系统”。
- 静态资源：`/login/feituoms.png` HTTP 200 / 76888 B；`/login/feitu-ico.png`、`.wrangler-tmp-clean` 批量 curl 首次出现 000 是本机代理瞬时抖动，单请求复核为 200。

## 门禁

- CI run 48038245980（commit 9535e6a）：quality / e2e / integration 全部 success，e2e job 的「运行 1:1 parity E2E」success。
- Release workflow run 48039100599（tag udone-v0.1.7）：6 个 job / step 全 success，含 gates 复用 CI、deploy、record 线上版本验证与 GitHub Release。
- 本地核心门禁：vitest 45 files / 857 tests passed；vue-tsc exit 0；build exit 0；format:check 与 git diff --check exit 0。
- parity：登录 mean_abs ~1.73 / exact ~80.6%（残余焦点蓝框与字体抗锯齿）；仪表盘 mean_abs 3.3067 / exact 88.6132，分区 sidebar 8.10 / navbar 3.20 / content 2.83 / charts 1.93；固定视口 1440x900 + fullPage。

## 关键修复

- 全局 loading 幽灵文本：default-loading.html 背景与标题色改为透明/目标底色，避免截图淡出期泄露旧品牌。
- 登录页：target-login.vue 自定义浅色双栏，真实 authStore.authLogin / router.replace 保留。
- 仪表盘：target-shell.vue + target-dashboard.vue 浅色目标结构，真实 API 数据链，Chart.js 配置照目标。
- 真实生产缺陷：target-dashboard 三处 pageSize:1 违反契约白名单 [15,10,20,30,50,100] 导致永久错误 banner，改 pageSize:15。
- CI parity 门禁：pnpm `--` 参数修复、admin-clean 依赖安装与 pnpm 10.33.4、CI 浏览器版本不匹配（web-antd Playwright 1.64.1 build 1248）修复，runner pin ubuntu-24.04。

## 范围说明

- 已锁定并发布的可验证单元：登录页、仪表盘（像素基线、API 链、表单/按钮语义、CI parity）。目标站仅提供这两个屏幕的截图/DOM；订单等页面以 target-probe 证据驱动，后续若补充目标截图可继续逐单元收敛。