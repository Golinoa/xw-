# 发版流水线闭环（2026-12-02）

## 改了什么
- 新增 `.github/workflows/release.yml`：tag 触发 → 版本/提交校验 → 复用 ci.yml 门禁 →
  复用 web-antd-deploy.yml 部署 → 线上 `/release.json` 验版 → gh release create。
- `ci.yml` 加 `workflow_call`；`web-antd-deploy.yml` 去掉 main push 触发，改为 `workflow_call`
  + 手动 dispatch（救火），并在 tag 发布时把 `{component,version,tag,commit,releasedAt}` 写进产物。
- `scripts/release/bump.mjs` / `lib.mjs`：后续提示改成双远端 + 等 CI + 轻量 tag。
- `.release/README.md`：发版操作步骤与回滚说明。

## 为什么这么设计
- 单仓双组件，git tag 全局唯一 ⇒ 裸 `v1.0.0` 无法判断发哪个组件，`lib.mjs` 本来就拒绝；沿用 `udone-v*` / `admin-v*`。
- 门禁只保留一份定义（ci.yml），发版复用，避免「发版绿灯」和「日常绿灯」两套规则漂移。
- 生产部署必须是显式动作：main push 只跑 CI；上线只认 tag。数据库迁移继续手动 dispatch，不进闭环。

## 证据与边界
- 探针：`verify.mjs` 对 `udone-v0.1.0` 通过、对 `udone-v9.9.9` 与裸 `v1.0.0` 拒绝；
  线上验版的 JSON 判定做了通过/版本不符双向测试。
- 门禁：脚本单测 14/14；按 CI 的 LF 口径 prettier 全过；YAML 语法解析全过。
- 未验证：GitHub Actions 上的真实端到端（需要推 tag，属不可逆外部动作，未做）。
