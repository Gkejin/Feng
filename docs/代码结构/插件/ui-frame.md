# ui-frame

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/ui-frame`（包名 `@feng/plugin-ui-frame`）

ui-frame 把 iframe 面板声明给宿主、提供插件侧消息桥 SDK，并承载提示词模板库和总体状态两件事：后端存模板、算状态，进程内界面（`client/ui/`）把状态画进底部状态栏、把模板交给设置页和输入框。它不替别的插件拿宿主能力。

## 功能

出处：[docs/功能/ui-frame.json](../../功能/ui-frame.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 三栏框架与插槽：左栏、中栏、右栏和顶栏给各插件占位，宽窄档切换 | 主窗口（自动生效） | `layout.spec.ts` | 无 |

## 要点

- 三类落点声明：`sidebar.panel`、`settings.section`、`chat.card` 各声明 id、pluginId、标题、读屏标题、`plugin://` URL、最大高度和顺序；装载时过 `parseIframePanelDeclaration`，坏声明直接拒绝
- 开发态示例：示例面板、示例设置、示例卡片三条落点只在 `FENG_ALLOW_SOURCE_CLIENT=1` 时挂进插槽；正式启动给空声明，避免示例夹具出现在用户面前
- 排序与服务：声明按 `order` 排好后注入对应 slot，并经 `slots` 服务交给宿主；侧栏、设置节、聊天卡片的顺序不靠目录扫描
- 插件侧桥 SDK：client 导出 `parseSlotKind`、`createPanelBridge`、`reportReady`、`reportResize`、`releaseFocus`、`nonceOf`，只发白名单方法和收主题/宽度消息，身份靠 nonce
- ready / resize / 焦点：`ui.ready` 和 `ui.resize` 自带 w/h，`ui.releaseFocus` 用于交还焦点；尺寸随消息带过去，避免 Chromium 站点隔离下回读布局拿到旧高度
- 主题与宽度：`createPanelBridge` 只接 `ui.theme`、`ui.width`，不重载 iframe；`onTheme(theme, style, packageId)` 收到的整份令牌挂在 `:root` 上，插件插进页面就生效，已含设置里「实时改设计」改的颜色、间距和圆角（字号是宿主界面自己的缩放，面板不跟着变）；宽度由宿主容器下发
- 提示词模板库：`templates.mjs` 把 `提示词模板.json` 存在插件 `dataDir`，经 `ui-frame/command` 提供列表、新建、改名、改正文、删除、搜索和使用计数；同目录临时文件再改名覆盖，坏文件留档后按空列表继续。改过模板的结果都带上整份列表和请求编号
- 模板的界面：设置页「提示词模板」一节加、改、删（删要再点一次，确认句说清删了找不回）；输入框里只打了「/…」时弹出挑选框，按名字开头、名字包含、正文包含排，常用的在前，回车放进框里、Esc 关掉；模板服务 `ui-frame.templates` 由这个插件的进程内界面提供
- 总体状态：`status.mjs` 收 `member/attention`、`member/activity`、`member/online`、`member/offline`，折成需输入、阻塞、运行中、就绪四态；只在快照真变了才发 `ui-frame/overall-status`，卸载时退订所有监听。底部状态栏画一段：「要你回话：…」「卡住了：…」点得开通知，名单里查不到的成员写「未知成员」；成员都有空或还没有成员报过状态就不画，成员旁已经写着各自状态

## 计划开发

- 落点声明写死在 `ui-frame/server/index.mjs`，新增 iframe 面板要改这里；新插件自动发现并注册落点尚未实现。
- 除三类现有落点外的新插槽类型没有实现；正式运行的业务界面继续走进程内插件，不计划把已有业务界面搬成 iframe。

用法与结构详见 [docs/模块/ui-frame.md](../../../docs/模块/ui-frame.md)。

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
