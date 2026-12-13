# lint 各项摸底

出测试版前 `npx pnpm lint` 会被哪些检查拦、各报几条、涉及哪些文件、有没有未提交改动。结论：`lint` 串的 9 项里 5 项不过（prettier 65 个文件、私人路径 10 处、密钥 1 处、旧叫法 6 处、代码结构文档 21 份过期），eslint 等 4 项通过；另有 `lint:tokens` 通过、`check:spec-copy` 因没设用户资料位置跳过。修法见文末。

## 复现

逐项单跑（一项失败不挡下一项），输出存系统临时目录、看完删掉：

```bash
npx pnpm run lint:eslint
npx prettier --config config/.prettierrc --ignore-path config/.prettierignore --check .
node scripts/check-private-paths.mjs
node scripts/scan-secrets.mjs
node scripts/check-copy.mjs
node scripts/check-readme-status.mjs
node scripts/check-shell-scope.mjs
node scripts/affected-checks.mjs --只查登记
node scripts/gen-code-docs.mjs --check
npx pnpm run lint:tokens
node scripts/check-spec-copy.mjs
```

未提交改动用 `git status --short` 对比上面各项报的文件。

## 汇总

| # | 检查项 | 报几条 | 涉及文件有没有未提交改动 |
| - | ------ | ------ | ------------------------ |
| 1 | eslint（`lint:eslint`，11 个目录） | 0（通过） | 无 |
| 2 | prettier `--check`（全仓格式） | 65 个文件 | 无 |
| 3 | `check-private-paths`（私人盘符路径） | 10 处 | 无 |
| 4 | `scan-secrets`（密钥） | 1 处 | 无 |
| 5 | `check-copy`（退役旧叫法） | 6 处 | 无 |
| 6 | `check-readme-status`（README 两节） | 0（通过） | — |
| 7 | `check-shell-scope`（本体范围） | 0（通过，待搬 0） | — |
| 8 | `affected-checks --只查登记`（端到端覆盖登记） | 0（通过，102 份） | — |
| 9 | `gen-code-docs --check`（代码结构文档对账） | 21 份过期 | 有 1 份：`docs/代码结构/插件/task-board.md` |
| 10 | `lint:tokens`（stylelint + 样式令牌） | 0（通过） | — |
| 11 | `check-spec-copy`（规格文案覆盖） | 跳过（没设用户资料位置） | — |

前三条原文：

1. eslint：无输出（退出码 0）。
2. prettier：`apps/shell/preload.ts`、`apps/ui/src/components/ShellParts.tsx`、`apps/ui/src/components/side-panel/side-panel.css`（结尾原文 `Code style issues found in 65 files`）。
3. 私人路径：`docs/诊断/任务中心体检-派活联动.md:105: 出现私人工作区路径`、`docs/诊断/任务中心体检-界面.md:8: 出现私人工作区路径`、`docs/诊断/会话删除残留与会话目录隔离.md:4: 出现私人工作区路径`。
4. 密钥：`tests/unit/task-mcp-pipe-reasons.test.ts:8: generic-assignment`，下一行是那句赋值源码（值已被脚本打码）。
5. 旧叫法：`plugins/dispatch/mcp/core.mjs:312: 「待接手」已改名「排队中」`、`plugins/dispatch/mcp/core.mjs:312: 「遇到问题」已改名「卡住」`、`plugins/dispatch/mcp/core.mjs:312: 「待重新安排」已改名「待重排」`。
6-8. 通过。
9. 代码结构文档：`过期 README.md`、`过期 应用/base.md`、`过期 应用/风.md`（结尾原文 `代码结构文档和代码对不上 21 处：跑 pnpm docs:gen 重新生成再提交`）。
10-11. 见上表。

## 各项明细

### 2. prettier，65 个文件（清单）

