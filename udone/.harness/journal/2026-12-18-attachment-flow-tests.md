# 附件上传流程抽取与测试

日期：2026-12-18

## 今日完成

给 `AttachmentSection` 补测试。**组件测试挂不上来**——项目没装
`@vue/test-utils` / `jsdom`，`vitest.config.ts` 也没有 `environment`；
而项目规范明确说「不要为一次性目的加依赖」。

**做法**：把组件里内联的三步上传抽成纯函数 `uploadAttachment(api, file, target)`，
用依赖注入让流程可测：

- 断言 create → 直传 → complete 的**相对顺序**（少一步服务端就永远 pending）；
- create 参数带 entityType / entityId / fileName / contentType / byteSize；
- 直传失败时**不调** complete；
- create 失败时**不直传、不 complete**。

组件改为调用该函数（不再自己拼三步）。

测试：`attachment-upload.test.ts` 从 3 条 → 7 条。

## 关键决策

- **不加测试依赖**：装 `@vue/test-utils` + `jsdom` 只为测一个组件，违反
  「不为一次性目的加依赖」。抽纯函数是更便宜的解法，也顺带让组件变薄。
- **测的是顺序**：三步上传的 correctness 就是「先 create 再直传再 complete」。
  顺序写错不会报错，只会让服务端一直 pending——这种缺陷只有靠断言顺序才能抓到。

## 遇到的问题

- 测试里为了让上传与两次 API 调用进同一条时间线，`createApi()` 的 stub
  被 `mockImplementation` 覆盖了一次（先 push 再返回）——写起来有点绕，
  但断言 `['create', 'upload', 'complete']` 很直观。

## 验证

| 项 | 结果 |
|---|---|
| `pnpm typecheck` | 0 |
| `pnpm test` | 184 files / 3030 tests（+4） |
| `pnpm lint` / `format:check` | 通过 |
| 提交 | `1e8f78d` |
