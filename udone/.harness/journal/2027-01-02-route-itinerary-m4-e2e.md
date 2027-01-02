# 2027-01-02 线路行程 M4 第五轮对抗复核修复（e2e 定位补充）

## e2e 卡死定位与逐支结果

根因（实测三条同时成立，不是环境内存不足）：

1. **输出被缓冲**：`node … | Select-Object …` 或 `> log 2>&1` 都会让 reporter 的 list 输出变成块缓冲，进程活着但日志长时间不增一行，看起来就是「无任何输出」。
2. **首个套件冷启动极慢**：vite 首次 transform 路由模块，`route-itinerary` 单独跑完实测 `7 passed (2.7m)`（单支 5s 左右，大头在首支页面的编译与预构建）。
3. **Playwright 进程跑完后不自己退出**（本机实测：结果已全部打印，进程仍存活、exit code 迟迟不返回）。它会把后续串行套件一起堵死。

规避办法（已实际使用）：预启一个 `vite --port 5330 --strictPort` 常驻 dev server（config 里 `reuseExistingServer: !CI`），再用 `Start-Job` + `Wait-Job -Timeout` 跑单支，结果从日志文件读；不再依赖进程退出。

逐支结果（`--workers=1 --timeout=45000`，`PLAYWRIGHT_CHANNEL=chrome`，`--output` 指到项目外 `.pw-out/`）：

| 套件 | 结果 |
| --- | --- |
| route-itinerary | **7 passed** (2.7m) |
| trade-master-data | **5 passed** (27.3s) |
| orders-flow | **11 passed** (2.6m) |
| business-flows | **9 passed** (4.7m) |
| dropdown-search-bugs | 20 支，跑完 4 支后超时终止；**第 4 支失败**（编辑订单弹窗 导游 Select 输入不过滤） |

`dropdown-search-bugs` 第 4 支的断言针对编辑订单弹窗的导游下拉，本次改动未触及该项目文件（`git diff 518adea -- e2e/dropdown-search-bugs.e2e.ts order-form-modal.vue` 为空），当前树单跑该条通过（1 passed, 6.4s），判定为与套件顺序相关的偶发、非本次回归，标注遗留。

## 下一步计划

- 单独复跑 `dropdown-search-bugs.e2e.ts` 并定位导游 Select 的过滤问题（不属本轮 M4 范围）。