- `apps/shell/preload.ts`
- `apps/ui/src/components/ShellParts.tsx`
- `apps/ui/src/components/side-panel/side-panel.css`
- `apps/ui/src/components/status/CommandPalette.tsx`
- `apps/ui/src/host/frames.tsx`
- `apps/ui/src/styles/layout.css`
- `packages/agent-core/src/project-rules.ts`
- `packages/contracts/src/m9.ts`
- `packages/job-object/index.d.mts`
- `packages/job-object/index.mjs`
- `plugins/approvals/client/index.mjs`
- `plugins/approvals/client/ui/approvals.css`
- `plugins/approvals/client/ui/index.ts`
- `plugins/canvas/client/ui/canvas.css`
- `plugins/canvas/package.json`
- `plugins/canvas/server/index.mjs`
- `plugins/canvas/server/store.mjs`
- `plugins/chat/client/ui/Timeline.tsx`
- `plugins/dispatch/center-dispatch.mjs`
- `plugins/dispatch/center-wiring.test.mjs`
- `plugins/dispatch/heavy.mjs`
- `plugins/dispatch/magpie-probe.mjs`
- `plugins/dispatch/mcp/core.mjs`
- `plugins/dispatch/mcp/direct.mjs`
- `plugins/dispatch/mcp/offline.mjs`
- `plugins/dispatch/mcp/wait.mjs`
- `plugins/dispatch/server/index.mjs`
- `plugins/dispatch/state.mjs`
- `plugins/groups/persist.mjs`
- `plugins/member-marvis/index.mjs`
- `plugins/memory/client/ui/memory-page.css`
- `plugins/schedule/server/index.mjs`
- `plugins/task-board/center.d.mts`
- `plugins/task-board/client/index.mjs`
- `plugins/task-board/client/ui/CenterRows.tsx`
- `plugins/task-board/client/ui/CenterRunning.tsx`
- `plugins/task-board/client/ui/NewTaskComposer.tsx`
- `plugins/task-board/client/ui/center-compose.css`
- `plugins/task-board/client/ui/center-detail.css`
- `plugins/task-board/client/ui/decision-card.css`
- `plugins/task-board/client/ui/index.ts`
- `plugins/task-board/client/ui/session.test.ts`
- `plugins/task-board/client/ui/task-board.css`
- `plugins/task-board/state-payload.mjs`
- `plugins/undo-center/client/ui/UndoCenter.tsx`
- `tests/unit/base-task-mcp-pipe.test.ts`
- `tests/unit/canvas-paste.test.ts`
- `tests/unit/canvas-store.test.ts`
- `tests/unit/command-handler-not-loaded.test.ts`
- `tests/unit/dispatch-center-existing-id.test.ts`
- `tests/unit/dispatch-magpie-probe.test.ts`
- `tests/unit/dispatch-memory-gate.test.ts`
- `tests/unit/dispatch-stall-state.test.ts`
- `tests/unit/dispatch-stop-task.test.ts`
- `tests/unit/dispatch-wait.test.ts`
- `tests/unit/m8-groups.test.ts`
- `tests/unit/member-history-cleanup.test.ts`
- `tests/unit/member-marvis-reply.test.ts`
- `tests/unit/schedule-timer.test.ts`
- `tests/unit/task-board-lifecycle.test.ts`
- `tests/unit/task-center-mcp-concurrent.test.ts`
- `tests/unit/task-center-mcp.test.ts`
- `tests/unit/task-center-offline-query.test.ts`
- `tests/unit/task-center-offline.test.ts`
- `tests/unit/task-mcp-pipe.test.ts`

### 3. 私人盘符路径，10 处

