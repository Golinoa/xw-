# 全自动 CI/CD — 配置手册（2026-11-29）

## 一句话现状

**已上线（2026-11-30）。** 线上地址：https://udone-oms-production.qq151536422.workers.dev
（首页 HTTP 200、标题「有单·旅游管理系统」、后端 API 活着）。
之后 `git push` 到 main 就会自动：构建 → 部署到 Cloudflare，全程不用手动敲命令。

> 部署实现说明：不用 `cloudflare/wrangler-action`（它在本仓 pnpm workspace 里装不上 wrangler，
> 连续踩两个坑），改成 `npx --yes wrangler@4.145.0 deploy --env production` + 环境变量传 token，
> 已实测 success（run `46337534133`）。

---

## 我已经做完的（不用你管）

| 项 | 状态 | 证据 |
|---|---|---|
| wrangler 产物路径切到新后台 | ✅ | `udone/wrangler.toml` → `../admin-clean/apps/web-antd/dist` |
| CI 部署校验同步改（含隐藏的第 2 处路径） | ✅ | `check-deploy-config.ts` 3 处，本地 `check:deploy` 通过 |
| 本地构建验证 | ✅ | 7.28s 构建成功，253 文件 |
| dry-run 验证 Cloudflare 能读产物 | ✅ | `Read 253 files from .../admin-clean/apps/web-antd/dist` |
| 全自动 CI/CD workflow | ✅ | `.github/workflows/web-antd-deploy.yml`，已推 GitHub |
| 缺密钥时早失败并提示缺哪个 | ✅ | workflow 第一步检查 4 个 secret |

**还有个隐藏 bug 也顺手修了**：`check-deploy-config.ts` 里第 172、181 行还有两处硬编码的
`apps/web/dist`（扫构建产物查密钥泄漏用的）。清单里只提了第 10 行那处断言，
只改一处的话这两行会扫空目录。三处都改了。

---

## 你要做的（两个网站，各一次，约 10 分钟）

### 第一步：拿 Cloudflare 的 Account ID 和 API Token

#### 1a. 复制 Account ID（你截图里那个菜单就能直接拿到）

1. 你现在的截图里，右上角头像菜单**已经展开了**，里面有一项 **`Copy account ID`**——
   点它，Account ID 就直接复制到剪贴板了。
2. 粘贴到任意空白处看一眼，应该是一串 **32 位字母数字**（比如 `abc123def456...`）。
   这就是 `CLOUDFLARE_ACCOUNT_ID` 的值，先粘到记事本备用。
3. 注意：截图左上角显示当前账号是 **`Default account`**，复制的就是这个账号的 ID。
   待会建 token 时必须也在同一个账号下。

> 万一菜单关了：点右上角**头像**（截图最右上角的圆形人像图标）→ 菜单里找 `Copy account ID`。
> 或者左侧 `Compute` → `Workers & Pages`，浏览器地址栏里 `/account/<这一串>/workers`
> 中间那串也是 Account ID。

#### 1b. 创建 API Token

1. 打开这个**直达网址**（不用在菜单里翻）：
   https://dash.cloudflare.com/profile/api-tokens
   如果没跳过去，就点右上角**头像** → 菜单第一行的**邮箱地址**（`qj...gmail.com`），
   进个人资料页后找 **API Tokens** 标签。

2. 页面上点 **`Create Token`** 按钮（蓝色的）。进去后先填 **Token name**
   （随便起个名，比如 `udone-deploy`，只是给自己看的）。

3. 在 **Policies** 列表里点 **`Edit Cloudflare Workers`** 那一行（写着 `13 permissions`）。
   你截图里现在默认选中的是第一行 `Start from scratch`（右边标着 `Custom`）——
   **不要用它**，点 `Edit Cloudflare Workers` 换成模板。点开后下面会列出 13 条权限。

4. 权限确认两处（模板已预填，核对一下即可）：
   - `Account` → `Workers Scripts` → **`Edit`**
   - `Account Resources` → `Include` → 选 **`All accounts`**（或明确选 `Default account`）

5. **Token expiration** 保持默认 **`No expiration`** 即可（省得以后过期还要重配）。

6. 拉到页面底部，点 **`Create Token`**。

6. 下一页会显示 token（一串很长的字符串）并提示 **"Copy and use this token now"**——
   立刻点 **`Copy`** 粘到记事本。**这页关掉就再也看不到了**，丢了只能删掉重建一个。

7. 这就是 `CLOUDFLARE_API_TOKEN` 的值。

> 如果点 Create 时报权限不足，说明这个账号没有 Workers 编辑权——换有权限的账号操作。

### 第二步：把 4 个值填进 GitHub Secrets

1. 打开 https://github.com/Golinoa/xw-/settings/secrets/actions
2. 点 **New repository secret**，逐个添加下面 4 个：

