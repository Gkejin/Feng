# ui-frame

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/ui-frame`（包名 `@feng/plugin-ui-frame`）

ui-frame 把 iframe 面板声明给宿主、提供插件侧消息桥 SDK，并承载提示词模板库和总体状态两件事：后端存模板、算状态，进程内界面（`client/ui/`）把状态画进底部状态栏、把模板交给设置页和输入框。

为什么这么做、怎么用：[README](../../../plugins/ui-frame/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 基础界面 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `slots` |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | `sidebar.panel`、`settings.section`、`chat.card` |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `OVERALL_STATUS_EVENT`（`server/index.mjs:97`）
- `ui-frame/templates`（`server/index.mjs:109`）
- `ui-frame/overall-status`（`status.mjs:119`）

订阅的事件（`ctx.on`）：

- `ui-frame/command`（`server/index.mjs:78`）
- `event`（`status.mjs:128`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `parseSlotKind(kind)` | 函数 | 7 |  |
| `createPanelBridge({…})` | 函数 | 19 |  |
| `reportResize(parent, w, h, nonce)` | 函数 | 39 |  |
| `releaseFocus(parent, nonce)` | 函数 | 46 |  |
| `reportReady(parent, nonce, params)` | 函数 | 53 |  |

### `client/ui/editor-keys.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `cancelsEditor(key, composing)` | 函数 | 5 | 提示词模板编辑框的正文里按 Esc：没在拼字时收起编辑框；输入法正在拼字时 Esc 是取消拼字，留给输入法，不把编辑框连同写好的正文一起收掉。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 11 | 基础界面的进程内界面：底部状态栏里成员的总体状态、设置页里的提示词模板，再把模板库交给输入框用。 iframe 面板的桥 SDK 在上一层的 client/index.mjs，和这里互不相干。 |

### `client/ui/OverallStatus.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `OverallStatus()` | 函数 | 23 | 底部状态栏里成员的总体状态：要你回话 > 卡住了 > 在干活，取最要紧的那一档。要你回话、卡住了点得开通知；还没有成员报过状态、或都有空时不画。 |

### `client/ui/session.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `OverallState` | 类型 | 28 | 四种总体状态：要你回话、卡住了、在干活、都就绪。 |
| `OverallData` | 接口 | 30 |  |
| `useOverall(selector)` | 函数 | 50 |  |
| `startUiFrame(host)` | 函数 | 98 | 装上：建两个仓库、登记模板服务、接两类事件，再向后端要一次模板列表和总体状态。 |

### `client/ui/TemplatesPanel.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TemplatesPanel()` | 函数 | 92 | 设置页「提示词模板」一节：加、改名改正文、删；在输入框里打「/」就能挑。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 59 |  |

### `status.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `OVERALL_STATUS_EVENT` | 常量 | 5 | M17-D7 总体状态：把成员的 attention 与上下线消息折成四种总体状态之一。只在快照（状态 + 各档成员）真的变了时才发 ui-frame/overall-status；底部状态栏照它画。 |
| `OVERALL_STATUS` | 常量 | 7 |  |
| `createOverallStatus(ctx)` | 函数 | 68 | 建一个总体状态计算器；调用 dispose() 把这里装的所有监听摘干净。 |

### `templates.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createTemplateStore(dataDir, fs)` | 函数 | 146 | 建一个模板库实例。所有方法都返回带 notice 的对象，坏文件留档的说明不会丢。 fs 是插件入口注入的受控文件接口（ctx.fs(scope)），readDoc/writeDoc 都走它。 |
| `TEMPLATES_FILE_NAME` | 常量 | 245 |  |