- `docs/诊断/任务中心体检-派活联动.md:105`: 出现私人工作区路径
- `docs/诊断/任务中心体检-界面.md:8`: 出现私人工作区路径
- `docs/诊断/会话删除残留与会话目录隔离.md:4`: 出现私人工作区路径
- `docs/诊断/类型检查摸底.md:11`: 出现私人工作区路径
- `docs/诊断/类型检查摸底.md:12`: 出现私人工作区路径
- `plugins/member-claude/history.mjs:7`: 出现私人工作区路径
- `tests/unit/dispatch-heavy.test.ts:7`: 出现私人工作区路径
- `tests/unit/member-history-cleanup.test.ts:103`: 出现私人工作区路径
- `tests/unit/member-history-cleanup.test.ts:104`: 出现私人工作区路径
- `tests/unit/task-center-heavy.test.ts:13`: 出现私人工作区路径

涉及 8 个文件：`docs/诊断/` 4 份、`plugins/member-claude/history.mjs`、`tests/unit/` 3 份。

### 4. 密钥，1 处

- `tests/unit/task-mcp-pipe-reasons.test.ts:8: generic-assignment`

### 5. 旧叫法，6 处（都在 `plugins/dispatch/mcp/core.mjs`）

- `:312` 待接手 → 排队中
- `:312` 遇到问题 → 卡住
- `:312` 待重新安排 → 待重排
- `:312` 无响应 → 失联
- `:1374` 无响应 → 失联
- `:1379` 无响应 → 失联

### 9. 代码结构文档过期，21 份（相对 `docs/代码结构/`）

- `README.md`
- `应用/base.md`
- `应用/风.md`
- `包/contracts.md`
- `包/job-object.md`
- `包/store.md`
- `插件/approvals.md`
- `插件/canvas.md`
- `插件/dispatch.md`
- `插件/gemini-bridge.md`
- `插件/groups.md`
- `插件/guard.md`
- `插件/knowledge.md`
- `插件/leak-check.md`
- `插件/member-marvis.md`
- `插件/model-services.md`
- `插件/schedule.md`
- `插件/session-cleanup.md`
- `插件/task-board.md`
- `插件/undo-center.md`
- `插件/worktrees.md`

## 怎么修

| # | 检查项 | 改哪里 |
| - | ------ | ------ |
| 1 | eslint | 不用改，已过。 |
| 2 | prettier | 跑 `npx pnpm format` 传上面 65 个文件路径（一次一条命令、清单一次传完），改完再 `--check`。 |
| 3 | 私人路径 | 把上列 8 个文件里带私人盘符的路径换成 `D:/repo`、`D:/workspace` 这类通用路径，改完跑 `node scripts/check-private-paths.mjs`。 |
| 4 | 密钥 | 改 `tests/unit/task-mcp-pipe-reasons.test.ts:8`，常量换成明显假值（如 `test-token`）；确属夹具就别加例外清单。 |
| 5 | 旧叫法 | 改 `plugins/dispatch/mcp/core.mjs` 的 312、1374、1379 三行，旧叫法换成现行叫法，改完跑 `node scripts/check-copy.mjs`。 |
| 6 | README 两节 | 不用改，已过（本轮另有活在同一棵树上改 `scripts/check-readme-status.mjs` 和它的测试，提交后重跑一次）。 |
| 7 | 本体范围 | 不用改，已过。 |
| 8 | 端到端登记 | 不用改，已过。 |
| 9 | 代码结构文档 | 跑 `npx pnpm docs:gen` 重生成 `docs/代码结构/` 下 21 份（含根 `README.md`），提交前 `--check` 复查；先把手头对代码的改动落定再生成，否则又要过期。 |
| 10 | 样式令牌 | 不用改，已过。 |
| 11 | 规格文案 | 不用改；要覆盖得先在风的设置里设用户资料位置，脚本才不跳过。 |

## 注意

- 本轮跑期间同一棵树上有别的活在建文件、提交（`git status --short` 前后两次不一样），上表是同一轮快照；prettier 那 65 份和代码结构文档的过期清单会随那边改动变化，出测试版前重跑一遍把准。
- `docs/代码结构/应用/shell.md` 当前有未提交改动，但不在过期清单里，说明它已经和代码对上。