| Name | Secret 值从哪来 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | 第一步拿到的 API Token |
| `CLOUDFLARE_ACCOUNT_ID` | 第一步看到的 32 位 Account ID |
| `VITE_SUPABASE_URL` | 你本机 `admin-clean/apps/web-antd/.env.local` 里那一行的值 |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | 同上文件里的这一行 |

> 后两个值请**自己从 `.env.local` 复制**，不要发给别人。它们是 Supabase 的公开键和 URL，
> 可以进前端产物；但 `SERVICE_ROLE_KEY` 那种服务端密钥永远不要填进来。

### Supabase 为什么不用动（2026-11-30 实测）

一句话：**新旧后台连的是同一个 Supabase 项目，数据库、账号、权限全都原样。**
类比：店换了套装修，收银系统还是原来那台，会员卡照样能刷。

实测证据（只比对、没打印任何密钥）：

| 比对对象 | 结果 |
|---|---|
| 新前端 `.env.local` 的 URL vs 旧前端 `.env.local` 的 URL | 逐字相同 |
| 前端 URL / publishable key vs 后端 `.dev.vars` | 都相同 |
| 新前端代码实际读取的变量 | 只有 `VITE_SUPABASE_URL` 和 `VITE_SUPABASE_PUBLISHABLE_KEY` |

所以：

- **不用新建 Supabase 项目**，不用生成新 key，不用动表结构、RLS、用户数据。
- 上面那两个 `VITE_*` secret 就是**复制本机 `.env.local` 的原值**，仅此而已。
- **后端的 `SERVICE_ROLE_KEY`、`JWT_SECRET` 更不用管**：它们在 Cloudflare Worker
  （`udone-oms-production`）上早就配好了，旧后台一直正常跑就是证据。这次只换 Worker 的
  静态页面目录，后端代码和 secret 一个没动。

⚠️ 别把 `SERVICE_ROLE_KEY` 填进 GitHub Secrets 的 `VITE_*` 里——`VITE_` 前缀会被
vite 编译进浏览器 JS，等于公开。workflow 里只注入了两个公开键，服务端密钥一个没碰。

### 第三步：触发一次部署

填完 secret 后：

**直接手动触发一次**：GitHub 仓库 → **Actions** 标签 → 左边点 **Web-antd deploy**
→ 右边 **Run workflow** → 选 main → 绿色 **Run workflow** 按钮。

> ⚠️ 别用空提交触发：workflow 设了 `paths` 过滤（只在 admin-clean/、契约包、
> wrangler.toml 等真改了才自动跑），空提交不改文件，**不会触发部署**。
> 平时改了新后台代码再 push 才会自动跑；只想手动补跑一次就用上面的 Run workflow。

然后打开 Actions 页面看 **Web-antd deploy** 这次运行：
- 绿色 ✅ = 已自动部署到生产
- 红色 ❌ = 点进去看日志，第一步会明确告诉你缺哪个 secret

---

## 以后日常怎么用

**改完新后台代码后**：
```bash
cd D:/Coding/ERP
git add -A && git commit -m "你的改动说明" && git push github main
```
push 完就不用管了。CI 自动构建 + 部署，通常 2-4 分钟。

**想回退到旧后台**（把切换时改的 3 处改回去）：
1. `udone/wrangler.toml` 的 `directory` 改回 `apps/web/dist`
2. `udone/scripts/check-deploy-config.ts` 里 **3 处**都改回 `apps/web/dist`：
   第 10 行断言、第 172 行 `frontendDist`、第 181 行的扫描目录
3. push 到 main——CI 会自动部署旧后台。

> 注意：`web-antd-deploy.yml` 不用删，它只在新后台路径有改动时触发；回退提交的路径
> 命中后它也会跑，但产物仍是旧后台（因为 wrangler.toml 已指回旧路径）。

---

## 常见报错

| 现象 | 原因 | 处理 |
|---|---|---|
| workflow 第一步红，提示缺 secret | 4 个 secret 没填全 | 按上面第二步补齐 |
| `Installation ... does not have permission` | 仓库 Actions 权限不足 | Settings → Actions → General → Workflow permissions 选 "Read and write" |
| Cloudflare 报 authentication error | Token 权限不够 | 重新建 token，确保有 Workers Scripts:Edit |
| 部署成功但登录页报"登录服务尚未配置" | Supabase 两个变量填错 | 核对 `.env.local` 的值 |
| push 报 schannel 握手失败 | 网络抖动 | 原样重跑一次 |

---

## 安全边界（我为什么没替你做）

- **Cloudflare 登录/token**：需要你本人在浏览器完成，我不能也不该代持你的凭证。
- **GitHub Secrets**：密钥不经过我，由你在网站界面填，符合最小权限原则。
- **生产部署**：CI 只在你配好 secret 后、由你的 push 触发——等于每次部署都是你本人授权的。
- 我没有连生产服务器、没有碰生产数据库，全程只读探测 + 本地改动。
