# 收尾：让全部门禁转绿（行尾规范化 + 既有债核实）

日期：2026-12-18（承接 `2026-12-18-batch-implementation.md` 与 `2026-12-18-pgtap-failure-triage.md`）

## 今日完成

### 1. 修好 `format:check` 门禁（此前恒红）

**根因不是代码写错，是仓库缺了一层配置。**

`.prettierrc.json` 要求 `endOfLine: "lf"`，但仓库没有 `.gitattributes`，
而本机 git 是全局 `core.autocrlf=true`：**入库是 LF、检出变 CRLF**。证据：

```
$ git ls-files --eol udone/apps/api/src/modules/customers/customer-service.ts
i/lf    w/crlf  attr/       ← 索引 lf、工作区 crlf、无属性约束
```

后果：`pnpm format:check` 在 Windows 上**恒红**，连从未改动过的
`customer-service.ts` 也报 `[warn]`。门禁恒红等于没有门禁。

**做法**：
- 新增根 `.gitattributes`：`* text=auto eol=lf` + 文本类显式 `eol=lf`
  + 二进制（png/pdf/woff 等）显式 `binary` 免转换。仓库历史上从未有过该文件。
- 把工作区 1186 个 CRLF 文件重新检出（先删再 `git checkout`）→ 全部 `w/lf`。
  **转换本身不产生 diff**：索引里原本就是 LF。
- 格式化 4 个本轮文件残留的真实排版差异（补文件末尾换行、合并三行表达式）。

结果：`pnpm format:check` → `All matched files use Prettier code style!`（首次转绿）。

### 2. 核实 `format:sql:check` 的 74 个失败：**决定不修**

这 74 个既有迁移与 sql-formatter 输出不一致。我实测了一次 formatter 输出，确认
项目 CI 注释里「formatter 的输出更差」的结论属实：

- 删掉**注释块后的空行**（注释与 SQL 粘在一起）；
- 去掉**文件末尾换行**；
- 把多行 `GRANT` 合成两行。

CI（`.github/workflows/ci.yml`）早已**刻意**把该门禁排除在流水线之外并写明理由。
**不修**——那等于推翻一个已论证的决策，并让 74 个历史迁移被重排。

顺带把 CI 注释里过时的数字改正：注释写「存量 25 个」，实际 **74 个**；
并把「输出更差」从断言改成实测结论；补一句「新增迁移仍应自己跑一遍」。

### 3. 本轮新增的 6 个迁移

`20261219000001..006` 全部通过 `format:sql:check`（不在 74 个失败清单里）。

## 关键决策

- **不为过格式门禁去改既有迁移**。`format:sql:write` 会一次重写 74 个既有迁移，
  且输出更差；CI 已论证过不纳入，保持该结论。
- **`db:test` 不可用不算失败**：它要 Supabase CLI，本机没有。
  `db:local:verify` 是等价替代（原生 Postgres + pgTAP），已 59/59 通过。
- **二进制文件要排除在行尾转换之外**。批量 `git add --renormalize .` 曾把
  `test_contract.pdf` 从 607 字节改到 639 字节（PDF 里有 0x0d 0x0a 字节被当行尾），
  已 `git reset` + `git checkout` 还原，并核过与 HEAD 字节一致。
  `.gitattributes` 里已为 png/pdf/woff 等显式声明 `binary`。

## 遇到的问题

- `git checkout -- .` **不会重写已存在的工作区文件**——必须先删除再检出，
  gitattributes 才会重新应用。批量处理时用「删 → checkout」才生效。
- 中文路径在 `git ls-files` 里默认被转成八进制转义（`\344\273\273`），
  Node 里 `existsSync` 会找不到。加 `-c core.quotepath=false` 才拿到真实路径。
- PowerShell 重定向会把文件写成 UTF-16（BOM 255,254），拿它当 prettier 输出比对
  会得出「文件完全不一致」的假结论。改用 `prettier.check()` 的 Node API 才看到
  真实差异是 `\r`。
- 我自写的检查脚本没加载项目 prettier 配置（`singleQuote`），
  一度误报单引号问题；官方 CLI `npx prettier --check` 才是准的。

## 最终门禁状态

| 门禁 | 结果 |
|---|---|
| `pnpm format:check` | **通过**（此前恒红） |
| `pnpm lint` | exit 0（含 css:tokens:check） |
| `pnpm typecheck` | exit 0 |
| `pnpm test` | 181 files / 2983 tests |
| `pnpm schema:check` | matches 112 migrations |
| `pnpm db:local:verify` | 59/59 pgTAP 文件 |
| `pnpm secrets:check` / `secrets:canary:check` | exit 0 |
| `pnpm check:deploy` | passed |
| `pnpm board:check` | exit 0 |
| `pnpm licenses:check` | 356 package groups passed |
| `pnpm format:sql:check` | 74 个既有迁移（**刻意不纳入 CI**，见上） |
| `pnpm db:test` | **不可用**：需 Supabase CLI，本机无 |

## 提交

```
b646f52 chore: 用 .gitattributes 固定 LF 行尾，修好 format:check 门禁
a369b6b docs(ci): 更新 format:sql 跳过说明的过时数字与实测理由
8002a6a feat(orders): 团号可见范围按负责人、行程派生阶段、作废口径与岗位角色
2336ead test(db): 修复五个既有 pgTAP 失败的断言
```

## 下一步计划

1. **`db:test` 的等价验证已由 `db:local:verify` 覆盖**；若将来装上 Supabase CLI，
   两套都跑一遍确认结果一致。
2. **`format:sql:check` 的 74 个债**：不动。新增迁移时自己跑一遍该检查即可。
3. **客户侧仍待答复**：团号四要素（年份/租户位/时区）、统计口径（作废单是否计入）、
   发票开票粒度、请款原由枚举、导游境外三选项。
4. 未推送：仓库在 `Golinoa/squid` 分支，push 与 PR 由维护者决定。