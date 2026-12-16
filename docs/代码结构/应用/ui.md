# ui

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`apps/ui`（包名 `@feng/ui`）

主窗口界面：React 写的三栏布局，插件的界面在里面占位

## 功能

出处：[docs/功能/ui.json](../../功能/ui.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 对话容量：对话头上一个按钮只显示用得最满那位成员的比例（80% 起变提醒色、95% 起变警示色），点开看各成员上下文用量与压缩次数；勾「常驻显示在右栏」才在右栏常驻那一组 | 中栏对话头右侧容量按钮；勾选常驻后主窗口右栏「对话容量」分组 | `m8-s25.spec.ts` | M-右栏环境与容量 |
| 右栏「工作环境」：查看当前对话各成员的工作目录、所用模型与权限档位 | 主窗口右栏「工作环境」分组 | `right-side-panel.spec.ts` | M-右栏环境与容量 |
| 右栏「改动文件」：列出当前对话成员在工作副本中可撤回的改动并点击跳转撤回中心；对话绑了工作区时合进「审阅」的「上一轮」，这一组不单独画 | 主窗口右栏「改动文件」分组 | `right-side-panel.spec.ts` | 无 |
| 右栏「文件」：对话绑了工作区时看工作区文件树（多个工作区各一个根，一层层按需读），点文件在下半只读预览（代码等宽带行号、图片原图），右键添加到会话、复制路径，预览里选几行右键添加到会话、加评论 | 主窗口右栏「文件」分组（对话绑了工作区才出现） | `side-panel-files.spec.ts` | 无 |
| 右栏「审阅」：按「上一轮 / 未提交 / 相对分支」列改了的文件和加减行数，点一行展开统一视图的差异，差异里选几行右键添加到会话、加评论；工作区不是 git 仓库时只给上一轮 | 主窗口右栏「审阅」分组（对话绑了工作区才出现） | `side-panel-files.spec.ts` | 无 |
| 右栏「产出」：查看当前对话关联的任务产出列表 | 主窗口右栏「产出」分组 | `right-side-panel.spec.ts` | 无 |
| 左栏插件入口排序：通过拖动、右键菜单或 Alt+↑/↓ 调整左栏插件组入口顺序并保存 | 左栏底部插件组入口列表 | `shell-prefs-and-order.spec.ts` | M-左栏入口排序 |
| 命令面板：按 Ctrl+K 打开，关键词实时筛选命令、方向键选择回车执行、支持填值型命令与 Esc 焦点还回 | 全局快捷键 Ctrl+K | `m9-command-palette.spec.ts`、`m9-command-palette-shots.spec.ts` | M-命令面板 |
| 用量与订阅额度查看：按群和时间段汇总各成员用量与花费（标出估算），查看订阅额度 | 底部状态栏「用量」按钮、设置页「订阅额度」入口 | `m9-usage.spec.ts`、`m8-s25.spec.ts`、`u17a-status-bar-shots.spec.ts`、`acp-m5.spec.ts` | 无 |
| 内置预览窗格：在风窗口内安全预览图片、网页、PDF（翻页缩放）与本机应用地址，支持最近列表、浮层让位与外链交系统浏览器 | 点击对话里的本机链接或可预览文件路径、命令面板「在预览里打开本机地址」 | `m8-s26-preview.spec.ts`、`m8-groups.spec.ts` | 无 |
| 响应三栏布局与状态栏适配：随窗口宽度和字号切换宽/中/窄档与抽屉，窄屏或放大字号时状态栏次要项自动收进「更多」 | 主窗口三栏框架与底部状态栏「更多」 | `layout.spec.ts`、`u17a-status-layout.spec.ts`、`u47a4-drawer-narrow-shots.spec.ts`、`wake.spec.ts`、`notice-drawer.spec.ts` | 无 |
| 整页浮层的焦点围栏：Tab 不漏到背后；记忆页、命令面板盖在上面时焦点留在上层 | apps/ui/src/components/preview/overlay.tsx 的 useFocusFence，设置页 SettingsPage.tsx 用它 | `settings-feng-rules.spec.ts`、`settings-skeleton.spec.ts`、`m8-s26-preview.spec.ts` | 无 |
| 外观主题、边看边改与自定义主题文件：切换内置主题包与浅/深/跟随系统，打开边看边改实时调色并可取消，加载数据文件夹自定义主题 | 设置页「外观」一节、命令面板「边看边改界面设计」 | `theme.spec.ts`、`user-extensions.spec.ts`、`visual.spec.ts`、`dark-palette-shot.spec.ts` | M-设置搜索与主题 |
| 阅读排版设置：调整全局字号（至 200% 不横向滚动）、行距与阅读宽度 | 设置页「阅读」一节 | `reading.spec.ts`、`wake.spec.ts` | 无 |
| 插件命令失败带着错误码和文案显示在界面上，浅深主题的错误态 | 各插件页的出错提示 | `command-failure.spec.ts`、`command-failure-shots.spec.ts` | 无 |
| 界面走查截图：普通用户一路会看到的页面、浅深两色 | 主窗口各页面 | `product-walkthrough-shots.spec.ts`、`screenshots.spec.ts` | 无 |

## 要点

- 成员和 AI 产品头像全软件走宿主 `MemberAvatar`（`host/kit/MemberAvatar.tsx`）：有官方图标的画图标（Claude Code、Antigravity、Gemini、Marvis；风用自己的应用图标），还没有官方图的 Codex 画名字字印；左栏成员、新建与小组设置、@ 菜单、任务中心进行中、设置成员卡与候选、记忆同步、通知、用量和额度卡都用它，不再各画首字。
- 快捷键一律画成按键帽（`Keycaps`，`host/kit/Keycaps.tsx`）：命令面板、审批签条都用它，程序写法（CommandOrControl）不进界面；设置里随手问、随手记的快捷键是 `ShortcutInput`：点一下开始录，按下组合就存，Esc 或点别处放弃；Windows 的 Ctrl、macOS 的 ⌘ 都存成原来的 CommandOrControl 写法，旧值照读；除 F 键外至少带 Ctrl 或 Alt；随手记能点「不用」清空（随手问清空外壳也不认，所以不给）。
- 折叠行一个样式（`host/kit/fold.css`、`FoldLabel`、`FoldToggle`）：全部 `<summary>` 和自己管开关的展开按钮都是「名字 · 条数」加一个箭头，收起朝右、展开朝下；左栏其余对话、已归档、最近删除，任务中心待验收、已结束和「其余几件」，排队消息，额度卡其余几个号，插件中心分组，设置「高级」，提示条「查看详情」，记忆页项目组，撤回中心没变的行都用它。
- 灰色说明小字不挂在界面上（走查第 81 条）：设置项说明放进名字的悬停提示，读屏照旧经 `aria-describedby` 念；左栏最近删除、插件中心「随风一起」组的说明改成悬停提示；新任务表单、提示词模板、定时任务、撤回中心开头那句说明只给读屏念。删掉的小字按 `scripts/small-text-registry.json` 重记。
- 三区骨架：左栏常驻，整页（任务中心、资料库、记忆、画布、写小说、项目、随手记、我的资源、插件中心、设置）只换中栏和右栏那块，同一时刻只开一张；左栏入口标出当前页。页头用 `host/kit/PageFrame.tsx`（PageFrame / PageHead / PageActions，经 @host 给插件用）：页名只写一次、页动作、最右的关闭；内容宽度统一 `.page-content`（最宽 --page-content-max）。宿主另给 `listPhase` 判断加载中 / 出错 / 空 / 有，加载中不说空。
- 右栏：工作环境、对话容量没内容时整组不画，组头不挂个数；定时任务不放对话右栏。窄档标题栏只留最左一组两个栏按钮（左栏、右栏图标各不相同）。对话列：成员回答正文铺满整行正文那一栏，和执行条、输入框同一列，三者一起由整行最宽收住。
- 设置页目录：`SettingsNav` 贴着设置页左边固定成一列，和内容顶部对齐，一级同一种样式，分类之间只留间距；高亮按可见区 30% 处那条线算正在看哪一节（`readingLine`），点目录跳过去时先钉住，用户一滚轮、一按键就放开（走查 25、58）
- 阅读三项做成带单位的滑块（`components/reading/range.ts`）：`reading.fontSize` 在设置里叫「界面缩放」，按 100/110/125/150/175/200 的阶梯走、写「N %」，所有间距和字号都按 rem 跟着缩放；行高写「x.x 倍」，行宽按对话正文写「对话每行约 N 字」（对话正文是阅读宽度的 1.5 倍，`reading/measure.ts` 的 `CONVERSATION_MEASURE_RATIO`；记忆这类整页正文仍按阅读宽度，说明里写「约是它的三分之二」），一步一个字（10 像素）。外观「调整外观」面板里同一个值也叫「界面缩放」、走同一套阶梯。设置键和取值范围不变，旧值照读（走查 34、57）
- 下拉统一样式：`styles/base.css` 给所有单选下拉去掉系统外观，画同一个下箭头、同样的右边距（走查 57）
- 主题卡：每张卡用纯 CSS 画浅色、深色两个迷你窗口（左栏、对话气泡、输入框、强调色按钮），颜色取自 `--theme-preview-<包>-<浅深>-<部位>` 令牌；选中态是强调色边框加右上角的勾，不再整块铺底色、写「已选」（走查 39）
- 插件中心（外框和页头同其他整页，见三区骨架）：每个插件用自己的图标（和左栏入口同一套，成员插件经 `MemberAvatar` 用成员官方图标），没有专属图标的统一用拼图占位；列表只留图标、名字、开关，点名字进详情（介绍、它的设置、开关、返回「全部插件」）。Magpie 换模型、清理帮手对话这两样插件自己的设置从设置页「插件」一节挪进各自详情，设置页用 `Slot` 的 `except` 不再画它们，详情里用 `only` 只画这一个（走查 60、82）
- 没装的成员不进可选项：`host/kit/member-installed` 按体检报告认出这台电脑上没装的成员，新建小组、任务中心「空闲」、定时任务的成员下拉都把它们去掉（正在用的那个照样留着显示）；插件中心详情写「这台电脑上没装 X」。成员卡状态统一成检查中、没体检到、没装、没登录、已装好、能干活几种说法，「去登录」只在确认没登录时出现；成员卡头像和全软件一样走 `MemberAvatar`（有官方图标画图标，没有的才写字印），Claude Code 不再写「主」（走查 27）
- 通知面板：看过的自动清——正摆在眼前的对话（设置页、插件整页没盖着、窗口没最小化）里来的新回复和进展随到随清，「等你回复」要答了才算完；手点「看过了」能在浮层里撤回，浮层一关就交给群后端 `inboxRead` 存成看过，重开风不再冒出来；同一条复用编号来了新消息又算没看过。时间统一用 `whenText`（今天 09:05、昨天 23:59、3 月 1 日 08:00、2025 年 1 月 2 日），随手记、记忆、对话清理、做新版、撤回中心同一种写法（走查 56）
- 关于与更新：版本号和路径跟这一行同一种字、同样大小，不再换等宽字；「恢复全部默认」挪到整页最后，只用一条分隔线隔开，不铺红框，按钮仍是危险色描边（走查 61）
- 对话容量按钮挂在对话头的 `chat.header-actions` 插槽上（不改契约）；还没有成员回话时不出按钮，右栏也不再放空块。是否常驻右栏存在本机设置键 `feng.context-capacity.pinned`，默认不常驻。
- 右栏文件与审阅（`apps/ui/src/components/side-panel/FilesSection.tsx`、`ReviewSection.tsx`）：只认会话上登记的工作区（`SessionView.workspaces`），界面只交对话号、第几个工作区和相对路径，读目录、读文件、跑 git 都经项目插件的 `projects.files.*`（契约 `packages/contracts/src/workspace-files.ts`，回执走 `projects/files`、按 requestId 认领，`workspace-files-api.ts`）；树的展开、键位在 `file-tree.ts`，差异行解析和选几行写成引用在 `diff-rows.ts`，都有单测。
- 「审阅 · 上一轮」接原来「改动文件」那份工作副本撤回清单，只取最近一件活（同一个 taskId）写下的，差异用命令 `undoDetail` 的前后全文加 `@host` 的 `lineDiff`（和撤回中心同一份，挪进 `apps/ui/src/host/kit/line-diff.ts`）；更早的、要撤回的都去撤回中心。对话有工作区时 `ChangesSection` 不画，免得同一份改动列两遍。
- 送进输入框走聊天插件的输入框服务（`CHAT_COMPOSER` 的 `addAttachments`、`addQuote`），和时间线划选「添加到会话」「回复」同一条路，不发消息；聊天插件关着时右栏说一句，不报错。

## 计划开发

- 容量弹层里还没有自动压缩阈值和按类别（系统、工具、对话）拆开的明细：成员上报的数据里没有这些，等后端给了再加。
- 右栏文件预览：md 在渲染、源码、编辑之间切换，代码按语言高亮（界面架构重整「右侧工具面板」）；现在只有等宽带行号的只读文本和图片原图。
- 右栏审阅：新旧两栏并排的差异视图（现在只有统一视图）；主会话直接改的文件不经工作副本，「上一轮」还列不到。
- 右栏文件、审阅：真机过一遍（键盘、读屏、长名展开、大目录和大差异的手感）后补手测编号。

## 文件

### `src/App.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SETTINGS_PAGE` | 常量 | 121 | 外壳自己的两张中栏页：和插件整页记在宿主运行时的同一处（state.page），一次只开一张；点左栏的对话（插件走 layout.show）就一起收起，左栏一直在，不靠「回到对话」返回。 |
| `PLUGIN_CENTER_PAGE` | 常量 | 122 |  |
| `App()` | 函数 | 131 |  |

### `src/bridge.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BridgeEventLike` | 接口 | 18 |  |
| `BridgeHostOptions` | 接口 | 24 |  |
| `BridgeHost` | 接口 | 36 |  |
| `createPluginBridge(options)` | 函数 | 42 | 宿主侧桥：只收来自本插件 iframe 的消息，方法白名单、体量、超时与并发都在这里挡。 |

### `src/components/DialogCloseX.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DialogCloseX()` | 函数 | 8 | 弹窗右上角的 ×：几张独立弹窗（资料库、定时任务、撤回中心）统一这样关，Esc 也能关（挑刺 2026-12-01 第 18 条）。名字就叫「关闭」，读屏和测试按名字都找得到。 |

### `src/components/health/action-failure.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HealthActionKind` | 类型 | 7 |  |
| `actionFailureReason(result)` | 函数 | 14 | 外壳回执是 { ok, reason? }：ok 为 false 且带原因才算要说的失败。 |
| `actionFailureText(kind, reason)` | 函数 | 21 |  |
| `runHealthAction(kind, call)` | 函数 | 32 | 调外壳的一个动作，回那一行该写的话；入口不在、抛错、回执没成都算没成。 |

### `src/components/health/health-fix-target.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HealthFixTarget` | 接口 | 8 |  |
| `fixTargetOf(row)` | 函数 | 16 | 只认有问题、修法里写着「模型服务」的行；别的行回 null，照旧只有原来的按钮。 |

### `src/components/health/HealthCard.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HealthCard({…})` | 函数 | 184 |  |

### `src/components/health/HealthStatus.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HealthSettingsSection()` | 函数 | 24 | 设置页里的「体检」一块：平时从这里看各成员能不能干活、重新检查。 |
| `HealthStatus()` | 函数 | 34 |  |

### `src/components/health/store.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `EMPTY_HEALTH_STATE` | 常量 | 15 |  |
| `createHealthStore()` | 函数 | 131 |  |
| `beginCheck(state)` | 函数 | 135 |  |
| `acceptProgress(state, progress)` | 函数 | 139 |  |
| `acceptReport(state, report)` | 函数 | 144 |  |
| `failCheck(state, reason)` | 函数 | 154 |  |
| `HealthTone` | 类型 | 164 |  |
| `toneOf(row)` | 函数 | 166 |  |
| `levelOf(row)` | 函数 | 175 |  |
| `sortRows(rows)` | 函数 | 187 |  |
| `onlyNotInstalled(row)` | 函数 | 205 | 这一行有问题只是因为没装：可选的成员没装不算要处理，到设置里当「可添加」看（挑刺 2026-12-01 第 8 条）。 |
| `summaryLine(report)` | 函数 | 214 |  |
| `canRecheck(state)` | 函数 | 232 | 正在查时不能再点「重新检查」：再点会清掉已查到的进度、再发一遍体检。 |
| `headMeta(state)` | 函数 | 236 |  |
| `failedText(error)` | 函数 | 254 | 体检没做完那句：有原因写原因，没有写「没拿到原因」；原因自带的句号去掉，后面好接下一步。 |
| `nextAction(row)` | 函数 | 260 | 只给点了真能做成的事：能从这里拉起登录的只有 Claude Code 和 Codex，别家没登录只给重新检查。 |

### `src/components/health/useHealth.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useHealthState()` | 函数 | 14 |  |
| `useHealthRun()` | 函数 | 19 |  |
| `askButlerText(state)` | 函数 | 25 | 「问风怎么处理」填进输入框的话：没跑成说原因，有要处理的逐行列出来，不直接发。 |
| `useHealthCard()` | 函数 | 41 | 顶栏浮层和管家对话里的体检卡共用：同一份状态、同一个重查和「问风怎么处理」。 |

### `src/components/inbox/ActivityInbox.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ActivityInbox({…})` | 函数 | 47 |  |

### `src/components/inbox/inbox-view.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `INBOX_KINDS` | 常量 | 5 | 三个页签的先后。 |
| `firstTab(items)` | 函数 | 11 | 打开时落在第一个有没看过条目的页签，别停在上次看的空栏；都看过了落在「等你回复」。点按钮打开和命令面板「通知」打开走同一套。 |
| `jumpsOnKey(key, onItemItself)` | 函数 | 22 | 条目上按回车或空格跳过去；只认条目自己有焦点的时候。焦点在条目里的「看过了」按钮上时，这两个键是按那个按钮，不能冒泡上来变成跳转。 |

### `src/components/inbox/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ActivityInbox` | 转出 | 1 | 从 ./ActivityInbox |
| `startActivity、activityState、markRead、undoRead、requestOpenInbox、formatCount、formatCost、percent、kindOf` | 转出 | 2 | 从 ./store |
| `ActivityItem、ActivityState、InboxKind、UsageRow` | 转出 | 13 | 从 ./store |
| `UsageCard、UsageStatus、contextLine` | 转出 | 14 | 从 ../status/UsageCard |

### `src/components/inbox/store.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `*` | 转出 | 2 | 从 ../../host/kit/activity-store |

### `src/components/plugin-center/model.ts`

插件中心的纯函数：分类归属、搜索筛选、打开以后那条提示条怎么写、「去看看」去哪。规格见记忆仓库 项目/风/调研/界面参考/插件中心/插件中心.md 3.2、3.3、3.4。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CatalogRow` | 接口 | 9 | 插件中心的纯函数：分类归属、搜索筛选、打开以后那条提示条怎么写、「去看看」去哪。规格见记忆仓库 项目/风/调研/界面参考/插件中心/插件中心.md 3.2、3.3、3.4。 |
| `SWITCH_CATEGORIES` | 常量 | 18 | 能开关的分类，从上到下；清单里写的分类名照这几个认。 |
| `OTHER_CATEGORY` | 常量 | 20 | 清单没写分类、或写了不认得的（用户自装的）：有这种插件时才显示。 |
| `CORE_CATEGORY` | 常量 | 22 | 随风一起的基础插件：只读，没有开关。 |
| `COLLAPSED_CATEGORIES` | 常量 | 24 | 默认收起的两组。 |
| `CORE_APP_ROW` | 常量 | 27 | 主程序不在插件目录里，名字和说明只在这里。 |
| `isCorePlugin(pluginId)` | 函数 | 34 |  |
| `isProtectedPlugin(pluginId)` | 函数 | 39 | 停用表里写了也不作数的几个：安全模式要保留，旧版关过也照样跑着。 |
| `categoryOf(row)` | 函数 | 44 | 一个插件归哪一组。 |
| `PLUGIN_ORDER` | 常量 | 51 | 分类里的先后，照规格 3.2 分类表；表里没有的排在后面，按名字排。 |
| `sortInCategory(rows)` | 函数 | 72 | 一组里的先后：表里的按表，表外的排后面按名字。 |
| `groupRows(rows)` | 函数 | 83 | 分好的组：照固定顺序，「其他」排在开发用前面，「随风一起」最后；空组不出。 |
| `filterRows(rows, query)` | 函数 | 96 | 页顶搜索：按名字和一句说明筛，不分大小写；空词不筛。 |
| `withCoreApp(rows)` | 函数 | 105 | 目录里的几行加上主程序；目录里没有主程序时补上。 |
| `PLUGIN_ICONS` | 常量 | 114 | 每个插件自己的图标（走查 82）：和左栏入口同一套（各插件 app.page 里写的 icon、App.tsx 里记忆那一条）。插件关着时左栏没有它的入口、读不到它写的图标，所以照抄在这里；model.test.ts 去插件源码里核对抄得对不对。没有左栏入口的插件不编图标，统一用占位符号 PLACEHOLDER_ICON。 |
| `PLACEHOLDER_ICON` | 常量 | 128 | 没有自己图标的插件统一用这个：一块拼图，就是「一个插件」的意思。 |
| `memberOfPlugin(pluginId)` | 函数 | 131 | 成员插件管着的成员编号里取第一个，用来找这个成员的官方图标（kit/member-icons）。 |
| `pluginIconOf(pluginId)` | 函数 | 136 | 一个插件在列表和详情里用哪个图标。 |
| `PLUGIN_DETAIL_SETTINGS` | 常量 | 144 | 插件自己的设置不放设置页、放进插件中心它的详情里（走查 60）： Magpie 换模型的「插件文件夹位置」，清理帮手对话插件放进 settings.section 的那一节。 |
| `OpenedPlace` | 类型 | 147 | 打开以后去哪看：左栏入口、插件中心里它的详情、设置页「成员」；开发用的不出入口。 |
| `SIDE_PLUGINS` | 常量 | 154 | 开了以后在左栏插件组出入口的插件。 |
| `openedPlace(pluginId)` | 函数 | 165 |  |
| `openedNoticeText(title, place)` | 函数 | 173 | 打开没有连带的插件后页顶那句；没有去处（开发用、其他）回空串，不出提示。 |
| `switchFailureText(off, reason)` | 函数 | 182 | 开关写不上时这一行下面那句。 |
| `nextDisabled(disabled, pluginIds, off)` | 函数 | 188 | 停用表里改几个：关的放进去，开的拿出来。 |
| `MEMBER_PLUGIN_MEMBERS` | 常量 | 201 | 成员插件管着哪几个成员（任务中心里领活记的成员编号）。关掉插件，这些成员手上的活会停。编号照各插件源码里的成员编号写；对不上时 model.test.ts 会去插件源码里核出来。 |
| `busyCountOf(pluginId, running)` | 函数 | 210 | 关掉这个插件会停下几件在做的活：按它管的成员把任务中心里在做的件数加起来；不是成员插件为 0。 |
| `stopAskText(title, busy, others, joined)` | 函数 | 218 | 关成员插件前就地问的那句：手上有活才问；同时有连带的，两件事一起说。 |
| `stopConfirmLabel(othersCount)` | 函数 | 230 | 就地问的确认按钮：只有手上的活时写「仍然关掉」，有连带时写一起关几个。 |

### `src/components/plugin-center/PluginCenterPage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PluginCenterPage({…})` | 函数 | 97 | 插件中心整页（走查 82）：按分类列插件，每行只有图标、名字和开关；点名字进详情，详情里是介绍、它自己的设置和开关。开关逻辑沿用设置里的插件开关（有连带先就地问一句），写盘期间这一行忙着，写不上翻回并写原因。 |

### `src/components/plugin-page/PluginPage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `titleTakesFocus(page, active)` | 函数 | 18 | 换页时要不要把焦点给页名：焦点已经在这一页里面就不给，别的情况（在页外、没人拿着）都给。 |
| `PluginPage({…})` | 函数 | 23 |  |

### `src/components/PluginFrame.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_FRAME_TIMEOUT_MS` | 常量 | 14 |  |
| `FrameAttributes` | 接口 | 18 |  |
| `frameAttributes(declaration)` | 函数 | 26 |  |
| `bridgeEpoch(blank, attempt)` | 函数 | 40 | 传话桥认的是哪一个画面：等太久显示出错时画面已经拆掉，空串表示没有可接的；点「重开」换上的是新画面（新的 contentWindow），桥得跟着重接，不然新画面发来的话全被当成来路不明拒掉。 |
| `PluginFrame({…})` | 函数 | 45 | 一个落点面板 = 一个独立 origin 的 iframe；宿主能力不进这个文档。 |

### `src/components/preview/overlay-layers.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `overlayLayers()` | 函数 | 12 |  |
| `isOverlayOpen()` | 函数 | 16 |  |
| `pushOverlayLayer()` | 函数 | 28 | 一层浮层开了：计数加一，预览开始让位。 |
| `popOverlayLayer()` | 函数 | 34 | 一层浮层关了：计数减一，减到零预览回来。多算了一层也不会变成负数。 |
| `subscribeOverlayLayers(listener)` | 函数 | 39 |  |
| `useOverlayLayer(open)` | 函数 | 47 | 浮层组件用：这一层开着时占一层，卸载或关上就退掉（含 React 严格模式下的重复挂载）。 |
| `useOverlayOpen()` | 函数 | 63 | 预览窗格用：现在有没有浮层压在上面。用 useSyncExternalStore 读：从命令面板打开预览时，窗格挂上和面板关上在同一次提交里，面板退层的通知发在窗格订阅之前；先读后订阅的写法会漏掉这次通知，窗格一直以为有浮层，原生视图藏着不放回来（S26c6c 查明）。它订阅后会再读一次当前值，不会漏。 |
| `resetOverlayLayers()` | 函数 | 68 | 单测收尾用：把计数和订阅清干净。 |

### `src/components/preview/overlay.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FocusReturn` | 接口 | 21 | 能接回焦点的东西：页面上的元素；单测里换成假的。 |
| `COMPOSER_SELECTOR` | 常量 | 27 | 打开者已经卸下时退到这里：当前对话的输入框（随手问快捷键聚焦的也是它）。 |
| `HANDED_OPENER_MS` | 常量 | 29 | 命令面板交过来的打开者多久内算数：执行命令到对话框挂上只是一瞬间，过了就不认。 |
| `handOffFocusReturn(target, now)` | 函数 | 37 | 命令面板执行命令时调：面板一收，焦点没处可去；紧接着打开的对话框、设置页（撤回中心之类）认这个「打开面板前的焦点」当打开者，关上时还回去。 |
| `pickOpener(active, body, now)` | 函数 | 45 | 打开那一刻记下的打开者：刚从命令面板交过来、还在页面上的优先；否则用当时的焦点，焦点落在页面本身（body）不算打开者。 |
| `focusReturnTarget(opener, composer)` | 函数 | 57 | 关上时焦点还给谁：打开者还在就还它；已经卸下就退到当前对话的输入框；都没有就不动。 |
| `currentOpener()` | 函数 | 66 | 浏览器里这一刻的打开者（给 useState 当初值）。 |
| `returnFocusIfLost(opener)` | 函数 | 72 | 焦点落在页面本身（关掉的那层把焦点带走了）才还：给打开者，打开者没了给当前对话的输入框；别处接走了不抢。 |
| `FenceEscape` | 类型 | 82 | 焦点从整页浮层里跑到背后时往哪拉：Shift+Tab 出了第一项（跑到前面）回最后一项， Tab 出了最后一项（跑到后面）回第一项，从浮层外面落到背后的给默认落点。 |
| `fenceTarget(escape)` | 函数 | 84 |  |
| `isCovered(root)` | 函数 | 108 | 整页浮层这时有没有被别的层盖住：取它正中那一点最上面的元素，不在它里面就算盖住（记忆页、命令面板叠在设置页上）。盖住时焦点去上面那层是对的，围栏不往回拉。每次焦点移出时现算，不缓存：上层随时会开会关。 |
| `useFocusFence(rootRef, fallbackRef, allowSelector)` | 函数 | 116 |  |
| `useOpenerFocus(initialRef)` | 函数 | 155 | 整页浮层（设置页）一打开焦点给 initialRef；关上时焦点丢了还给打开者，打开者没了给当前对话的输入框。 |
| `Popover` | 常量 | 233 |  |
| `Dialog` | 常量 | 234 |  |

### `src/components/preview/PreviewPane.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PreviewPane({…})` | 函数 | 38 |  |

### `src/components/preview/store.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PreviewKind` | 类型 | 10 |  |
| `PreviewSource` | 接口 | 25 |  |
| `PreviewFailureView` | 接口 | 31 |  |
| `PreviewStatus` | 类型 | 39 |  |
| `PreviewState` | 接口 | 41 |  |
| `RECENTS_LIMIT` | 常量 | 65 | 最近看过的留十个，同一个来源只留最近一次（换回来不下移新条目）。 |
| `extensionOf(filePath)` | 函数 | 67 |  |
| `previewKindOf(filePath)` | 函数 | 74 |  |
| `previewNameOf(filePath)` | 函数 | 82 | 名字取文件名，路径原样交给悬停提示；两处都只做展示，不改来源。 |
| `middleEllipsis(value, limit)` | 函数 | 89 | 中间省略：头尾留着，中间换省略号，窄档也看得清是哪个文件。 |
| `middleEllipsisKeepTail(value, limit)` | 函数 | 99 | 路径与原因行中间省略：尾段保住整个文件名，不把名字或数字拆到两行。 |
| `applyPreviewState(view)` | 函数 | 137 | 主进程推来的状态就是唯一真源：界面照抄，顺手把最近看过的排好。 |
| `localAppUrlOf(raw)` | 函数 | 222 | 本机应用地址：和主进程同一个判断（contracts），成员链接与命令面板填地址都走它。 |
| `isLocalAppUrl(raw)` | 函数 | 226 |  |
| `openPreview(filePath)` | 函数 | 271 | 从一个本机路径打开预览：能预览的类型才开，返回 false 时调用方照旧交默认程序。换源只换这一个窗格的来源，不新建窗格、不新建原生视图。 |
| `openPreviewUrl(raw)` | 函数 | 287 | 打开一个本机地址：先在门口判定，不是本机地址就不碰预览（不开窗格、不建原生视图），回那一句给填地址的地方显示；能开就换源打开，回 ''。没写协议的按 http 补上。 |
| `closePreview()` | 函数 | 305 | 关上预览：原生视图只是藏起来，再打开还是同一个实例。 |
| `refreshPreview()` | 函数 | 313 |  |
| `isAbsoluteLocalPath(filePath)` | 函数 | 324 | 只认完整路径（盘符开头或网络共享）：成员给的相对路径不知道相对谁，不拿去开。和主进程同一条规则。 |
| `openWithDefaultApp(filePath)` | 函数 | 329 | 交系统默认程序；能直接执行的类型主进程不开，只在文件夹里显示。 |
| `openLocalPath(filePath)` | 函数 | 336 | 单击本机路径：能预览的进预览，别的交默认程序。 |
| `revealLocalPath(filePath)` | 函数 | 342 |  |
| `openPreviewWithDefaultApp()` | 函数 | 348 |  |
| `reportPreviewBounds(bounds, visible)` | 函数 | 359 | 上报原生视图该占多大：界面的占位格量出矩形，主进程照这个摆（View 没有 setAutoResize）。 |
| `capturePreviewSnapshot()` | 函数 | 370 |  |
| `startPreview()` | 函数 | 383 | 只在应用起来时调一次：主进程每换一次源、改一次状态都推到这里。 |
| `usePreview(selector)` | 函数 | 394 |  |
| `previewState()` | 函数 | 398 |  |
| `resetPreview()` | 函数 | 402 |  |

### `src/components/quick-ask/shortcut-label.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `KeyPlatform` | 类型 | 5 | 把 Electron 的快捷键写法（CommandOrControl+Shift+Space）换成用户认得的键名： Windows、Linux 上 CommandOrControl 写 Ctrl，macOS 写 ⌘；其余键照常，键之间用「 + 」隔开。 |
| `shortcutKeys(accelerator, platform)` | 函数 | 28 | 一个快捷键拆成一颗颗按键帽上的字：「Ctrl」「Shift」「Space」。旧写法、新写法都照读。 |
| `shortcutLabel(accelerator, platform)` | 函数 | 44 |  |
| `KeyPress` | 接口 | 49 | 按键录入时收到的一次按键，只取认键要用的几项，单测好造。 |
| `RecordedShortcut` | 类型 | 105 | 按键录入的结果：done 是录好的 Electron 写法；pending 是只按了修饰键，先把已按的显示出来。 |
| `acceleratorFromKeyPress(press, platform)` | 函数 | 114 | 把一次按键换成 Electron 快捷键写法，存回设置的格式和原来一样（CommandOrControl+Shift+Space、Alt+Shift+N）： Windows、Linux 上的 Ctrl 和 macOS 上的 ⌘ 都存成 CommandOrControl；除 F 键外至少带 Ctrl、Alt 这类修饰键。 |
| `currentKeyPlatform()` | 函数 | 135 | 界面跑在哪种系统上：只分 macOS 和别的。 |

### `src/components/quick-ask/ShortcutInput.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ShortcutInputProps` | 接口 | 10 |  |
| `ShortcutInput({…})` | 函数 | 22 |  |

### `src/components/quick-ask/useQuickAskShortcut.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useQuickAskShortcut()` | 函数 | 20 | 随手问快捷键：按下时聚焦对话输入框；注册失败（被别的软件占了）时给出提示文字。界面晚于外壳注册加载，所以先主动取一次结果，再听后续推送。 |

### `src/components/quick-ask/useQuickMemoShortcut.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `quickMemoShortcutNotice(blocked, platform)` | 函数 | 5 | 随手记快捷键没占上时顶部那句提示；占上了是空字符串。 |
| `useQuickMemoShortcut()` | 函数 | 14 | 随手记快捷键：注册失败（被别的软件或随手问占了）时在顶部给提示。和随手问一样，界面晚于外壳注册加载，先主动取一次结果，再听后续推送；旧外壳没有这两条就不提示。 |

### `src/components/reading/measure.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEASURE_PX_PER_CHAR` | 常量 | 4 | 行宽设置按像素存，换成 em 时一个汉字约占 15 像素：600 像素是阅读宽度约 40 字、对话正文约 60 字。 |
| `defaultMaxWidth()` | 函数 | 7 | 设置里行宽的默认值，取不到时按 600（约 40 字）。 |
| `readingMeasure(maxWidth)` | 函数 | 13 | 写给 --reading-measure 的值：设置里填了就按它，没填按默认值。 |
| `CONVERSATION_MEASURE_RATIO` | 常量 | 23 | 对话正文比「阅读宽度」宽：成员回答铺满整行减名字槽，整行最宽是阅读宽度 × 1.5 + 名字槽（inbox/activity.css 的 .col-center .flow .entry-row 和 .entry-text），所以对话正文约是阅读宽度的 1.5 倍；记忆这类整页正文仍按阅读宽度收（reading.css 的 .reading-body）。 |
| `measureText(maxWidth)` | 函数 | 29 | 设置页行宽滑杆旁那个数：按对话正文换算，一行最多约几个字（600 像素约 60 字）。改前写「每行最多约 40 字」是按阅读宽度算的，对话正文放宽以后对不上了。 |

### `src/components/reading/range.ts`

阅读一节的三个数字设置画成带单位的滑杆（走查 57、34）。存的仍是原来的设置键和原来的数（百分比、行距百分比、像素），旧值照读，只改怎么显示、怎么拖。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SCALE_LADDER` | 常量 | 13 | 界面缩放的字号阶梯：根字号按这几档放大，全软件的字号和间距都按 rem 跟着走。拖滑杆、按方向键只停在这几档上；旧设置里存的不在档上的数照样生效，显示成那个数。 |
| `ReadingRangeKey` | 类型 | 15 |  |
| `isReadingRangeKey(key)` | 函数 | 56 |  |
| `rangeSpecOf(key)` | 函数 | 60 |  |
| `rangeValueOf(key, value)` | 函数 | 65 | 设置里存的值不是数（没设过、坏值）时按默认值画。 |
| `snapRange(key, previous, next)` | 函数 | 75 | 滑杆拖到 next 时落在哪一档：往大拖取不小于它的第一档，往小拖取不大于它的最后一档，方向键一次走一步也能跨到下一档，不会被吸回原档。没有阶梯的按范围夹住。 |
| `rangeFill(key, value)` | 函数 | 89 | 已走过的那一段占轨道多少，写给 --range-fill。 |

### `src/components/reading/reading.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `init()` | 函数 | 39 | 由 UI 入口调用；模块导入时只加载代码，不摸浏览器宿主。 |

### `src/components/recovery/recovery-state.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RecoveryKind` | 类型 | 12 | 横幅要说的事：退到了更小的插件组、这次开库从备份恢复过，或者后台连着重启都没起来、停下了。 |
| `RecoveryView` | 接口 | 14 |  |
| `formatSwitchTime(at)` | 函数 | 34 | epoch 毫秒 → 'MM-DD HH:mm'（本地时区，两位补零）；非法值不制造假时间。 |
| `formatConfigTime(iso)` | 函数 | 40 | ISO 字符串 → 'MM-DD HH:mm'；非法或空串返回 ''。 |
| `skippedSummary(count)` | 函数 | 55 | 右栏汇总句：0 条 → '插件都启动了'；n 条 → '{n} 个，清单在下面'。 |
| `openFileFailureText(buttonLabel, reason)` | 函数 | 61 | 打开出错的文件没成时那句：叫人再点的按钮名照眼前那个按钮写（停下页和详情里叫法不同）。 |
| `isSafeModeLayout(view)` | 函数 | 65 |  |
| `RestoreDismissal` | 接口 | 79 | 点过「知道了」的那次恢复不再出横幅；下次真的又恢复过（时刻不同）还会再出。 thisRun 是这次窗口里刚点的（写设置没成也算数），saved 是设置里记着的（重开风也算数，0 表示没点过）； loading 为真时设置还没读回来，备份恢复那条先不出，免得重开风先闪一下再收起。 |
| `readDismissedRestoreAt(values)` | 函数 | 86 | 设置值里取「点过知道了的那次恢复时刻」；没有、不是正的有限数都算没点过，回 0。 |
| `shouldShowDbRestore(restoredAt, state)` | 函数 | 92 | 这次恢复要不要出横幅：设置还没读回来先不出；这次窗口里点过、或设置里记着同一个时刻，都不出。 |
| `toDbRestoreView(status)` | 函数 | 143 | 这次开库从备份恢复过、还没点「知道了」时给备份恢复那条；和退档各算各的，两件同时发生两条都出。 |
| `toRecoveryViews(status)` | 函数 | 151 | 主界面要出的恢复横幅，从上到下：备份恢复、退档或后台停下；都没有时是空数组。 |
| `toRecoveryView(status)` | 函数 | 161 | 退档（上次可用配置、安全模式）或后台停下的那条；正常档在跑时返回 null。不管备份恢复：那条由 toDbRestoreView 另算，免得把安全模式和它的「回到正常启动」一起吞掉。 |
| `saveDismissedRestore(at, patch)` | 函数 | 236 | 「知道了」写进设置，重开风也记得。写成回 true；没有口子、被拒、抛错都回 false，不往外抛、不提示：横幅这次已经收起，写不进去只是下次重开还会再说一遍。 |
| `DismissalSettingsApi` | 接口 | 252 | 读设置的口子：启动时拉一次，之后跟着设置变化走（别处恢复默认、这边写成了都会推过来）。 |
| `loadDismissedRestore(api, timeoutMs)` | 函数 | 263 | 启动时从设置里读「点过知道了的那次恢复」：读回来之前备份恢复那条先不出；读不出或过了 timeoutMs 还没回，都按没点过算照常出，不报错。晚到的结果照样记上。 |
| `dismissDbRestore(at)` | 函数 | 284 | 「知道了」：把这一次恢复记成已看过，横幅当场收起；同时写进设置，重开风同一次恢复不再弹。 |
| `useRecoveryViews(status)` | 函数 | 315 | 主界面的恢复横幅：按传进来的宿主状态算，另外订住「知道了」——点了、设置读回来了都重算，备份恢复那条当场收起或放出。退档的视图在「知道了」前后不变，只订 useRecoveryView 不会让主界面重画。 |
| `useRecoveryView()` | 函数 | 325 | 窗口内所有 recovery 组件共用一份状态；初始未拉到或正常档都返回 null。 |

### `src/components/recovery/RecoveryBanner.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RecoveryBanner({…})` | 函数 | 7 |  |

### `src/components/recovery/SafeModeLayout.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SafeModeLeftNav({…})` | 函数 | 31 | 安全模式左栏只做导航：点击改哈希，中栏仍由插件 Slot 渲染。设置插件不在当前档位的加载清单里时，不给出进不了的「设置」行。 |
| `SafeModeCenter({…})` | 函数 | 69 | 安全模式中栏：体检卡在上，管家小对话在下。管家客户端当前是空壳、没有可挂的面板，按规格只出兜底句，避免整块空白。 |
| `SafeModeSkippedList({…})` | 函数 | 97 | 右栏在插件清单之后追加：只在退档档显示，空清单不造空行。 |
| `SafeModeStatusChip({…})` | 函数 | 123 | 状态栏只报当前档位；窄窗口用短写，避免挤掉连接和体检信息。 |

### `src/components/settings/default-member.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemberChoice` | 接口 | 9 |  |
| `FENG_LABEL` | 常量 | 15 | 风的显示名：注册表没报名单时也写得出来。 |
| `defaultMemberChoices(available, missing)` | 函数 | 18 | 可选成员：风在最前，其余照注册表的先后；编号重复的只留第一个，确定没装的不列。 |
| `DefaultMemberView` | 类型 | 38 |  |
| `defaultMemberView(saved, choices, ready)` | 函数 | 50 | 现在该显示谁。ready 为假（群服务还没给第一份状态）时只说在读；存的值不是文字或空着，按没设过算，就是风，不算回退。 |
| `fallbackText(savedLabel)` | 函数 | 65 | 回退时那一句：说原来是谁、现在怎样、之后能怎么办。 |
| `stepChoice(choices, currentId, step)` | 函数 | 70 | 方向键在一排成员里挪：到头绕回另一头。 |

### `src/components/settings/DefaultMemberPicker.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DefaultMemberPicker({…})` | 函数 | 36 |  |

### `src/components/settings/DesignPanel.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DESIGN_PANEL_KEYS` | 常量 | 25 | 外观三项：打开面板时记下它们，「取消改动」原样写回。 |
| `DesignPanelProps` | 接口 | 229 |  |
| `DesignPanel({…})` | 函数 | 242 | 边看边改：贴在窗口一侧的浮动面板，不挡另一侧，也不拦别的页面，开着就能去各页看效果。每一下改动马上存进设置、用到整个窗口和插件面板；「取消改动」回到打开面板前，「完成」留下。 |

### `src/components/settings/dispatch-draft.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `draftAfterRulesChange(draft, base, incoming)` | 函数 | 5 | 分工规则「看和改」开着时后端又推来一份规则（重连、别处要了一次）该怎么办：草稿还和打开时那份一样（没动过）就换成新推来的；改过就留着改到一半的，不被冲掉。 |

### `src/components/settings/DispatchMembers.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DispatchMembers({…})` | 函数 | 33 | 成员注册表与并发设置都读写派活配置.json，应用不另存一份。 |
| `DUTY_CROSS_NOTE` | 常量 | 501 | 成员卡「在岗」下面那句：派不派给它还要看分工规则里的「允许接活」，两处都开才有人接。 |
| `MemberHead({…})` | 函数 | 503 |  |

### `src/components/settings/DispatchRules.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ENABLED_CROSS_NOTE` | 常量 | 417 | 分工规则「允许接活」下面那句：成员卡上的「在岗」也管派活，两处都开才有人接。 |
| `DispatchRules()` | 函数 | 419 |  |

### `src/components/settings/feng-rules.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MINE_SECTION` | 常量 | 14 | 风的固定规矩（规格 07「风的固定规矩」）：风根目录「系统提示词.json」清单里「派活固定规矩」那段算「你加的」，设置页能改、能和默认比、能恢复默认；其余各段算内置，这里只给看：它写的是风自己的机制（请求上限、run_code 怎么用），和代码绑在一起，改了只会让提示词和风实际的做法对不上。风新开对话发的整份 = 各段非空正文按清单顺序，技能索引接在最后，段间空一行（契约包 feng-prompt 的拼法）。 |
| `FENG_RULES_MEMORY_HASH` | 常量 | 20 | 风的系统提示词在记忆页里看和改（记忆页参考包第 5 节）：设置「成员 > 风」只留一行「去记忆管理」，点了经记忆页的深链 #/memory/feng/<段名> 打开记忆页并选中「派活固定规矩」。 |
| `fengRulesEntry(disabled)` | 函数 | 26 | 设置那一行点了做什么：记忆管理插件在设置的 plugins.disabled 里（关着），就在设置里就地弹出同一块；否则照旧去记忆页。值不是数组、空数组都按插件开着算。不替用户打开插件。 |
| `PREVIEW_SECTION` | 常量 | 31 | 记忆页左栏「预览整份」那一项的值：不是哪一段，是风新开对话时的整份。和记忆插件里同名常量对得上。 |
| `FengRulesState` | 类型 | 33 |  |
| `normalizeRules` | 常量 | 46 | 和插件、风拼提示词同一个口径：去 BOM，换行统一成 LF，去首尾空白。 |
| `fengRulesFrom(sections, preview)` | 函数 | 49 | 插件读回来的各段 → 设置页要的样子；缺段、文件不在都算读不到，原因写成一句人话。 |
| `mergedRules(order, mineName, draft, skillIndex)` | 函数 | 70 | 最后发给风的样子：你加的那段换成正在改的稿子，按清单顺序拼，再接上技能索引。 |
| `DiffLine` | 接口 | 101 |  |
| `lineDiff(before, after)` | 函数 | 107 | 逐行比：照原来的顺序列出没变的、少了的、多了的；改了一行算少一行、多一行。 |
| `lineChange(before, after)` | 函数 | 133 | 按行比：多了几行、少了几行。 |
| `changeText(change)` | 函数 | 142 | 底栏左边那句：改过写多几行少几行，没改写什么时候生效。 |
| `changedStamp(iso)` | 函数 | 153 | 「11-24 14:20 改过」里的时刻：本地时间，月日加时分。 |
| `SectionView` | 类型 | 162 |  |
| `sectionView(ready, name)` | 函数 | 169 | 记忆页右边打开哪一段：你加的那段给编辑；别的段只读，带清单里的说明；预览是现在存着的整份。 |
| `FENG_PROMPT_TABS` | 常量 | 186 | 记忆管理插件关着时，设置里弹窗上面那一排：三段加预览整份，跟记忆页左栏那一组同样几项。 |

### `src/components/settings/FengMagpie.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FengMagpie({…})` | 函数 | 9 | 设置页「Magpie 换模型」一节里的「插件文件夹位置」：风自动写好一个插件文件夹，用户在 Magpie 的 Plugins → Add a plugin 里选它，风就出现在 Magpie 的 Agents 页，能在那里给风换模型。文件夹由壳按风现在的家现写（受控来源「Magpie插件」），界面只要位置。 |

### `src/components/settings/FengMcp.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FengMcp({…})` | 函数 | 21 | 成员组风那一块里的「外部工具」：风根目录 MCP服务器.json 里列的每一台一个开关，打开的风才会接上用；改了写回那份文件，从下一次派活起生效。读写都经风成员插件。 |

### `src/components/settings/FengRules.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FengRules({…})` | 函数 | 122 | 设置「成员 > 风」那一行：风的系统提示词搬进了记忆管理（记忆页参考包第 5 节），这里只留一句和「去记忆管理」。点了经记忆页的深链打开记忆页、选中「派活固定规矩」；设置搜「系统提示词」「风的规矩」照旧落到这一行。记忆管理插件关着时深链没人接，按钮改叫「看和改」，在设置里弹出同一块，不替用户打开插件。 |
| `FengPromptPane({…})` | 函数 | 208 | 记忆页右边打开风系统提示词的一段（宿主组件，经 |

### `src/components/settings/form-sync.ts`

设置表单跟上别处改的值：外观面板拖「界面缩放」、另一个窗口改了设置、快捷键换了档，后端推回新值时，开着的设置页要显示新值；不然表单还拿着旧值，下次随便改一项又把旧值整份写回去。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PendingEchoes` | 类型 | 11 | 表单交出去、还没等到后端推回来的值：设置键 → 最后一次交出去的值。 |
| `sameSettingValue(left, right)` | 函数 | 14 | 设置值都是 JSON：数、字、真假、数组、对象，按内容比。 |
| `recordEmitted(pending, before, emitted)` | 函数 | 40 | 表单这次交出去的值里，和上一次表单里不一样的那几项记成待回声。 |
| `externalChanges(previous, next, pending)` | 函数 | 54 | 外面推来的值里，哪些是别处改的、要写进表单：和上一份推来的比变了的项，去掉表单自己的回声。推回来的正好是表单最后交出去的值：回声，清掉记录、不写；还不是：用户还在改这项，也不写。 |
| `withExternalValues(formData, changes)` | 函数 | 78 | 把别处改的值写进表单数据（按声明分组的那份）：只动这几项，别的项、表单里还留着的坏值照旧。一项都没变就交回原来那份，免得表单白白重画。 |

### `src/components/settings/LoginItemRow.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LoginItemRow()` | 函数 | 11 | 关于与更新里的「开机启动」一行：打开前当场说清会发生什么，再点一次才真的写进系统；关掉不用确认。状态每次都从系统读回，界面不自己记。 |

### `src/components/settings/main-session.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BUTLER_SESSION` | 常量 | 5 | 没在分工规则里选过主助手时，由风的管家当。 |
| `mainSessionFrom(rules)` | 函数 | 8 | 从分工规则的一帧状态里取主助手；这帧没带规则就返回 null，调用方保持原值。 |
| `useMainSession()` | 函数 | 15 | 现在谁当主助手：跟着分工规则里的设置走，成员列表据此标「主助手」。 |
| `BUTLER_MEMBER_ID` | 常量 | 31 | 规则里存 butler 的意思是由风来主持主会话，标在风这个成员身上。 |
| `memberRoleText(memberId, baseRole, mainSession)` | 函数 | 34 | 成员名后面那个身份词：本来的身份（比如风是管家）加上「主助手」标记。 |

### `src/components/settings/member-registry.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RegistryMember` | 接口 | 3 |  |
| `loginName(member)` | 函数 | 21 | 讲登没登录时的名字：「去登录 Codex 命令行」。 |
| `installName(member)` | 函数 | 26 | 讲装没装时的全称，带命令名：「Codex 命令行（codex）」；Claude Code 这类本来就是命令行名的照写。 |
| `TIER_TITLE` | 常量 | 32 | 分组在界面上的叫法：内部值沿用旧名（存在派活配置里），给人看的用大白话（挑刺 2026-12-01 第 4 条）。 |
| `REGISTRY_MEMBERS` | 常量 | 38 | 顺序是规格定下的，不随体检结果或配置顺序改变。 |
| `healthRowOf(report, member)` | 函数 | 90 |  |
| `installedState(row)` | 函数 | 97 |  |
| `MemberStatus` | 类型 | 108 | 成员现在什么状态（走查 27：成员卡、记忆同步、可选成员列表说法统一）：正在查、体检没查到、没装、没登录、已装好（登录在这里查不了）、能干活，六种只用这一套说法。 |
| `memberStatus(row, report)` | 函数 | 111 |  |
| `missingText(member)` | 函数 | 124 | 讲没装的那句，成员卡、记忆同步都用它：「这台电脑上没装 Codex 命令行（codex）」。 |
| `memberDescription(member, row, report)` | 函数 | 132 | 成员卡下面那句说明：能干活的写它擅长什么接状态，没装的只说没装。 report 是整份体检结果：体检已经做完、却没有这位成员那一行时，不再一直写「正在查」。 |
| `showLoginButton(member, row)` | 函数 | 164 | 「去登录」按钮显不显示：确实查出没登录才给（Claude Code、Codex 都一样）；登录状态这里查不了时不给，免得开关开着、又叫人去登录，两句打架（走查 27）。 |
| `dispatchSaveFailureMessage(reason)` | 函数 | 173 | 写入失败只给用户后果话；原始错误由调用方 console.error 留日志。在岗开关、同时最多干几件、定时休息都走这里，所以说「设置」不说「开关」。 |
| `dutyOn(duty, memberId)` | 函数 | 194 | 「在岗」开关显示开还是关：没写就算在岗，和外壳、派活的读法一致；写了 false 才是关。 |
| `needsLogin(row)` | 函数 | 198 |  |

### `src/components/settings/member-running.ts`

设置页成员那行「正在干 N 件」：内置派活自己起的会话只是一部分，点名派的、成员自己领的件只记在任务中心里（状态是在做、领的人是这个成员）。两边取大的那个，和任务中心页、资源总览对得上。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CenterTaskLike` | 接口 | 11 | 任务中心里一件活，只看算件数要的几项。 |
| `runningTasksByMember(tasks)` | 函数 | 19 | 任务中心里每个成员在做几件：状态是 claimed、有人领着、不是分组上级。 |
| `runningCountOf(sessionCount, taskCount)` | 函数 | 29 | 会话数和任务中心件数取大的：同一件活两边都记着时不重复算。 |
| `useCenterRunningCounts()` | 函数 | 41 |  |

### `src/components/settings/ModelServices.tsx`

设置页「模型服务」一节：像同类桌面 AI 产品一样，用户自己接入 Anthropic、OpenAI 兼容的服务，云端的填密钥，本机或局域网的免密服务勾「不用密钥」；测连通、勾模型，再给风、主会话和资料库选用。密钥只经壳的主进程加密保存，界面拿不到明文。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `listViewFrom(value)` | 函数 | 63 | 壳回来的清单按契约再过一遍，坏数据不进界面。 |
| `FENG_CONFIG_MODEL_LABEL` | 常量 | 97 | 「风用的模型」没选时实际走的是风配置文件里写的那个；界面读不到它的名字，就照实这么写。 |
| `fengModelLabel(fengModel, choices)` | 函数 | 103 | 风现在实际用的那个模型在下拉里叫什么：选了服务里的模型就写「服务名 · 模型」，没选写配置文件里的那个。设计约束第 4 条：下拉直接显示实际在用的模型，不写「和风一样」这类口头说法。 |
| `keyStateText(key)` | 函数 | 110 |  |
| `plainReason(raw, empty)` | 函数 | 125 | 原因换成人话：去掉引号里的和盘符开头的路径后还有中文的照写；「没能读到：英文报错」这种只换冒号后面那段；英文报错先认常见的，认不出就写「出了没认出来的错」，不往界面上贴原文。 |
| `failureLine(what, error, next)` | 函数 | 144 | 报错一句话：没做成的事、原因、下一步；原因里已经说了再试、稍后、重启这类下一步，就不再补一遍。 |
| `TYPE_ORDER` | 常量 | 160 | 添加服务的类型一排：照 Magpie 接入页的顺序，OpenAI 的写法放最前、默认选它。只列外壳真能接的类型（契约里的 MODEL_SERVICE_TYPES），后端不认的写法不摆出来。 |
| `TYPE_INTRO` | 常量 | 165 | 每种类型一句话说明它是什么。 |
| `requestExample(type, baseUrl)` | 函数 | 172 | 示例：风按这个类型拿地址去请求哪个接口，照着能核对地址填得对不对。 |
| `ModelServices({…})` | 函数 | 205 |  |

### `src/components/settings/plugin-deps.ts`

插件之间的硬依赖：关一个插件前算出哪些会跟着停，开一个前算出要先开哪些。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PluginDepEntry` | 接口 | 3 | 插件之间的硬依赖：关一个插件前算出哪些会跟着停，开一个前算出要先开哪些。 |
| `pluginsStoppedBy(catalog, disabled, pluginId)` | 函数 | 13 | 关掉 pluginId 后会跟着停的插件：现在开着、直接或隔几层靠它的。 |
| `pluginsNeededBy(catalog, disabled, pluginId)` | 函数 | 32 | 打开 pluginId 前要先打开的插件：它直接或隔几层靠着、现在关着的。 |
| `joinTitles(entries)` | 函数 | 51 | 「派活」「群聊」这样串起来；三个以上只写前两个加个数，免得一行写不下。 |

### `src/components/settings/PluginSwitches.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PluginSwitches({…})` | 函数 | 81 | 设置「插件」里的开关列表。规格见记忆仓库 项目/风/调研/界面参考/设置插件开关/设置插件开关.md「定下的做法」：没有连带的直接翻面；关一个而开着的插件里有靠它的、或开一个而它靠的关着，先在这一行下面说清连带哪些，点「一起关掉 N 个」「一起打开 N 个」才改。 |

### `src/components/settings/settings-changes.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `isSettingModified(key, value)` | 函数 | 17 | 和出厂值不同的项才算「已改」；值还没读到时不算，免得加载中满屏标签。 |
| `modifiedSettingKeys(values)` | 函数 | 22 |  |

### `src/components/settings/SettingsNav.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SETTINGS_CATEGORIES` | 常量 | 13 | 相邻几节归成一组（挑刺第二轮第 1 条：18 个分类平铺找不着）。走查 25 定目录只有一级、同一种样式，组名不画出来，组和组之间隔一段空，组名只给读屏读。 Gemini 网页版、记忆五组、资料库搬进了各自插件的页，插件开关搬进了插件中心，这里不再列。 |
| `PLUGIN_CATEGORY` | 常量 | 28 | 插件带来的节（Magpie 换模型、清理帮手对话，以及上面没登记的节）归进「插件」，排在目录最后，不管它在页面里排在哪；这类插件都关着、页面里没有这些节时，「插件」大类也不出现。 |
| `groupSections(names)` | 函数 | 46 | 按先后把相邻的同一大类归成一组；同一大类隔开出现时各成一组，不打乱页面顺序。「插件」那几节不论在页面哪里，都收进排在最后的一组。 |
| `pickActive(tops, line, atBottom, pinned)` | 函数 | 99 | 高亮哪一节：刚点过目录、滚动还没停稳时就是点的那项；否则取标题顶端已经过了阅读线的最后一节，滚到底算最后一节。tops 是各节标题顶端的位置。 |
| `readingLine(top, sticky, visible)` | 函数 | 119 | 阅读线放在吸顶区下沿往下可视高度的三成处（走查 58）：只看标题过没过吸顶区下沿时，一节内容已经占了大半屏、它的标题还没顶上去，目录就还停在上一节。 |
| `SettingsNav({…})` | 函数 | 164 | 设置页左侧的目录（走查 25、58）：贴在设置页左边的固定侧栏，从设置页顶上一直到底，各节一级平铺、同一种样式，大类之间只隔一段空，不再写大类名、不再两级展开。节从页面里各节的标题现取，插件加的节也在；点一下滚到那一节，滚动时标出正在看的那节。窗口窄到放不下侧栏时不显示（见 settings-page.css），靠搜索找。 |

### `src/components/settings/SettingsPage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PREFERRED_SUGGESTIONS` | 常量 | 49 | 搜不到时给的建议词：写设置页上看得到的那几项的名字（字号那项现在叫「界面缩放」）。只从现有设置项里挑，挑不出就不显示；单测查每个词都还是某一项的名字，改名时跟着改。 |
| `DISPATCH_INDEX` | 常量 | 92 | 成员组由派活配置.json 支撑，不在通用声明的 schema 里，搜索单列。 |
| `IndexItem` | 接口 | 221 |  |
| `settingsIndex(declarations)` | 函数 | 265 | 设置搜索的索引：专门界面那几项在前，声明里的每一项跟在后面。搬进插件页的组（记忆、资料库）照样进索引，带上归哪个插件，结果行据此写去哪找。 |
| `searchHits(index, query)` | 函数 | 301 | 搜索按名称、别名和组名命中（不分大小写），照索引里的先后排；空词不命中。 |
| `searchShownKeys(index, query)` | 函数 | 314 | 搜索时这页留下哪些：命中、又还在这页上的设置项。没在搜、或一项都没命中（那时出「没找到」），回 null 表示全显示。整块自画的节（成员、分工规则、模型服务、外观主题、Magpie）按里头有没有命中的项决定留不留；插件带来的节、恢复默认和关于这类搜不到的，搜索时一律收起，清空搜索再出来。 |
| `themeSectionShown(options)` | 函数 | 335 | 主题那块（主题包、明暗、自己的主题）留不留（复审 R17）：看过滤前有没有外观这组，不看过滤后的。 theme.custom 只在搜索索引里、外观声明把它藏着，搜它的别名时过滤后的外观组是空的，以前整块就不画了。「只看我改过的」开着时，主题这几项要有改过的才留。 |
| `SettingsPageProps` | 接口 | 355 |  |
| `SettingsPage({…})` | 函数 | 379 | S09 设置页骨架：全屏单列、顶部搜索、别名定位、深链直达。渲染器沿用 S08。 |

### `src/components/settings/theme-settings.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ResolvedAppearance` | 接口 | 9 |  |
| `ThemeDensity` | 类型 | 15 | 间距疏密：标准不写进覆盖，紧凑和宽松按比例缩放当前主题包自己的间距。 |
| `DENSITY_SCALE` | 常量 | 17 |  |
| `SPACE_TOKENS` | 常量 | 23 | 参与疏密缩放的间距令牌；三套主题包各有自己的取值，这里只按比例放大缩小。 |
| `RADIUS_TOKENS` | 常量 | 35 | 跟着圆角一起按比例变的令牌：以 --radius-md 为准，药丸形 --radius-pill 不动。 |
| `COLOR_TOKENS` | 常量 | 38 | 能调的三种颜色和它们对应的令牌。 |
| `ThemeColorKey` | 类型 | 44 |  |
| `THEME_COLOR_KEYS` | 常量 | 46 |  |
| `ThemeColors` | 类型 | 48 |  |
| `ALL_THEMES_SCOPE` | 常量 | 51 | 旧格式的颜色不分主题包和明暗，读进来记在这一格，对每一套都生效。 |
| `ThemeOverrides` | 接口 | 53 |  |
| `themeScope(packageId, mode)` | 函数 | 64 | 颜色覆盖存在哪一格：哪套主题包的哪种明暗。 |
| `parseThemeOverrides(value)` | 函数 | 93 |  |
| `serializeThemeOverrides(overrides)` | 函数 | 123 | 存回设置的文本：什么都没覆盖时存空串，和出厂值一样，设置页不标「已改」。 |
| `colorsFor(overrides, scope)` | 函数 | 128 | 这一套主题实际用的覆盖颜色：对每套都生效的旧颜色打底，这一套自己改的盖在上面。 |
| `withColor(overrides, scope, key, value)` | 函数 | 136 | 改这一套主题的一种颜色，别的主题和别的颜色不动。 |
| `withDensity(overrides, value)` | 函数 | 149 | 换间距疏密：标准就把这一项从覆盖里拿掉，不写「standard」。 |
| `scaleLength(value, factor)` | 函数 | 156 | 「0.75rem」「12px」这类长度乘上比例；认不出的长度原样不动。 |
| `pixelsOf(value)` | 函数 | 164 | 「10px」读成 10；不是像素写法的给 undefined。 |
| `overrideTokens(overrides, scope, readToken)` | 函数 | 174 | 覆盖换算成令牌取值：有值的写上，undefined 的撤掉回到主题包。 readToken 读当前主题包的原值，间距和圆角按它等比缩放；不给就只写 --radius-md，不缩放间距。宿主页面和插件面板共用这一份换算，两边看到的一样。 |
| `cssColorToHex(value)` | 函数 | 210 | 把令牌的实际取值换成取色框认的六位十六进制；三位简写和 rgb、rgba 两种函数写法都认，认不出给空串。取色框没改过时显示当前主题包的真实颜色，不在代码里写死某一套的色值。 |
| `contrastRatio(first, second)` | 函数 | 238 | 两种颜色的对比度（WCAG 2 的算法，1 到 21）；有一个不是六位十六进制就给 null。 |
| `MIN_TEXT_CONTRAST` | 常量 | 248 | 正文字号的对比度底线（WCAG 2 AA）。 |
| `ApplyThemeOverridesOptions` | 接口 | 250 |  |
| `applyThemeOverrides(target, value, options)` | 函数 | 257 |  |
| `resolveAppearance(modeValue, packageValue, systemDark)` | 函数 | 276 | 旧值或坏值都退回默认包与 system；明暗解析不写 DOM，便于单测逐套核对。 |

### `src/components/settings/ThemeSettings.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ThemeSettingsProps` | 接口 | 18 |  |
| `ThemeSettings({…})` | 函数 | 54 | 外观组保留三段式字段外壳；主题包用卡片展示每套介绍，明暗仍存旧 theme 值。 |

### `src/components/settings/ThinkingLevelRow.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `THINKING_LEVEL_SETTING_KEY` | 常量 | 14 |  |
| `thinkingLevelOptions()` | 函数 | 17 | 下拉的几项，按八档的先后。 |
| `ThinkingLevelRow({…})` | 函数 | 21 |  |

### `src/components/settings/useModelChoices.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ModelChoice` | 接口 | 11 |  |
| `modelChoicesOf(services)` | 函数 | 16 |  |
| `MEMBER_MODEL_NOTE` | 常量 | 30 | 分工规则里填模型的说明：那里的模型照原样交给成员命令行，只有成员自己认的名字管用。 |
| `SERVICE_MODEL_WARNING` | 常量 | 34 | 分工规则里填了模型服务的模型时，那格下写的话。 |
| `isServiceModel(value, services)` | 函数 | 41 | 这串字是不是模型服务里的模型：「服务编号/模型名」，服务编号在模型服务清单里找得到（开没开都算）。 opus 这类成员自己认的名字、空串、服务编号找不到的都不算。 |
| `useModelChoices()` | 函数 | 49 | 取一次模型服务清单；读不到时清单为空，原因放 problem。 |

### `src/components/settings/UserPlugins.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useUserPlugins()` | 函数 | 28 | 数据文件夹里的插件清单：定时问一次，设置一变也马上问。 |
| `UserPluginList()` | 函数 | 65 | 设置「插件」里内置插件下面那一块：数据文件夹里的插件（风改自己）。第一次见到的关着，打开就装上；关掉就卸下。装不了的写清原因，开关点不动。 |
| `useNewUserPluginNotice()` | 函数 | 180 | 窗口里的提示：数据文件夹里有新插件等着决定装不装。关掉以后，再来新的才再提示。 |

### `src/components/settings/UserThemes.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useUserThemes(active)` | 函数 | 9 | 主题文件夹里的主题：打开时问一次，之后定时再问。 |
| `useUserTheme(selected)` | 函数 | 68 | 外观里选了自己的主题：把那份 .css 套到页面上，根元素带上 data-theme-custom，盖在内置主题上面。文件没了、写错了就撤掉，回到内置主题。 |
| `UserThemeField({…})` | 函数 | 88 | 外观组里「自己的主题」那一项：不用、或主题文件夹里能用的一份；用不了的列出来说清原因。 |

### `src/components/SettingsForm.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SETTINGS_ID_PREFIX` | 常量 | 44 | 设置页所有 RJSF 表单共用的 id 前缀，避免和聊天区同 id 串台。 |
| `OPTION_LABELS` | 常量 | 47 | 控件里只露中文，存进配置的原始取值不变。契约里新加 enum 设置要在这里配中文，单测会查。 |
| `OPTION_LABELS_NOT_NEEDED` | 常量 | 70 | 不经下拉露原值、不用在上面配中文的 enum 设置： security.mode 画成开关（on/off 只当开和关），theme.package 由主题设置按主题包的中文名单独画。 |
| `settingTitleOf(key)` | 函数 | 97 |  |
| `fixHintFor(key, message)` | 函数 | 102 | 后端校验消息说编号，界面按规格页翻成「怎么改」。 |
| `settingValueText(value)` | 函数 | 120 |  |
| `SettingsDeclarationLike` | 接口 | 183 | 后端 settings 插件给出的一组声明（只取渲染需要的字段，不另造 Schema）。 |
| `schemaFromDeclarations(declarations)` | 函数 | 194 | 把后端已有的声明拼成一棵 RJSF Schema：字段、类型、枚举、范围全部照抄声明里的 schema，只补三段式需要的 title（别名首条）与精简后的说明句。 |
| `toFormData(declarations, values)` | 函数 | 226 | 把扁平的设置值摊进按组分层的 formData，交给单个 RJSF 表单渲染。 |
| `fromFormData(declarations, formData)` | 函数 | 242 | RJSF 的 formData 收回扁平设置值。 |
| `RejectedSetting` | 接口 | 259 |  |
| `acceptValidSettings(values)` | 函数 | 265 | 逐项过后端校验器：坏值只剔除自己，其余照常生效。 |
| `fileNameOf(path)` | 函数 | 296 | 从完整路径里取文件名，兼容 Windows 与 POSIX 分隔符。 |
| `SettingsFieldTemplate({…})` | 函数 | 662 | 单项布局：左侧名字与说明只出现一次；右侧控件按内容定宽；多行文字放名字下面占满整行。只有真设置项（路径恰为 [组, 键] 两层）才套这套外壳，根节点与分组由 ObjectFieldTemplate 排版。 |
| `SettingsObjectFieldTemplate({…})` | 函数 | 805 | 分组容器：一组一段标题，组内一行一项；三段排版交给 FieldTemplate，这里只管分组。 |
| `SettingsFormProps` | 接口 | 922 |  |
| `SettingsForm({…})` | 函数 | 954 | 统一 Schema 渲染器：整份声明只用一个 RJSF 表单，所有设置项共用同一套三段式模板。 |

### `src/components/ShellParts.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TitleBar({…})` | 函数 | 82 | 顶栏：应用名和一句全局状态（各插件各说一段）。系统标题栏已去掉，这一条就是拖动窗口的地方；最小化、最大化、关闭由 Windows 画在右侧，颜色跟着主题换。 |
| `SideShortcut` | 接口 | 120 | 左栏底的一个入口：独立的几张页（记忆管理、资料库、定时任务、设置）从这里进。 |
| `SideShortcutGroups` | 接口 | 135 | 左栏底入口的两组：上面插件组（按用户排的顺序），下面必备组（任务中心、插件中心、设置，钉在最下）。 |
| `SideAlertSource` | 接口 | 149 | 插件给左栏入口报「有问题」的形状：插件经服务「<插件编号>.side-alert」交出来， getAlert 回现在的说法（空串是没问题），说法变了经 subscribe 通知。 |
| `SIDE_FOOT_FADE_MS` | 常量 | 157 | 入口出现、消失的淡入淡出时长（规格：插件中心 3.3，150ms，不做位移）。 |
| `SideFootPhase` | 类型 | 160 | 一个入口这会儿在干什么：刚出现在淡入、刚被关掉在淡出、平常为空。 |
| `sideFootChanges(before, after)` | 函数 | 171 | 两次之间入口有什么变化：被移走的（带原来的位置）和新出现的。 |
| `withLeavingEntries(items, leaving)` | 函数 | 187 | 把正在淡出的入口插回它原来的位置（又开回来的不重复插）。 |
| `useSideFootFade(items)` | 函数 | 204 | 插件组的入口开关时淡入淡出：头一回画出来的不淡入（启动时不闪）；之后新出现的标「淡入」150ms，刚被移走的在原位置多留 150ms 标「淡出」，到点再拿掉。用户要求少动画时不留、不标，直接出现和消失。返回要画的入口（含正在淡出的）和每个入口的状态。 |
| `SideFootButton({…})` | 函数 | 270 | 左栏底一个入口按钮：图标、名字，整页入口行尾带件数；插件报了有问题时右边一个警示小点。正在淡出的入口点不了、拖不动、读屏不念（已经关掉了，只是还没从眼前消失）。 |
| `SideFoot({…})` | 函数 | 327 | 左栏底入口：插件组在上，一个都没有时整组和分隔线都不出；必备组钉在最下。两组外观一样，只靠中间一条 1px 分隔线分开。 |
| `Regions({…})` | 函数 | 374 | 三栏：每栏一个插槽；中宽时右栏收成抽屉，抽屉条挂在中栏右缘。开了预览时宽档把右栏换成预览窗格（宽 = 窗口宽 × 40%，夹在 420–720），中栏窄到 480 以下就改成盖住中栏。 |
| `StatusBar({…})` | 函数 | 517 |  |

### `src/components/side-panel/ChangesSection.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CHANGES_SHOWN` | 常量 | 13 | 右栏只列最近几条，全部的在撤回中心里看。 |
| `worktreesLoaded(loaded)` | 函数 | 23 | 工作副本插件加载完了才去读撤回记录：没加载时这条命令没人接，基座只能回 PLUGIN_NOT_LOADED，后台每次启动都记一条「命令失败」的噪声。基座还没报上装着哪些插件时（清单是 null）也当作没加载，先不发。 |
| `visibleChanges(items, conversationId)` | 函数 | 32 | 这次对话里还能撤回的改动，新的在前；已合并、已撤销、失效的和标明不可撤回的不算「这次的改动」。只认派活时记下的对话号：别的对话的、没记对话号的旧记录都不列，它们在撤回中心里看；临时新对话还没有对话号，一条都不列。 |
| `UNDONE_TRACE_MS` | 常量 | 48 | 撤回成功的那行灰着留多久再消失。 |
| `UndoTrace` | 接口 | 51 | 右栏记下的一次撤回结果：只在界面里，不存库；切换对话就清掉。 |
| `ChangeRow` | 类型 | 58 | 右栏一行：照常能点的改动、撤回成功后短留的灰行，或带一行警示小字的改动。 |
| `withUndoTrace(traces, result, now)` | 函数 | 63 | 收到一次撤回结果，记进这条改动的留痕；新的盖掉旧的。 |
| `undoWarningOf(trace)` | 函数 | 74 | 没撤成的那行下面写什么：审批没通过单说，别的带上原因。 |
| `changeRows(items, conversationId, traces, now)` | 函数 | 85 | 右栏要画的行：还能撤回的改动照常列（最多 CHANGES_SHOWN 条），没撤成的带警示小字；刚撤回成功的那行按原来的先后插回去，灰着留 UNDONE_TRACE_MS 再消失。灰行是状态行，不算进计数。 |
| `changesGroupShown(rowCount, notice)` | 函数 | 133 | 这一组要不要露出来：当前对话一条可看的改动（含刚撤回的灰行）都没有、也没有要说的话，就整组不画。主会话经任务中心发的活不带对话号，这一组对它们永远是空的，空着只占地方。 |
| `ChangesSection()` | 函数 | 144 | 右栏第四组「改动文件」：这次对话里成员在工作副本写下、现在还能撤回的文件，每行写对象和增删行数。点一行打开撤回中心看前后对比、决定撤不撤；这里只看不撤，撤回要过审批，不在 272px 里做。主会话直接改的文件不经工作副本，没有记录，先不列。对话绑了工作区时这一组合进「审阅」（ReviewSection 的「上一轮」），这里不画。规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。 |

### `src/components/side-panel/context-pin.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useContextPinned()` | 函数 | 21 |  |
| `setContextPinned(pinned)` | 函数 | 25 |  |

### `src/components/side-panel/ContextButton.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `fullestPercent(rows)` | 函数 | 16 | 按钮上那个比例：这段对话里各成员报的用量取最满的那个；谁都没报过比例回 null。 |
| `capacityLevel(value)` | 函数 | 26 | 比例到多少换颜色：和用量卡同一个口径，八成提醒、九成五告急。 |
| `ContextButton()` | 函数 | 35 | 对话头上的「对话容量」按钮：平时只显示用量比例，点开看这段对话里每个成员的明细（和状态栏「用量」同一张卡）；明细里能勾「常驻显示」，右栏就一直摆着这一块（ContextSection）。这段对话还没有成员报过用量时整个不出。 |

### `src/components/side-panel/ContextSection.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ContextSection()` | 函数 | 19 | 右栏「对话容量」：平时不摆，对话头上的容量按钮（ContextButton）点开看；在那里勾了「常驻显示」才摆在右栏。这次对话里每个成员一张用量卡，和状态栏「用量」浮层是同一个组件；还没有成员报过用量时整块不出。卡外包一层 UsageScope 传当前对话号，卡里的用量、没报、压缩次数就只算这段对话；状态栏浮层不包，照旧看成员全部的。还没有成员回话时整组不画；组头不挂个数（走查第 43 条：标题右边一个孤零零的「1」看不懂）。规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。 |

### `src/components/side-panel/diff-rows.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LineKind` | 类型 | 7 |  |
| `LineRow` | 接口 | 9 |  |
| `splitLines(text)` | 函数 | 19 | 拆成行：\r\n 和 \n 都认；末尾那个换行不算多出一行空行。 |
| `textRows(text)` | 函数 | 27 | 代码预览：每行带行号。 |
| `unifiedRows(diff)` | 函数 | 42 | git 统一格式的差异（从第一个 |
| `lineDiffRows(lines)` | 函数 | 75 | 撤回记录前后全文的按行对比（@host 的 lineDiff）换成带行号的行。 |
| `rowCounts(rows)` | 函数 | 88 | 差异里加了几行、删了几行。 |
| `LineSelection` | 接口 | 99 | 选中的那几行：按画出来的顺序，起止都含。 |
| `selectionRange(selection)` | 函数 | 104 |  |
| `lineNumberOf(row)` | 函数 | 112 | 一行的行号：差异里删去的行用旧行号，其余用新行号；@@ 分段行没有。 |
| `rowsQuote(path, rows, selection, diff)` | 函数 | 120 | 选中几行写成引用：from 是「文件 第 a–b 行」（一行时「第 a 行」），差异里再标「改动」；正文是这几行原文，差异行前面带 + / -，@@ 分段行不进引用。选中的全是分段行时回 null。 |
| `LINE_VIEW_PAGE` | 常量 | 154 | 大差异、长文件一次最多画多少行；再多给「再显示 N 行」。 |

### `src/components/side-panel/EnvSection.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `shortPath(cwd)` | 函数 | 7 | 工作目录太长时只留最后两层，完整路径放进悬停提示：右栏 272px 放不下整条路径。 |
| `permissionText(mode)` | 函数 | 24 |  |
| `EnvSection()` | 函数 | 46 | 右栏第一组「工作环境」：这次对话里每个在回话的成员一块，写它在哪个文件夹干活、用的哪个模型、权限是什么档。数据来自群后端转进 groups/state 的 envBySession（acp-driver 的 session/env，按成员会话号记），只取中栏正在看的那段对话；状态栏照旧看每个成员最新的一份。还没有成员报上来时整组不画（走查第 43、93 条：没内容的块不显示，不写「为什么空」）。规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。 |

### `src/components/side-panel/file-tree.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DirState` | 类型 | 9 | 一层目录现在怎样：在读、读到了、读不了。 |
| `TreeState` | 接口 | 18 |  |
| `EMPTY_TREE_STATE` | 常量 | 25 |  |
| `treeKey(root, path)` | 函数 | 32 | 一个位置的键：第几个工作区加相对路径；根是「序号:」。 |
| `TreeRoot` | 接口 | 36 |  |
| `TreeRow` | 类型 | 45 | 树里画出来的一行。 |
| `canExpand(row)` | 函数 | 77 | 这一行能不能展开：根、目录能；文件、链接不能。 |
| `setExpanded(state, root, path, open)` | 函数 | 86 | 展开或收起一个位置；收起时它下面展开着的也一起忘掉，再展开从这一层看起。 |
| `withDir(state, root, path, dir)` | 函数 | 109 |  |
| `withListed(state, result)` | 函数 | 114 | 读到一层目录的回执，记进树里。 |
| `dirsToLoad(state, roots)` | 函数 | 123 | 展开着、还没读也没在读的那几层：界面据此去要。 |
| `moreText(more)` | 函数 | 144 | 「还有 N 项」那句。 |
| `treeRows(state, roots)` | 函数 | 225 | 要画的行，从上到下。只有一个工作区时不画根那一行，直接从它的第一层开始（省一层缩进）；多个工作区时每个一行根，按工作区分开。 |
| `TreeMove` | 类型 | 247 | 键盘在树上按了一下，要做什么。 |
| `treeMove(rows, current, key)` | 函数 | 260 | 树的键位。rows 是 treeRows 画出来的行，current 是焦点所在那行的键；说明行不是树项，跳过。焦点还没在任何一行上时，任何移动都先落到第一项。 |
| `splitTreeKey(key)` | 函数 | 304 | 拆回第几个工作区和相对路径。 |
| `folderName(path)` | 函数 | 310 | 工作区路径的最后一段，当根的名字。 |

### `src/components/side-panel/FilePreview.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FilePreview({…})` | 函数 | 27 |  |

### `src/components/side-panel/FilesSection.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FilesSection()` | 函数 | 54 | 换了对话或工作区就整块换新（按 key 重挂）：树从头读、预览关上，之前发出去的回执也不认。 |

### `src/components/side-panel/LineView.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LineView({…})` | 函数 | 40 |  |

### `src/components/side-panel/preview-text.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `sizeText(bytes)` | 函数 | 8 | 字节数写成人看的大小：1023 字节、2.5 KB、3.1 MB。 |
| `truncatedText(limit)` | 函数 | 19 | 文本截断时预览顶上那句。 |
| `previewNote(preview, size)` | 函数 | 24 | 不画内容时那一句：二进制、太大；能画的回空串。 |

### `src/components/side-panel/review-state.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ReviewScope` | 类型 | 12 |  |
| `REVIEW_SCOPE_TEXT` | 常量 | 14 |  |
| `reviewScopes(lastCount, git)` | 函数 | 21 | 这几种范围里现在给哪些：上一轮有改动才给；git 两种要工作区是 git 仓库（还没查清时先给，查清不是再收）。 |
| `pickScope(current, scopes)` | 函数 | 29 | 选着的范围不在可给的里面时换成第一个；一个都没有回 null。 |
| `latestRound(changes)` | 函数 | 41 | 上一轮：visibleChanges 排好的（新的在前）里，和最新那条同一件活的那几条；其余算更早的。没记活号的旧记录各算一轮。 |
| `changeName(change)` | 函数 | 53 | git 改动一行读屏念什么：路径、怎么变的、加减几行。 |
| `moreChangesText(more)` | 函数 | 63 | 「还有 N 个文件」那句。 |
| `emptyChangesText(scope, base)` | 函数 | 68 | 列表空时那句：按范围说。 |

### `src/components/side-panel/ReviewSection.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ReviewSection()` | 函数 | 223 | 换了对话或工作区就整块换新（按 key 重挂）：范围、展开的那行、查过的 git 都从头来。 |

### `src/components/side-panel/shown-conversation.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useShownConversation()` | 函数 | 7 |  |

### `src/components/side-panel/side-workspace.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `sessionWorkspaces(data, sessionId)` | 函数 | 22 | 这段对话绑的工作区；找不到这段对话或没绑时是空的。 |
| `workspaceRoots(workspaces)` | 函数 | 29 | 工作区换成树根：序号就是会话上的顺序，项目插件按这个序号认。 |
| `ShownWorkspaces` | 接口 | 33 |  |
| `useShownWorkspaces()` | 函数 | 40 |  |
| `attachmentPath(root, relative, folder)` | 函数 | 56 | 一个位置的完整路径；文件夹末尾带分隔符，输入框据此画文件夹图标（见 kit/attachments.ts）。 |
| `COMPOSER_MISSING` | 常量 | 64 | 聊天插件关着、或版本老没有这项时说的话。 |
| `addPathToSession(composer, sessionId, root, relative, folder)` | 函数 | 67 | 把一个文件或文件夹挂进这段对话的输入框；成功回空串，不成回给人看的话。 |
| `addQuoteToSession(composer, sessionId, kind, quote)` | 函数 | 83 | 把几行原文挂成引用：add 是「添加到会话」，reply 是「加评论」（光标进框接着写评论）。 |
| `useComposer()` | 函数 | 94 |  |

### `src/components/side-panel/SideMenu.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MenuItem` | 接口 | 8 |  |
| `MenuPoint` | 接口 | 15 | 菜单开在哪：窗口里的坐标。 |
| `pointOf(element)` | 函数 | 21 | 键盘打开菜单时用那一行的左下角。 |
| `isMenuKey(event)` | 函数 | 27 | 这个按键是不是「打开菜单」：菜单键或 Shift+F10。 |
| `SideMenu({…})` | 函数 | 47 |  |
| `copyText(text)` | 函数 | 118 | 复制到剪贴板；成功回空串，不成回给人看的话。 |

### `src/components/side-panel/undo-items.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useUndoItems()` | 函数 | 13 |  |
| `UndoDetailState` | 类型 | 31 |  |
| `undoDetailFrom(id, state)` | 函数 | 37 | 工作副本插件回的一份状态，对正看的这条有什么用；没用回 null（和撤回中心 detailFromState 同一个认法）。 |
| `UNDO_DETAIL_UNREACHABLE` | 常量 | 57 | 读不到回音时说的话：工作副本插件没开或命令没发出去。 |
| `useUndoDetail(id)` | 函数 | 60 |  |

### `src/components/side-panel/workspace-files-api.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `WORKSPACE_FILES_TIMEOUT_MS` | 常量 | 13 | 等回执最多多久：git 那头自己 20 秒就收手，这里多留一点。 |
| `WORKSPACE_FILES_UNREACHABLE` | 常量 | 16 | 发不出去、等不到时界面说的话。 |
| `nextRequestId()` | 函数 | 21 | 每次请求一个新编号：同一个面板连点几下，只认最后一次的回执。 |
| `requestWorkspaceFiles(op, fields, parse, timeoutMs)` | 函数 | 30 | 发一条命令，等到它的回执再交回；解析交给调用方（契约里的 workspaceListOf 这类）。浏览器预览里没有 fengApp，直接回失败，不挂着转圈。 |

### `src/components/sidebar-order.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ESSENTIAL_IDS` | 常量 | 8 | 必备组三项的编号，依次是任务中心、插件中心、设置；它们不进插件组，也不写进顺序。 |
| `isEssentialId(id)` | 函数 | 16 |  |
| `readPluginOrder(value)` | 函数 | 21 | 设置里读出来的值整理成编号数组：不是数组、不是字符串的项、重复的、必备组的都去掉。 |
| `sortPluginEntries(entries, order)` | 函数 | 46 | 把开着的插件入口按顺序排：顺序里有的按顺序（关过再开回原位置），没有的按默认顺序、再按出现的先后排在末尾。必备组的入口不进插件组。 |
| `MoveKind` | 类型 | 63 |  |
| `movePluginEntry(shown, order, id, kind)` | 函数 | 69 | 在显示着的插件组里挪一项，回新的整份顺序：先按显示的样子排好，再把关着的插件按原来的位置插回去，关过再开还回原处。到顶、到底再挪不动，回 null。 |
| `moveToIndex(shown, order, id, to)` | 函数 | 83 | 拖到第 to 位（按挪完以后的位置数）；越界、原地、不认得的回 null。 |

### `src/components/SideFootReorder.tsx`

左栏插件组能排顺序（插件中心规格 3.5）：按住拖、右键或 Shift+F10 出菜单、焦点在上面按 Alt+↑/↓。落点只在插件组里，拖到分隔线以下不出落点线、松手回原位；松手当场按新顺序显示并写设置，写不上排回原来的顺序，提示条写原因。必备组不经过这里，没有手柄、菜单和键位。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ReorderItem` | 接口 | 21 | 左栏插件组能排顺序（插件中心规格 3.5）：按住拖、右键或 Shift+F10 出菜单、焦点在上面按 Alt+↑/↓。落点只在插件组里，拖到分隔线以下不出落点线、松手回原位；松手当场按新顺序显示并写设置，写不上排回原来的顺序，提示条写原因。必备组不经过这里，没有手柄、菜单和键位。 |
| `moveAnnouncement(label, position, total)` | 函数 | 30 | 读屏念的那句：「「画布」移到第 2 位，插件组共 4 个」。 |
| `edgeAnnouncement(kind)` | 函数 | 35 | 到顶、到底再挪时念的那句。 |
| `keyMove(event)` | 函数 | 40 | Alt+↑/↓ 对应的挪法；别的键不认。 |
| `dropGap(pointerY, rows, dividerTop)` | 函数 | 57 | 指针在哪个缝上：0 是第一项上面，n 是最后一项下面；指针过了分隔线（到了必备组那边）回 null。每项按自己的上下沿算中线，过了中线就算在它下面。 |
| `gapToIndex(from, gap)` | 函数 | 67 | 缝换成挪完以后的位置：缝在原位下面的，因为自己被拿走，要少算一位。 |
| `commitOrder(options)` | 函数 | 72 | 写顺序：先按新顺序显示，写不上排回原来的并报原因。 |
| `SideFootReorder({…})` | 函数 | 148 |  |

### `src/components/status/command-failure.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CommandAction` | 类型 | 4 |  |
| `CommandFailureView` | 接口 | 6 |  |
| `specificFailureMessage(code)` | 函数 | 23 | 只有登记过的码才有专门文案；COMMAND_FAILED 这类笼统码交给错误指引。 |
| `failureMessage(code)` | 函数 | 28 | 未登记的码也给人话，不把英文码塞进主句。 |
| `toCommandFailure(error, action, pluginId)` | 函数 | 45 | 从拒绝出来的错误对象里取码与原始信息；取不到就归到通用失败码。 |

### `src/components/status/CommandFailureBanner.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `butlerSummary(failure, title)` | 函数 | 10 | 交给管家的摘要：哪个插件、做什么没成、分到哪一类、脱敏后的原始信息。 |
| `CommandFailureBanner({…})` | 函数 | 16 |  |

### `src/components/status/CommandPalette.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PalettePrompt` | 接口 | 14 | 要先填一项再执行的命令：填写这一步顶上那行写命令名（就是条目的名字），下面只留一个输入框。 submit 办成回 ''，面板关上；办不成回一句话，显示在输入框下面，改了输入就收起。 |
| `PaletteItem` | 接口 | 20 | 面板里的一项：名字与菜单同名，键位真有才写。 |
| `PaletteKeys({…})` | 函数 | 37 | 底下一行写怎么用：普通人不知道能用方向键和 Esc（挑刺第二轮第 12 条）。看得见的那行用箭头符号，读屏念不顺，另给一句整话；搜索框用 aria-describedby 指过来，一进面板就念。 |
| `matchCommands(items, query)` | 函数 | 47 | 输入即筛：名字开头 > 名字里有 > 别名里有；同一档里保持登记顺序。 |
| `CommandPalette({…})` | 函数 | 75 |  |

### `src/components/status/dispatch-commands.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `dispatchPaletteItems(actions)` | 函数 | 5 | 规格里的四条固定命令；状态只决定能不能点，不改名字。 |
| `readOnlyControlShown(actions)` | 函数 | 43 | 状态栏上要不要出「禁止改文件」那一组（走查 79）：总开关平时只在命令面板里开，状态栏只在它开着或排着队时出现，写明状态并给「允许改文件」；关着时不常驻一个看不出状态的字。一个会话自己不准改文件用输入框旁的「仅可查看」档。 |

### `src/components/status/dispatch-copy.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DispatchFailureOperation` | 类型 | 1 |  |
| `dispatchFailureLabel(op, value)` | 函数 | 4 | 开关没生效：一律「没能 + 按钮上的字」，原因由调用方接在后面。 |
| `shownFailure(failure, closed)` | 函数 | 14 | 开关失败的红提示点了「关上」：关上的就是那一条，不再显示；再失败一次是新的一条，照常出。只比是不是同一条，不比字。 |
| `dispatchNoticeTone(kind)` | 函数 | 45 |  |

### `src/components/status/DispatchPause.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DispatchPauseActions` | 接口 | 20 |  |
| `DispatchNotice` | 接口 | 42 |  |
| `useDispatchPause()` | 函数 | 49 |  |
| `DispatchPauseState({…})` | 函数 | 140 | 状态字是文本，不是按钮热区；窄屏收起按钮时它仍留在状态栏外层。 |
| `DispatchReadOnlyState({…})` | 函数 | 145 |  |
| `DispatchPauseButton({…})` | 函数 | 157 |  |
| `DispatchReadOnlyButton({…})` | 函数 | 198 |  |
| `DispatchPauseNotice({…})` | 函数 | 246 |  |

### `src/components/status/ErrorNextSteps.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ErrorNextStepHandlers` | 接口 | 9 | 报错下面那排「下一步」按钮：顶部横幅和成员执行卡共用这一份。按错误指引给的顺序出按钮；调用方没接上的种类不出，同一种只出第一个。 |
| `NO_BUTLER_HINT` | 常量 | 27 | 没有管家对话时的那句话。 |
| `ErrorNextSteps({…})` | 函数 | 29 |  |

### `src/components/status/more-keys.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `moreClosesOnKey(key, overlayOpen)` | 函数 | 6 | 状态栏「更多」的 Esc：里面的「用量」等浮层开着时，Esc 归那一层，浮层自己收起，「更多」留着；没有浮层开着时才收起「更多」。 overlayOpen 在按下那一刻读：浮层收起要等下一次渲染后才退层，这时还算开着。 |

### `src/components/status/NoPluginPanel.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `OPEN_PLUGIN_CENTER_EVENT` | 常量 | 2 | 叫外壳打开插件中心的事件：插件开关表搬进了插件中心（b1c2f42），App 听到就打开那一整页。 |
| `requestPluginCenter(target)` | 函数 | 4 |  |
| `NoPluginPanel()` | 函数 | 9 | S15 「没有已加载的插件面板」：按错误态呈现，跟命令失败横幅分开。 |

### `src/components/status/notice-placement.ts`

提示条栈放哪：贴在中栏输入框区上沿再往上 8，横向在中栏里居中；没有输入框区（整页盖住、独立页、还没挂上）时返回 null，退回 CSS 里的默认位置（状态栏上方 8、整窗居中）。规格见记忆仓库 项目/风/调研/界面参考/提示条位置/提示条位置.md 第 3 节（A 方案）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BoxRect` | 接口 | 7 | 提示条栈放哪：贴在中栏输入框区上沿再往上 8，横向在中栏里居中；没有输入框区（整页盖住、独立页、还没挂上）时返回 null，退回 CSS 里的默认位置（状态栏上方 8、整窗居中）。规格见记忆仓库 项目/风/调研/界面参考/提示条位置/提示条位置.md 第 3 节（A 方案）。 |
| `StackPlacement` | 接口 | 14 |  |
| `holdPlacement(modalOpen)` | 函数 | 24 | 资料库、命令面板这类弹窗开着时，暗层盖住了输入框区，量出来会当成「输入框被盖住」退回默认位置、压在输入框上。弹窗开着时提示条本来就在暗层下面跟着压暗，所以位置原样不动，弹窗关了再重摆。 |
| `MODAL_OVERLAY_SELECTOR` | 常量 | 29 | 页面上开着的弹窗暗层（各弹窗统一用 .dialog-overlay）。 |
| `NOTICE_GAP` | 常量 | 32 | 栈底边离输入框区上沿的距离，和 --space-2 一样。 |
| `noticePlacement(composer, center, viewportHeight, visible)` | 函数 | 38 | 输入框区和中栏都量得到、而且输入框区确实露在外面时，算出栈的左边、宽度和离窗底的距离。 visible 为 false 表示输入框区被整页盖住了（设置页、插件整页），这时也退回默认位置。 |
| `widthBesideDrawer(left, width, drawer)` | 函数 | 59 | 右栏抽屉开着时（中档、窄档的右栏是贴右边浮出来的抽屉），栈的右边收到抽屉左边缘，不伸进抽屉；没有抽屉、或栈本来就在抽屉左边时宽度原样返回。返回收过以后的宽度，不会小于 0。 |
| `spanBesideDrawers(left, width, drawers)` | 函数 | 69 | 左右两边的抽屉都让开（窄档左栏、中窄档右栏都是浮出来的抽屉）：左边收到左抽屉右边缘，右边收到右抽屉左边缘。没开的抽屉给 null。返回让开后的左边和宽度，宽度不会小于 0。 |
| `liftAboveObstacles(stack, bottom, obstacles, viewportHeight)` | 函数 | 101 | 栈不盖住插件出错条：栈的框（摆好后量到的）和哪条出错条叠上了，就把栈的底边抬到那条上沿再往上 8，抬完再看有没有叠上别的，直到谁也不叠。返回新的离窗底距离；本来就不叠时原样返回 bottom。抬到窗顶也放不下时不再抬，免得栈被推出窗外。 |

### `src/components/status/notice-text.ts`

提示条文字怎么拆：第一行是现象（加粗），其余是说明；「」括起来的对象名单独成段，太长时界面截断、悬停看全名；数字连单位整块不拆行。纯函数，单测直接测。规格见 design-manual 场景/10-AI产品界面.md「提示条用人话分行写」。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NoticeLines` | 接口 | 7 | 提示条文字怎么拆：第一行是现象（加粗），其余是说明；「」括起来的对象名单独成段，太长时界面截断、悬停看全名；数字连单位整块不拆行。纯函数，单测直接测。规格见 design-manual 场景/10-AI产品界面.md「提示条用人话分行写」。 |
| `splitNoticeLines(text)` | 函数 | 14 | 按第一个换行拆成现象一行和说明；没有换行、或拆出来有一边是空的，就照旧一段。 |
| `NoticePiece` | 类型 | 27 |  |
| `noticePieces(line)` | 函数 | 35 | 一行字切成普通字、数字连单位、「」对象名三种段。 |

### `src/components/status/NoticeBar.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NoticeBarProps` | 接口 | 7 | 窗口内共用提示条：状态、失败、重试和关闭都只在这一处定义；有提示条栈时放进栈里排开。 |
| `NoticeBar({…})` | 函数 | 53 |  |

### `src/components/status/NoticeStack.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NOTICE_STACK_LAYER` | 常量 | 20 | 栈的层级：tokens.css 的 --z-toast，workspace.css 里 .notice-stack 用的就是它。抽屉之上、弹窗之下。 |
| `RAISED_LAYER_MIN` | 常量 | 26 | 整页（插件、设置、记忆页）、抽屉、弹窗这些盖住中栏的层从 --z-sticky 起。提示条长在这些层里就留在原地：栈贴着中栏输入框区排，那里正被这层盖着，挪过去就和它说的东西分开了。 |
| `useNoticeStack()` | 函数 | 47 | 当前挂着的提示条栈；没挂时是 null。 |
| `inNoticeStack(node, stack)` | 函数 | 55 | 有栈就经门户放进栈里，没栈就原地渲染。每条提示条各走一个门户，新挂上的排在栈里已有的后面；栈从上往下排、底边贴着状态栏，所以先出的在上、后出的贴近状态栏。 |
| `LayerStyle` | 接口 | 60 | 一层祖先的样子：只看判断要用的几项，单测里拿普通对象就能造。 |
| `insideRaisedLayer(layers)` | 函数 | 70 | 提示条是不是长在盖住中栏的那层界面里（弹窗、窄窗口的抽屉、整页的设置和插件页）：是的话留在原地，不然挪进栈就离开了那层，弹窗还会拦着点不到、读屏也读不到。layers 从近到远排。 |
| `NoticeFrame({…})` | 函数 | 111 | 提示条的外框：有栈就进栈排开；没栈、或长在弹窗抽屉这类比栈高的层里，就原地出。 |
| `noticeStackSpace(items, flow)` | 函数 | 196 | 中栏时间线底部要给提示条留的空：提示条上沿再往上 8 到时间线底边这一段，没有提示条或量不到时是 0。 |
| `NOTICE_SPACE_VAR` | 常量 | 205 | 写给时间线用的变量：activity.css 里 .col-center .flow 的底部留白跟着它走，最后一条消息能滚到提示条上面。 |
| `noticeStackReach(items, viewportHeight)` | 函数 | 212 | 提示条那一摞最上沿再往上 8 离窗口底边多高；没有提示条时是 0。 |
| `NOTICE_REACH_VAR` | 常量 | 218 | 写给整页用的变量：layout.css 里设置、记忆、插件页的底边跟着它让开提示条（t2075）。 |
| `NoticeStack()` | 函数 | 276 | 窗口里只挂一次的提示条栈：栈本身不挡鼠标，每条提示条自己能点。有提示条时贴在中栏输入框区上沿再往上 8，不压住输入框区的按钮；进出提示条、窗口和输入框区变大小时重摆。 |
| `InNoticeStack({…})` | 函数 | 365 | 不是 NoticeBar 画的提示条（比如命令失败那条）包一层，也进同一个栈；只给窗口这一层用。 |

### `src/components/status/palette-keys.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PaletteKey` | 类型 | 5 | 命令面板搜索框里的按键怎么处理：上下键换选中项、回车执行、Tab 不出框。输入法正在拼字时这几个键都是给输入法选字、上屏用的，面板一概不接。 |
| `paletteKey(key, composing)` | 函数 | 8 | 按下的键对应面板要做的事；不归面板管的回 null。 |

### `src/components/status/quota-view.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `QuotaRow` | 类型 | 8 | 按账号的一行额度，形状跟活动仓库里那份一样。 |
| `QuotaWindow` | 类型 | 10 | 一档（5 小时或每周）的额度。 |
| `QUOTA_WINDOWS` | 常量 | 13 | 两档的先后：5 小时在上、每周在下。 |
| `LOW_PERCENT` | 常量 | 19 | 剩余不超过这个百分比算快用完。 |
| `FOLD_ACCOUNTS` | 常量 | 21 | 一个成员超过这么多个号时，不在用的收成一行。 |
| `QuotaLevel` | 类型 | 28 | 颜色只表一件事：正常、快用完、用完、未知四样，这一档没数据是 none。 |
| `quotaLevel(slot, now)` | 函数 | 31 | 一档算哪种：剩 0 或标了用完且没到重置是用完；没给剩余是未知；剩余不超过 20% 是快用完。 |
| `remainingPercent(slot)` | 函数 | 39 | 剩余整数百分比：有余量却不到 1% 也写 1，免得「剩 0%」却不算用完。 |
| `remainingText(slot, now)` | 函数 | 46 | 剩余列的字：「剩 40%」「用完」「未知」。 |
| `resetText` | 转出 | 55 | 从 ../../host/kit/format |
| `sourceText(row, now)` | 函数 | 74 | 来源小字：取两档里最近看到的那一档，「报错带回 · 3 分钟前看到」。 |
| `accountText(row)` | 函数 | 85 | 账号怎么称呼：打码邮箱优先，认不出写账号前 12 位。 |
| `rowExhausted(row, now)` | 函数 | 90 | 这个号有没有哪一档用完了。 |
| `QuotaMember` | 接口 | 95 | 一张卡：一个成员和他的几个号。 |
| `quotaMembers(rows, now)` | 函数 | 103 | 按成员归拢：成员按第一次出现的先后，号里在用的排第一，其余照原顺序。 |
| `visibleAccounts(accounts, expanded)` | 函数 | 123 | 超过 4 个号时只露在用的，其余收成「还有 N 个号」；没收就是 0。 |
| `exhaustedCount(rows, now)` | 函数 | 133 | 额度用完的号有几个：「用量」按钮的圆点和读屏都看它。 |
| `usageTriggerLabel(exhausted)` | 函数 | 138 | 「用量」按钮给读屏念的名字。 |

### `src/components/status/QuotaSection.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useMinuteNow()` | 函数 | 31 | 倒计时一分钟走一次：挂着的时候每分钟换一次「现在」。 |
| `QuotaSection()` | 函数 | 123 | 「订阅额度」一节：一条都没有时说还没拿到，有就一个成员一张卡。 |

### `src/components/status/UsageCard.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `contextLine(row, noUsage)` | 函数 | 59 |  |
| `UsageCard({…})` | 函数 | 78 |  |
| `requestOpenUsage(now)` | 函数 | 370 |  |
| `takeUsageOpen(now)` | 函数 | 375 | 接走待开的请求：有、且没过期就回 true 并清掉，只接一次。 |
| `useUsageOpenPending()` | 函数 | 382 |  |
| `UsageStatus()` | 函数 | 387 | 顶栏状态段里的「用量」按钮：浮层给当前对话全部成员的占用，成员没报的写明。 |

### `src/components/status/useUndoResultNotice.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `UNDO_NOTICE_AUTO_CLOSE_MS` | 常量 | 12 | done、denied 的提示条多久自己收。 |
| `UNDO_CENTER_TITLE` | 常量 | 14 | 撤回中心对话框的标题，用来认它开没开着。 |
| `OPEN_FAILED_TEXT` | 常量 | 16 | 点「看撤回中心」时撤回中心插件关着，跟右栏「改动文件」同一句。 |
| `UndoResultNoticeView` | 接口 | 20 |  |
| `fileNameOf(relativePath)` | 函数 | 32 | 路径里的文件名：「src/a/b.ts」写「b.ts」；没有路径写「这处改动」。 |
| `undoResultNoticeOf(result)` | 函数 | 42 | 一次撤回结果在窗口上写什么、用哪种提示。 |
| `undoCenterShowingIn(dialogTitles, visible)` | 函数 | 73 | 撤回中心开着且看得见：窗口在前台，打开的对话框里有一个标题是「撤回中心」。 |
| `undoCenterShowing(doc)` | 函数 | 78 | 从页面上读撤回中心开没开着：撤回中心是插件，外壳只认它画出来的对话框标题。 |
| `acceptUndoResult(seen, result, showing)` | 函数 | 89 | 收到一个结果要不要提示：没见过、撤回中心没开着才提示。见过的编号记进 seen（原地改，超上限丢最早的）。撤回中心开着时也记下编号：关上以后同一个结果再随状态发来，不补出提示。 |
| `UndoResultNotice` | 接口 | 103 |  |
| `useUndoResultNotice(isShowing)` | 函数 | 111 | 窗口顶层用：订阅工作副本状态里的 undoResult，出一条提示。新结果顶掉旧的那条。 |

### `src/components/title-bar-colors.ts`

顶栏右侧的三个窗口按钮由 Windows 画；主题一换，把顶栏的底色和字色报给主进程，按钮跟着换。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `reportTitleBarColors(titlebar)` | 函数 | 24 |  |
| `watchTitleBarColors(titlebar)` | 函数 | 34 | 根元素的属性（主题、深浅色）或 <head> 里的样式表一变就重报；返回停止监听的函数。 |

### `src/components/update/one-at-a-time.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `oneAtATime()` | 函数 | 5 | 「重启完成更新」「更新到 X」「装这个」「检查更新」这几下都发给主进程，状态推回来之前按钮还亮着；连点会把同一件事（或换版、装旧版两件事）一起发出去。几下共用一道闸：上一次还没回话时再点不发，回 null。 |

### `src/components/update/SelfReleaseRow.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useSelfRelease()` | 函数 | 16 | 派活状态里最近一次做新版：风改了自己的源码、改动并回去以后，派活排队做的那一版。 |
| `selfReleaseText(view, now, canUpdate)` | 函数 | 39 | 做新版这一段写的话：在做、做好了、没做成各一句。做好了以后更新程序接手去查；这一份风没法一键更新（开发时跑的、旧摆法）时说清换不上。没做成的原因由后台用日常话写好（如「类型检查没过」），这里只接时间、安抚和下一步。 |
| `useSelfReleaseActions(view)` | 函数 | 61 | 没做成时那两个按钮背后的事：看日志、再做一次；没办成的原因交给「更新」那行下面写出来。原因只照实说，不一律劝「过一会儿再试」；打不开日志时把日志在哪写出来，自己去找也行。 |

### `src/components/update/UpdateNotice.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `UpdateNotice()` | 函数 | 5 | 状态栏上的一句：新版备好了、上次更新没成。点了打开「关于与更新」，在那里重启，不在状态栏一点就重启。 |

### `src/components/update/UpdateRows.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `UpdateRows({…})` | 函数 | 23 | 设置页「关于与更新」里和更新有关的几行：版本、更新、更新来源、别的版本。 |

### `src/components/update/use-portable-update.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PortableUpdateActions` | 接口 | 10 |  |
| `usePortableUpdate()` | 函数 | 19 | 「关于与更新」和状态栏共用：主进程是唯一真源，这里只照抄它推过来的状态。 |
| `buildTime(iso)` | 函数 | 54 | 打包时间给人看：11-29 19:40；读不出来给空串。 |
| `megabytes(bytes)` | 函数 | 61 |  |
| `openUpdateSettings()` | 函数 | 66 | 打开设置页，定位到「关于与更新」里的「更新」那一行。 |

### `src/host/contracts/activity.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `startActivity、requestOpenInbox、setViewingSession` | 转出 | 8 | 从 ../kit/activity-store |
| `ActivityItem` | 转出 | 9 | 从 ../kit/activity-store |
| `ACTIVITY_JUMP` | 常量 | 12 | 群插件提供「跳到这条活动消息」的中性导航能力，宿主据此装配通知。 |

### `src/host/contracts/approvals.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ApprovalStatus` | 类型 | 10 |  |
| `ApprovalCard` | 接口 | 12 |  |
| `PlanCardData` | 接口 | 51 | S22 计划卡：后端 plans 里的一件待点头计划。 |
| `ApprovalData` | 接口 | 69 |  |
| `EMPTY_APPROVALS` | 常量 | 76 |  |
| `ApprovalQueueService` | 接口 | 78 |  |
| `APPROVALS` | 常量 | 82 |  |
| `EMPTY_APPROVALS_STORE` | 常量 | 85 | 服务没接上时用的空仓库。 |
| `allCards(data)` | 函数 | 89 |  |
| `isQuestionCard(card)` | 函数 | 94 | 成员问你问题的卡（问答卡）：和危险动作同一张签条，类别是 question。 |
| `AWAITING_INPUT_LABEL` | 常量 | 99 | 会话等你回答问答卡时，左栏行和对话头旁写的状态。 |
| `sessionsAwaitingInput(data)` | 函数 | 105 | 有问答卡等你回答的群会话号（卡上的 conversationId）。左栏行、对话头据此标「需要您的输入」；审批插件没装时数据是空的，一个都没有。 |
| `pendingCards(data)` | 函数 | 115 | 等你批准的卡：新来的在上面。 |
| `decidedCards(data, limit)` | 函数 | 122 | 最近定下来的卡（批了、没批、自动放行、撤回、失效），新的在上面。 |
| `cardFor(data, approvalId)` | 函数 | 129 |  |
| `allPlans(data)` | 函数 | 133 |  |
| `pendingPlans(data)` | 函数 | 138 | 等你点头的计划；「接着改」退回的、重启后失效的不再算待批。 |
| `latestPlanFor(data, taskId)` | 函数 | 145 | 这件任务最近的一份计划，不管定没定；一份都没有返回 null。 |
| `planFor(data, taskId)` | 函数 | 154 | 时间线里的计划项用 taskId 与后端的计划对齐。 |

### `src/host/contracts/chat-composer.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ChatComposerDraft` | 接口 | 6 |  |
| `ChatComposerData` | 接口 | 12 |  |
| `EMPTY_CHAT_COMPOSER` | 常量 | 16 |  |
| `ComposerQuote` | 接口 | 22 | 挂到输入框上面的一段引用：和时间线上划选后点「添加到会话」是同一种东西。 add 写成「摘自 某某：」，reply 写成「回复 某某：」，下面是引的原文。 |
| `ChatComposerService` | 接口 | 29 |  |
| `CHAT_COMPOSER` | 常量 | 46 |  |

### `src/host/contracts/dispatch.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HostCommandUnavailableError` | 类 | 6 | 只有界面没接上外壳的传话口子时才会碰到：重启风会重新接上，所以下一步写重启。 |
| `dispatchCommand(op, payload)` | 函数 | 14 | op 单独传，payload 里的同名字段永远盖不掉它。 |

### `src/host/contracts/health.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HealthStatusText` | 类型 | 5 |  |
| `HealthLevel` | 类型 | 6 |  |
| `HealthCheckName` | 类型 | 7 |  |
| `HealthCheckItem` | 接口 | 9 |  |
| `HealthRowView` | 接口 | 18 |  |
| `HealthProgressView` | 接口 | 29 | 后端每查完一行报一次：已查几项、共几项、这一行。 |
| `HealthReportView` | 接口 | 35 |  |
| `HealthPhase` | 类型 | 44 | 界面阶段：没查过 / 正在查 / 查好了 / 整张卡没跑成。 |
| `HealthUiState` | 接口 | 46 |  |
| `HealthService` | 接口 | 54 |  |
| `HEALTH` | 常量 | 59 |  |

### `src/host/contracts/render-run.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RestoreTarget` | 接口 | 5 | 「回到这句之前」问的是哪句话：对话编号、这句发给的成员、消息编号和这句的时间。 |
| `RenderRunSend` | 接口 | 12 |  |
| `RENDER_RUN_SEND` | 常量 | 19 |  |

### `src/host/contracts/slots.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `REGION_IDS` | 常量 | 6 |  |
| `RegionId` | 类型 | 7 |  |
| `SlotProps` | 接口 | 11 |  |
| `SlotName` | 类型 | 87 |  |
| `SLOT_NAMES` | 常量 | 89 |  |
| `NavParams` | 接口 | 109 |  |
| `NavKind` | 类型 | 122 |  |

### `src/host/contracts/templates.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PromptTemplate` | 接口 | 8 |  |
| `TemplatesData` | 接口 | 16 |  |
| `EMPTY_TEMPLATES` | 常量 | 27 |  |
| `TemplatesService` | 接口 | 34 |  |
| `TEMPLATES` | 常量 | 47 |  |

### `src/host/contracts/timeline.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TimelineItem` | 接口 | 7 | 时间线条目：用户的一句话，或成员一轮里的一段（回复、思考、工具调用、计划、用量、配置、压缩）。 |
| `WorkBlock` | 接口 | 26 | 一轮里的工具调用和计划收成的一段，交给执行条画。 |
| `isUserItem(item)` | 函数 | 38 |  |

### `src/host/contracts/workspace.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemberOption` | 接口 | 13 |  |
| `GroupView` | 接口 | 19 |  |
| `SessionView` | 接口 | 27 |  |
| `SessionGoalView` | 接口 | 70 | 目标模式跑到哪了，照 packages/contracts 的 GoalState。 |
| `PendingSessionScope` | 接口 | 78 | 新会话还没发第一句前在输入框旁选好的档位、模式和工作区：发第一句时一起交给后端。 |
| `EMPTY_PENDING_SCOPE` | 常量 | 86 |  |
| `MessageMatch` | 接口 | 95 | 全文搜索命中的一句：在哪个对话、哪条消息，命中处前后各留一小段原文。 |
| `TimelineState` | 接口 | 111 |  |
| `EMPTY_TIMELINE` | 常量 | 120 |  |
| `MemberPause` | 接口 | 128 |  |
| `MemberPauseNotice` | 接口 | 135 |  |
| `QueuedMessage` | 接口 | 141 | 排队等发的一句：成员都回完了按顺序自动发。 |
| `ComposerDraft` | 接口 | 147 | 输入框里还没发的话：正文和附件，按对话各存一份，重启后还在。 |
| `EMPTY_DRAFT` | 常量 | 152 |  |
| `WorkspaceData` | 接口 | 154 |  |
| `EMPTY_WORKSPACE` | 常量 | 187 |  |
| `WorkspaceService` | 接口 | 208 |  |
| `WORKSPACE` | 常量 | 248 |  |
| `EMPTY_WORKSPACE_STORE` | 常量 | 251 | 服务没接上时用的空仓库：用法和真仓库一样，永远是空状态。 |
| `currentSessionId(data, groupId)` | 函数 | 256 | 群当前的对话：没归档的里面最近有动静的那个；还没说过话就是空串，第一句话会新开一个。 |
| `draftKeyOf(sessionId, groupId)` | 函数 | 271 | 草稿的键：有对话号用对话号；还没发第一句的新对话用「new:群编号」，和群后端同一个写法。 |
| `shownSessionId(data)` | 函数 | 277 | S24：中栏正在看哪个对话。临时新对话返回空串；否则用显式选中的，没选中就跟随群内最近未归档对话。 |
| `runningInGroup(data, groupId)` | 函数 | 287 |  |
| `MemberLook` | 接口 | 299 |  |
| `useMemberLook(service)` | 函数 | 307 | 成员编号 → 显示名和颜色：名字先看注册表，再看各群名单；颜色按注册表里的先后固定。服务没接上时名字就是编号。 |

### `src/host/define.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Disposer` | 类型 | 10 |  |
| `CanvasAssetPayload` | 接口 | 13 | 画布放图：画布名和每张图的文件名、base64 字节。 |
| `CanvasExportPayload` | 接口 | 19 | 画布导出：每个文件的文件名和 base64 字节；外壳弹选文件夹写进去。 |
| `ServiceRef` | 接口 | 24 | 服务引用：编号写成「提供方插件编号.名字」，宿主据此拦下冒名登记；type 只给类型推断用。 |
| `serviceRef(id)` | 函数 | 29 |  |
| `RegionMeta` | 接口 | 34 | 一栏叫什么：读屏念的区域名、窄屏页签上的字、中宽时右缘抽屉条上的字。 |
| `PageMeta` | 接口 | 41 | 整页工作区叫什么：左栏底部入口和页头写 label，命令面板列「打开 label」；id 在插件内唯一。 |
| `Badge` | 接口 | 50 | 一栏的件数：窄屏页签和抽屉条上显示，label 给读屏念。 |
| `Contribution` | 接口 | 55 |  |
| `AnyContribution` | 类型 | 68 |  |
| `CommandDefinition` | 接口 | 74 | 一条命令：命令面板照 label 搜、把 shortcut 写在右边，run 干活。 label 与菜单/按钮同名；shortcut 只在真有键位时写，没有就不写（不写占位）。 |
| `PluginHost` | 接口 | 93 | 宿主给插件的全部接口；插件拿不到 window.fengApp，也拿不到别的插件。 |
| `UiPluginDefinition` | 接口 | 153 |  |
| `definePlugin(definition)` | 函数 | 169 |  |

### `src/host/discover.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `discoverPlugins()` | 函数 | 15 |  |

### `src/host/frames.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `pluginsDegraded(status)` | 函数 | 31 | 要不要出「这次没打开插件」卡：只认这次启动出了岔子（退档启动、启动时跳过了插件）。用户在插件中心自己关掉的不算：那是用户的选择，卡上说「这次启动没开、重启会自动打开」是错的（真机复测第 5 条）。 |
| `framePanels(bridge, getJson)` | 函数 | 38 |  |

### `src/host/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `definePlugin、serviceRef、Badge、Disposer、PluginHost` | 转出 | 14 | 从 ./define |
| `SlotProps` | 转出 | 15 | 从 ./contracts/slots |
| `isUserItem、TimelineItem、WorkBlock` | 转出 | 16 | 从 ./contracts/timeline |
| `currentSessionId、EMPTY_TIMELINE、EMPTY_WORKSPACE、EMPTY_WORKSPACE_STORE、draftKeyOf、EMPTY_DRAFT、runningInGroup、shownSessionId、useMemberLook、WORKSPACE、EMPTY_PENDING_SCOPE、ComposerDraft、GroupView、MemberLook、MemberOption、MemberPause、MemberPauseNotice、MessageMatch、QueuedMessage、SessionView、SessionGoalView、PendingSessionScope、TimelineState、WorkspaceData、WorkspaceService` | 转出 | 17 | 从 ./contracts/workspace |
| `allPlans、APPROVAL_KEYS、APPROVALS、AWAITING_INPUT_LABEL、cardFor、decidedCards、EMPTY_APPROVALS、EMPTY_APPROVALS_STORE、latestPlanFor、pendingCards、pendingPlans、isQuestionCard、planFor、sessionsAwaitingInput、ApprovalCard、ApprovalData、ApprovalStatus、PlanCardData、QuestionField` | 转出 | 44 | 从 ./contracts/approvals |
| `ACTIVITY_JUMP、requestOpenInbox、setViewingSession、startActivity、ActivityItem` | 转出 | 65 | 从 ./contracts/activity |
| `RENDER_RUN_SEND、RenderRunSend` | 转出 | 72 | 从 ./contracts/render-run |
| `HEALTH、HealthCheckItem、HealthLevel、HealthPhase、HealthProgressView、HealthReportView、HealthRowView、HealthService、HealthStatusText、HealthUiState` | 转出 | 73 | 从 ./contracts/health |
| `CHAT_COMPOSER、EMPTY_CHAT_COMPOSER、ChatComposerData、ChatComposerDraft、ChatComposerService、ComposerQuote` | 转出 | 85 | 从 ./contracts/chat-composer |
| `EMPTY_TEMPLATES、TEMPLATES、PromptTemplate、TemplatesData、TemplatesService` | 转出 | 93 | 从 ./contracts/templates |
| `NoticeBar、NoticeBarProps` | 转出 | 100 | 从 ../components/status/NoticeBar |
| `NoticeFrame` | 转出 | 101 | 从 ../components/status/NoticeStack |
| `ErrorNextSteps、NO_BUTLER_HINT、ErrorNextStepHandlers` | 转出 | 102 | 从 ../components/status/ErrorNextSteps |
| `HealthCard` | 转出 | 107 | 从 ../components/health/HealthCard |
| `HealthSettingsSection、HealthStatus` | 转出 | 108 | 从 ../components/health/HealthStatus |
| `PluginSettings、usePluginSettingPending` | 转出 | 109 | 从 ./PluginSettings |
| `useHealthCard` | 转出 | 110 | 从 ../components/health/useHealth |
| `FengPromptPane` | 转出 | 112 | 从 ../components/settings/FengRules |
| `acceptProgress、acceptReport、beginCheck、createHealthStore、failCheck、onlyNotInstalled、summaryLine` | 转出 | 113 | 从 ../components/health/store |
| `dispatchCommand、HostCommandUnavailableError` | 转出 | 122 | 从 ./contracts/dispatch |
| `REGISTRY_MEMBERS、RegistryMember` | 转出 | 123 | 从 ../components/settings/member-registry |
| `asDict、count、list、text、Dict` | 转出 | 124 | 从 ./kit/read |
| `createStore、useStore、StoreApi` | 转出 | 125 | 从 ./kit/store |
| `baseName、clock、dayLabel、elapsed、memberDisplayName、messageOf、nextRunLabel、resetText、sealText、senderNameParts、shortName、shortPath、whenText` | 转出 | 126 | 从 ./kit/format |
| `Icon、TOOL_ICONS` | 转出 | 141 | 从 ./kit/icons |
| `FoldLabel、FoldToggle、FoldLabelProps、FoldToggleProps` | 转出 | 142 | 从 ./kit/Fold |
| `Keycaps、KeycapsProps` | 转出 | 143 | 从 ./kit/Keycaps |
| `MemberAvatar、MemberAvatarProps` | 转出 | 144 | 从 ./kit/MemberAvatar |
| `memberIcon` | 转出 | 145 | 从 ./kit/member-icons |
| `listPhase、ListPhase` | 转出 | 146 | 从 ./kit/list-phase |
| `PageActions、PageFrame、PageHead` | 转出 | 147 | 从 ./kit/PageFrame |
| `PAGE_OPENING_EVENT` | 转出 | 148 | 从 ./runtime |
| `Markdown` | 转出 | 149 | 从 ./kit/Markdown |
| `RevealContext、useDisclosure` | 转出 | 150 | 从 ./kit/reveal |
| `openPreview、previewKindOf` | 转出 | 151 | 从 ../components/preview/store |
| `useNow` | 转出 | 152 | 从 ./kit/now |
| `missingMembersOf、useMissingMembers、withoutMissing` | 转出 | 153 | 从 ./kit/member-installed |
| `Slot、useFocusTarget、useHost、useHostConnected、usePortableState、useRequiredService、useService` | 转出 | 154 | 从 ./react |
| `Dialog、Popover` | 转出 | 163 | 从 ../components/preview/overlay |
| `DialogCloseX` | 转出 | 164 | 从 ../components/DialogCloseX |
| `PathLink` | 转出 | 165 | 从 ./kit/path-link |
| `foldUnchanged、lineDiff、DiffBlock、DiffLine` | 转出 | 166 | 从 ./kit/line-diff |
| `revealLocalPath` | 转出 | 167 | 从 ../components/preview/store |
| `attachmentKind、attachmentsOf、fileSizeText、folderAttachment、pastedAttachments、pathForFile、splitAttachments、transferItems、withAttachments、Attachment、AttachmentKind` | 转出 | 168 | 从 ./kit/attachments |
| `useVirtualizer` | 转出 | 181 | 从 @tanstack/react-virtual |
| `ControlledFileAction` | 类型 | 184 | 受控文件动作：插件只给来源名和文件标识，壳按来源校验过才打开、定位或复制位置。 |
| `controlledFileCommand(source, id, action)` | 函数 | 186 |  |
| `onDispatchState(listener)` | 函数 | 204 | 派活状态的订阅：定时任务界面只关心下次几点跑，外壳原样转给它。 |
| `onDispatchNotice(listener)` | 函数 | 212 | 派活读写的提示：定时任务界面据此显示一条警告。 |
| `getSettings()` | 函数 | 220 | 设置读写：插件只给要改的键，具体落在哪份设置文件由外壳定。 |
| `patchSettings(values)` | 函数 | 229 |  |
| `pickFolder(title)` | 函数 | 237 | 系统选文件夹窗口：选好回路径，取消回空串。 |
| `getMemoryHomeState()` | 函数 | 243 | 第一次打开：记忆现在接在哪、还要不要选。 |
| `chooseMemoryHome(choice)` | 函数 | 249 | 第一次打开选记忆放哪：existing 选自己已有的文件夹，blank 在「我的」建一份空白的。 |
| `knowledgeCommand(payload)` | 函数 | 257 | 资料库自己的后端命令：图谱、图片搜索都走这一条。 |
| `KnowledgePassage` | 接口 | 264 |  |
| `KnowledgeSemanticStatus` | 类型 | 275 |  |
| `KnowledgePassagesResult` | 接口 | 281 |  |
| `knowledgePassagesCommand(payload)` | 函数 | 286 |  |
| `knowledgeRecommendCommand(payload)` | 函数 | 305 |  |
| `requestMemoryDraft(text, label)` | 函数 | 328 | 往记忆管理送一段草稿：记忆插件接住就开记忆页、填进一条新便签，插件不直接读记忆页。返回有没有人接：记忆插件关着时没人接，调用方要自己告诉人怎么办。 |
| `SessionExportResult` | 类型 | 334 |  |
| `exportSession(sessionId)` | 函数 | 364 |  |
| `worktreesCommand(payload)` | 函数 | 391 | 撤回中心要用工作副本、记忆两边的撤回引擎，对话组的恢复也走命令：两个引擎留在各自插件，只经这几条调。 |
| `memoryCommand(payload)` | 函数 | 398 |  |
| `groupsCommand(payload)` | 函数 | 405 |  |
| `getAvatar(payload)` | 函数 | 416 | 头像现在用的是哪张：外壳转基座 /avatar，回种类、编号、来源（uploaded 换过 / default 默认图标）和引用。只读引用，不回图片字节；换头像走 groupsCommand 的 avatarUpload。 |
| `onPluginEvent(listener)` | 函数 | 429 | 撤回中心同时听工作副本和记忆两边的状态：一个插件只跟一个后端，这里给一条不按后端编号过滤的监听。 |
| `onChatDefaultTarget(listener)` | 函数 | 497 | 帮手小组里说话没 @ 谁时交给谁（成员编号）：读分工规则里的 chatDefaultTarget，规则一改就再报一次。 |
| `onRuleEnabled(listener)` | 函数 | 510 | 分工规则里各成员的「允许接活」（成员编号 → 开没开），规则一改就再报一次。输入框「没点名，发给 X」靠它说清 X 会不会接：派活只交给允许接活的成员。 |

### `src/host/kit/activity-store.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `InboxKind` | 类型 | 13 |  |
| `ActivityItem` | 接口 | 15 |  |
| `UsageRow` | 接口 | 29 |  |
| `MemberEnv` | 接口 | 40 | 成员会话当前的环境：群后端把 acp-driver 的 session/env 转进 groups/state 的 env，按成员记最新一份。 |
| `ActivityState` | 接口 | 164 |  |
| `memberSessionKey(conversationId, memberId)` | 函数 | 240 | 群后端给每个成员在每段对话里开一条会话，会话号写成「群对话号~成员编号」（groups/timeline.mjs memberSessionKey）。 |
| `ofConversation(bySession, conversationId)` | 函数 | 245 | 一段对话里各成员的那一份：成员编号 → 这段对话的值；没有对话号（临时新对话）时一份都没有。 |
| `sortByLiveTargets(items, parked, live)` | 函数 | 326 | 按整状态把通知分成三份：还指向在的 → 显示；指向「最近删除」里的对话（小组还在）→ 暂存；别的丢掉。暂存里的对话撤销回来了，就带着原来的已读没读放回显示。没带整状态（live 为 null）时照旧全显示。 |
| `pointsToLive(item, groups, sessions)` | 函数 | 354 | 这条通知指的小组、对话还在不在；没写小组或对话（idle）的不算指向谁，留着。 |
| `applyActivityEvent(type, event)` | 函数 | 367 | 事件落地：真事件和测试事件走同一条路，保证 e2e 造出来的状态和线上一致。 |
| `startActivity(host)` | 函数 | 519 | 只在插件装上时调一次；卸下时退订，避免热重载重复接事件。 |
| `kindOf(value)` | 函数 | 548 |  |
| `useActivityItems()` | 函数 | 555 |  |
| `useActivityUndo()` | 函数 | 559 |  |
| `useActivityOpenRequest()` | 函数 | 563 |  |
| `UsageScope` | 常量 | 571 | 用量卡取数的范围：右栏「对话容量」包一层、传当前对话号，卡里的用量、没报、压缩次数就只算这段对话；没包的地方（状态栏「用量」浮层）是 null，照旧看成员全部的。 |
| `usageRowIn(state, memberId, scope)` | 函数 | 574 | 一个成员的用量：范围是 null 看它全部的，给了对话号只看这段对话的。 |
| `noUsageIn(state, memberId, scope)` | 函数 | 585 | 这个成员报过用量却没报 token 数没有，范围同上。 |
| `compactCountIn(state, memberId, scope)` | 函数 | 592 | 这个成员压缩过几次，范围同上。 |
| `useUsageRow(memberId)` | 函数 | 602 |  |
| `useNoUsage(memberId)` | 函数 | 607 |  |
| `useCompactCount(memberId)` | 函数 | 612 |  |
| `useUsageByMember()` | 函数 | 618 | 全部成员的用量，状态栏「用量」浮层用；右栏用 useConversationUsage。 |
| `useConversationUsage(conversationId)` | 函数 | 623 | 这段对话里各成员的用量。 |
| `useMemberEnv()` | 函数 | 629 | 每个成员最新的环境，状态栏用；右栏用 useConversationEnv。 |
| `useConversationEnv(conversationId)` | 函数 | 634 | 这段对话里各成员的环境。 |
| `useNoUsageMembers()` | 函数 | 640 | 全部成员里报过用量却没报 token 数的，状态栏用；右栏用 useConversationNoUsage。 |
| `useConversationNoUsage(conversationId)` | 函数 | 645 | 这段对话里报过用量却没报 token 数的成员。 |
| `noUsageMembersOf(sessions, conversationId)` | 函数 | 651 | 没报 token 数的成员会话号里，挑出这段对话的，还原成成员编号。 |
| `useQuotaRows()` | 函数 | 660 | 按账号的额度行：状态栏「用量」浮层的「订阅额度」一节读它。 |
| `useGroupNames()` | 函数 | 664 |  |
| `activityState()` | 函数 | 668 |  |
| `markRead(ids)` | 函数 | 680 | 标看过：先改本地，记住这一批给「撤回」；上一批撤不回了，这时才告诉后端。后端没有「改回没看过」的口子，所以还能撤回的这一批留到撤回窗口过了（浮层关上、换下一批）再交。 |
| `setConversationInView(shown)` | 函数 | 697 | App 报对话区是不是摆在眼前；从设置页、整页回到对话时，把正开着的对话补清一遍。 |
| `setViewingSession(sessionId)` | 函数 | 706 | 群插件告诉这里正打开哪个对话；打开时把那个对话的新回复和进展清掉，之后再来的也随到随清。传空串表示没开对话。 |
| `markSeen(ids)` | 函数 | 712 | 自动清：正看着的对话里的新回复和进展算看过，直接交后端，不进撤回。 |
| `seenIn(items, sessionId)` | 函数 | 728 | 正看着这个对话时，哪些条目算看过：新回复和进展；「等你回复」要你答了才算完，不自动清。 |
| `undoRead()` | 函数 | 735 |  |
| `discardUndo()` | 函数 | 744 | 撤回窗口过了：这一批交给后端存成看过。 |
| `requestOpenInbox()` | 函数 | 750 | 命令面板的「通知」：浮层自己订阅这个数，看见涨了就打开。 |
| `formatCount(value)` | 函数 | 755 | 一万以上写「12.4 万」，末尾 .0 去掉，跟规格和时间线同一套写法。 |
| `percent(row)` | 函数 | 762 |  |
| `formatCost(row)` | 函数 | 768 | 金额只在成员真报时出现：前面写明是花费；没报币种就说清，不让人对着一个数字猜。 |

### `src/host/kit/attachments.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Attachment` | 接口 | 6 | 附件跟着这句话走，不上传：正文后面空一行，每个附件一行「[附件:名字:完整路径]」，成员照路径去读；时间线上再拆出来画成芯片。Windows 文件名里没有冒号，路径里的盘符冒号不影响拆。文件夹也按路径挂，路径末尾多一个分隔符：成员一看就知道是文件夹，界面据此画文件夹图标。 |
| `withAttachments(body, files)` | 函数 | 14 |  |
| `splitAttachments(text)` | 函数 | 23 | 从一句话末尾拆出附件行；没有附件时正文原样返回。 |
| `fileSizeText(bytes)` | 函数 | 45 | 大小写到 B、KB、MB，数和单位之间空一格。 |
| `pathForFile(file)` | 函数 | 59 | 选的、拖进来的文件在本机的完整位置；拿不到回空串，芯片标红、发送按钮说明原因。 |
| `PickedItem` | 接口 | 70 | 拖进来、粘贴进来、选进来的一项：浏览器给的文件对象，加上它是不是文件夹。 |
| `TransferLike` | 接口 | 76 | 拖放、粘贴给的那一包：只用到文件列表和条目（条目认得出文件夹）。 |
| `transferItems(data)` | 函数 | 107 | 从拖放或粘贴那一包里取出文件和文件夹；条目和文件按顺序一一对应，认不出的当文件。 |
| `folderPath(path)` | 函数 | 116 | 文件夹的路径末尾补一个分隔符（照路径里用的那种斜杠）；空路径原样回空。 |
| `attachmentsOf(items, pathOf)` | 函数 | 122 | 选的、拖进来、粘贴进来的一批记成芯片：名字、本机位置、大小；文件夹不带大小。位置拿不到的芯片标红，发之前要移除。 |
| `folderAttachment(path)` | 函数 | 135 | 文件夹的路径交给芯片：名字取最后一段，路径末尾补分隔符。 |
| `AttachmentKind` | 类型 | 144 |  |
| `attachmentKind(item)` | 函数 | 147 | 芯片画什么图标：路径末尾带分隔符的是文件夹，图片后缀的是图片，别的都是文件。 |
| `PasteResult` | 接口 | 153 | 粘贴那一下：要挂上的附件，和要不要拦下浏览器自己的粘贴（拦了框里就不再进字）。 |
| `pastedAttachments(data, pathOf)` | 函数 | 164 | 输入框里按 Ctrl+V：剪贴板里有文件（资源管理器里复制的文件、文件夹、图片文件）就按本机位置挂上，不复制；截图这类没存在电脑上的图也挂成芯片，没有位置标红，说清要先存成文件。从文档里复制的一段字常常还捎着一张同样内容的图：有字又只有没位置的图时，照常贴字、不挂图。剪贴板里没有文件就不管，浏览器照常把字贴进框里。 |

### `src/host/kit/compaction-tally.ts`

压缩次数按记录编号去重：群状态每次推来的是全部历史压缩记录，同一编号只算一次；单独推来的压缩事件带的编号跟群状态里那条相同，也只算一次。没有编号的记录没法去重，每条照算。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CompactionRecord` | 接口 | 7 | 一条压缩记录：哪个成员、记录编号、什么时候压的。 |
| `CompactionTally` | 接口 | 14 | 活动存储里跟压缩有关的三份：各成员次数、最近一次的时刻、算过的记录。 |
| `tallyCompactions(prev, records)` | 函数 | 22 | 把一批压缩记录并进已有的计数，算过的编号跳过；返回新的一份，不改传进来的。 |

### `src/host/kit/Fold.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FoldLabelProps` | 接口 | 8 |  |
| `FoldLabel({…})` | 函数 | 17 | 折叠行上的字：「开发用 · 1 个」。 |
| `FoldToggleProps` | 接口 | 34 |  |
| `FoldToggle({…})` | 函数 | 47 | 自己管开关的折叠行：一个按钮，aria-expanded 跟着开关，箭头随它转。 |

### `src/host/kit/format.ts`

界面上的时间、时长、路径、成员色、印章字和错误提示：纯函数，单测直接测。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `messageOf(error)` | 函数 | 23 | 主进程转过来的错误前面带着通道名，界面只留后面那句人话；没有中文的英文报错先换成人话。 |
| `memberColor(memberId, catalog)` | 函数 | 48 | 成员色跟着成员走，不跟着群走：按成员在注册表里的先后取色，同一个成员在哪个群、哪一栏都是同一个颜色；注册表里没有的（比如老消息里的成员）按编号散列取色。 |
| `sealText(label)` | 函数 | 61 | 印章上的字：中文取第一个字；英文多词取各词首字母（Claude Code → CC），单词取前两个字母。 |
| `shortName(label)` | 函数 | 82 | 时间线左栏那一小格放不下长名字：去掉末尾括号里的注释（假成员（M5） → 假成员），全名放在提示里。 |
| `senderNameParts(name)` | 函数 | 92 | 成员名字切段：英文按空格和小写接大写处切成词，词内不断；其余字符一个一段，中文在字间换行。时间线里名字在头像右边、只占一行；一问多答的并排卡片里名字最多两行，靠这几段决定在哪换行。 AlexandriaMontgomery → Alexandria、Montgomery。 |
| `memberDisplayName(candidate, memberId)` | 函数 | 106 | 成员显示名：名单里查不到（被移走或测试注入的假编号）时写「未知成员」（跟右栏任务中心同一个说法），不露内部编号。 |
| `clock(at)` | 函数 | 115 | 消息旁边的时刻：14:26。 |
| `whenText(at, now)` | 函数 | 125 | 一件事发生在什么时候，全软件同一种写法：今天「今天 09:05」、昨天「昨天 23:59」、今年更早「3 月 1 日 08:00」、往年「2025 年 1 月 2 日」。汉字和数字之间留半角空格。通知、随手记、记忆、对话清理、做新版这些「什么时候」都走这一个，不再各写一套。 |
| `dayLabel(at, now)` | 函数 | 139 | 列表里的日子：今天写时刻，昨天写「昨天」，今年写月-日，更早写年-月-日。 |
| `nextRunLabel(at, now)` | 函数 | 169 | 下一次什么时候跑：今天、明天直接说，再往后写「12月2日 周三」，都带 24 小时制的钟点。系统的 toLocaleString 写出来是「11/30周一 18:30」，日期和星期挤在一起。 |
| `elapsed(ms)` | 函数 | 182 | 用时：12 秒、2 分 14 秒、1 小时 5 分。 |
| `shortPath(path)` | 函数 | 195 | 路径太长时留最后三段，前面用「…/」代替；完整路径放提示和读屏文案里。 |
| `baseName(path)` | 函数 | 204 | 路径的最后一段：工作副本、文件名只显示名字。 |
| `resetText(resetAt, now)` | 函数 | 217 | 额度重置时刻：1 小时内写「47 分后重置」，24 小时内写「2 小时 13 分后重置」，再远写「12 月 11 日 17:31 重置」；没给或给错写「重置时刻未知」，已过点写「应已重置，等确认」。额度卡片和任务中心共用。 |

### `src/host/kit/icons.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `IconName` | 类型 | 125 |  |
| `TOOL_ICONS` | 常量 | 128 | 工具类别对应的图标：读、改、删、跑、搜、联网各一个，不随场景换。 |
| `Icon({…})` | 函数 | 141 |  |

### `src/host/kit/Keycaps.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `KeycapsProps` | 接口 | 12 |  |
| `Keycaps({…})` | 函数 | 21 |  |

### `src/host/kit/line-diff.ts`

两段全文按行对比，没变的行只留改动前后各 3 行，中间折起来。撤回中心「看完整差异」和右栏「审阅」的上一轮共用。跟设置「风的固定规矩」那份 lineDiff 同一个输出（没变、删去、加上按原顺序列），但要扛 256KB 的文件：先剥掉首尾相同的行，剩下的小段整张表算最长公共子序列，大段先按两边各只出现一次的行切开再算，实在切不开就整段算删去再加上，不让界面卡住。原先放在撤回中心插件里，右栏也要用，挪进界面工具箱经 @host 给。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DiffLine` | 接口 | 8 | 两段全文按行对比，没变的行只留改动前后各 3 行，中间折起来。撤回中心「看完整差异」和右栏「审阅」的上一轮共用。跟设置「风的固定规矩」那份 lineDiff 同一个输出（没变、删去、加上按原顺序列），但要扛 256KB 的文件：先剥掉首尾相同的行，剩下的小段整张表算最长公共子序列，大段先按两边各只出现一次的行切开再算，实在切不开就整段算删去再加上，不让界面卡住。原先放在撤回中心插件里，右栏也要用，挪进界面工具箱经 |
| `lineDiff(before, after)` | 函数 | 130 | 逐行比：照原来的顺序列出没变的、删去的、加上的。beforeText 为 null（改之前没有这个文件）时传空串。 |
| `DiffBlock` | 类型 | 185 | 展开区的一块：照常列出的几行，或者折起来的一串没变的行；start 是这块第一行在整份对比里的位置。 |
| `foldUnchanged(lines, context)` | 函数 | 193 | 没变的行只留每处改动前后各 context 行，其余连着的折成一块，点了再展开。只藏一行时不折：换成一个「没变的 1 行」按钮也不省地方。 |

### `src/host/kit/list-phase.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ListPhase` | 类型 | 6 | 异步读的列表现在处在哪一步：还没读完是「加载中」，读完是空的才是「空」。 2026-12-14 真机走查：记忆页、资料库打开时先说「还没有」「已读进 0 份」，十几秒后才列出来，像是没接上。各页按这一个判断分四态，不拿「列表还是空数组」当「空」。 |
| `listPhase(state)` | 函数 | 8 |  |

### `src/host/kit/markdown-paths.ts`

成员正文里的本机路径：认出来换成能点的路径（画布参考包第 5 节第一处）。只认绝对路径（盘符、\\ 开头、/ 开头且至少两段）；行内代码整段是路径的也算；代码块不动（那是给人复制的命令）。行内代码像相对路径的（带分隔符、末段有扩展名）也包一层，点不开，只悬停说明为什么。这里只改 Markdown 语法树，画成什么由 Markdown.tsx 的 feng-path 组件定。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `isAbsolutePath(value)` | 函数 | 34 | 整段是绝对路径（行内代码用）：和 preview/store.ts 的 isAbsoluteLocalPath 同一口径，再要求没有空白。 |
| `looksLikeRelativePath(value)` | 函数 | 40 | 像相对路径：带 / 或 \ 分隔、末段有扩展名、没有空白，也不是网址。 |
| `splitPaths(text)` | 函数 | 48 | 把一段正文切成文字和路径几段；路径尾巴上的标点还给文字。 |
| `remarkLocalPaths()` | 函数 | 110 | remark 插件：正文和行内代码里的路径换成 feng-path 节点。 |

### `src/host/kit/Markdown.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Markdown({…})` | 函数 | 58 | 成员回复按 Markdown 排：段落、列表、代码块、表格；边生成边重排。 |

### `src/host/kit/member-icons.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `memberIcon(memberId)` | 函数 | 14 | 成员编号对应的头像地址；编号带后缀的（例如 antigravity-claude）按前缀认。没有就是空串。 |

### `src/host/kit/member-installed.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `missingMembersOf(report)` | 函数 | 10 | 这台电脑上确定没装的成员（走查 27）：体检的「装没装」那一项查出来没装才算；还没体检、体检读不到、查不了的都不算没装，照旧列出来，免得数据没到就把人藏掉。新建小组的成员勾选、任务中心「空着」、定时任务的「交给谁」这些可选项都按它把没装的拿掉。 |
| `withoutMissing(members, missing)` | 函数 | 16 | 可选成员里拿掉没装的；成员编号带后缀的（antigravity-claude）按前缀认。 |
| `useMissingMembers()` | 函数 | 65 | 确定没装的成员编号；体检结论一变就跟着变。 |

### `src/host/kit/MemberAvatar.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemberAvatarProps` | 接口 | 11 |  |
| `MemberAvatar({…})` | 函数 | 26 |  |

### `src/host/kit/now.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useNow(active)` | 函数 | 4 | 正在跑的东西每秒走一次表：折叠成一行时也看得出它还活着。 |

### `src/host/kit/PageFrame.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PageHead({…})` | 函数 | 15 |  |
| `PageFrame({…})` | 函数 | 64 | 整页外框：页头 + 页体；页体里的 PageActions 摆进页头的动作格。 |
| `PageActions({…})` | 函数 | 95 | 页自己的动作（新任务、新增资源…）摆进页头那一行，不在页体里再起一行标题栏。不在整页外框里（比如单测、别处借用）就原地画出来。 |

### `src/host/kit/path-link.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RELATIVE_HINT` | 常量 | 32 | 相对路径点不开的原因，悬停时写在路径下面。 |
| `PLACE_IN_CANVAS_EVENT` | 常量 | 35 | 「放进画布」发的窗口事件：画布插件接住（plugins/canvas/client/ui/place-request.ts 同一个字）；画布关着时菜单里不出这一项。 |
| `canPlaceInCanvas(path)` | 函数 | 41 | 路径是不是能放进画布的图片。 |
| `placeItemShown(path, canvasOn)` | 函数 | 46 | 菜单里出不出「放进画布」：是图片、画布插件开着才出；关着点了没人接，不能一声不响。 |
| `useCanvasPluginOn()` | 函数 | 58 | 画布插件开着没：读宿主运行时里现成的插件状态（插件中心开关、左栏入口用的同一份），不另存。 |
| `PathLink({…})` | 函数 | 71 | 点得开的本机路径（规格 01 第 92 行）：单击能预览的进预览，别的交默认程序，能直接执行的类型只在文件夹里显示；右键、菜单键或 Shift+F10 出菜单：在预览里看、（图片才有）放进画布、打开、在文件夹中显示、复制路径。相对路径不知道相对谁，只显示、不能点。 |

### `src/host/kit/read.ts`

从基座推来的事件里逐项读值：读不到就给安全默认值，后端多加字段不影响界面，少了字段界面照常画。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Dict` | 类型 | 5 | 从基座推来的事件里逐项读值：读不到就给安全默认值，后端多加字段不影响界面，少了字段界面照常画。 |
| `asDict(value)` | 函数 | 7 |  |
| `text(value, fallback)` | 函数 | 13 |  |
| `count(value, fallback)` | 函数 | 17 |  |
| `list(value)` | 函数 | 21 |  |

### `src/host/kit/reveal.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RevealContext` | 常量 | 8 | 把刚展开的内容露出来。时间线里由 Timeline 换成「先让虚拟列表量好这一行，再滚到看得见」；不在时间线里就直接滚到看得见。 |
| `useDisclosure(initial)` | 函数 | 16 | 点开、收起的一块。点开时先把内容画出来再滚到看得见：贴着底展开最后一条，不会只露出它的尾巴。由别的状态自动打开（比如某一步没成）时不滚，免得抢走正在读的位置。 |

### `src/host/kit/store.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createStore` | 转出 | 6 | 从 zustand/vanilla |
| `useStore` | 转出 | 7 | 从 zustand |
| `useShallow` | 转出 | 8 | 从 zustand/react/shallow |
| `ReadonlyStore` | 类型 | 12 | 服务对外给的仓库：能读当前值、能订阅变化，改不了。 |

### `src/host/plugin-settings.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_SETTING_GROUPS` | 常量 | 11 | 插件自己的设置搬进自己的页（插件中心规格 3.6）：哪个插件管哪几组设置、搬到哪张页，以及别处（设置页搜索）要打开那张页并定位到某一项时的待办请求。 |
| `PLUGIN_SETTING_PLACES` | 常量 | 17 | 搬过去的设置在哪张页：搜索结果行写「在<页名> › 设置」。 |
| `PLUGIN_SETTING_OPEN_COMMANDS` | 常量 | 23 | 打开那张页的命令：插件关着时命令表里没有它。 |
| `pluginOfSettingGroup(groupId)` | 函数 | 29 | 这组设置归哪个插件；不归哪个插件（风本身、基础插件的）回空串。 |
| `settingGroupsOf(pluginId, declarations)` | 函数 | 37 | 按插件取它自己的那几组，照声明原来的先后。 |
| `pluginSettingPlaceText(pluginId, enabled)` | 函数 | 46 | 搜索结果行那句：插件开着写在哪张页的设置里，关着写去插件中心打开。 |
| `pluginSettingRequest` | 常量 | 60 |  |
| `requestPluginSetting(pluginId, key)` | 函数 | 62 |  |
| `takePluginSettingRequest(pluginId)` | 函数 | 67 | 接走这个插件的待办：有就回那一项的键并清掉，没有回空串。 |
| `SettingsDeclarationLike` | 接口 | 75 | 设置组的声明：和设置页拿到的一样。 |
| `PluginSettingsFormProps` | 接口 | 83 | 插件页里那份设置表单要的几样：和设置页的 SettingsForm 同一套，只用到这几项。 |
| `providePluginSettingsForm(form)` | 函数 | 99 |  |
| `pluginSettingsForm()` | 函数 | 103 |  |

### `src/host/PluginSettings.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PluginSettings()` | 函数 | 91 | 插件页里的「设置」分区：只渲染这个插件自己那几组（按插件编号取，取不到别人的），表单和设置页同一套。设置页搜索点了「在…› 设置」过来时，滚到那一项、焦点落上去。 |
| `usePluginSettingPending()` | 函数 | 147 | 设置页搜索要打开本插件的设置分区：插件页据此切到「设置」，接走由 PluginSettings 定位后做。 |

### `src/host/react.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RuntimeProvider({…})` | 函数 | 28 |  |
| `useRuntime()` | 函数 | 38 |  |
| `useOptionalRuntime()` | 函数 | 47 | 拿得到运行时就给，拿不到（单测里单独画的部件）返回 null，不抛错。 |
| `useRuntimeState(selector)` | 函数 | 51 |  |
| `useRegion(region)` | 函数 | 55 |  |
| `useHost()` | 函数 | 60 | 插件组件里拿自己的 PluginHost。 |
| `useService(ref)` | 函数 | 68 |  |
| `usePortableState()` | 函数 | 73 | 停写（移动硬盘断开）状态：从宿主的便携状态接口拿，重连后自动恢复。 |
| `useHostConnected()` | 函数 | 88 | 跟基座连上没有：装上时问一次初值，之后跟连接变化；插件不读 window.fengApp。 |
| `useRequiredService(ref)` | 函数 | 109 | 插件定义里 requires 写了的服务：装上时一定有。 |
| `useFocusTarget(prefix)` | 函数 | 118 | 等着落焦点的目标里前缀对得上的那个（去掉前缀后的部分）；焦点落好或找不到目标时调 done。 |
| `Fault({…})` | 函数 | 143 | 出错提示：说哪块坏了、别的还能用、点哪里继续，每种样子都带「重试」。出错代号不往界面上印，只记在 data-fault-code 上给测试和排查读；技术细节进日志。 |
| `PageEntry` | 接口 | 280 | 整页工作区一页：哪份贡献、叫什么。 |
| `usePages()` | 函数 | 287 | 列出插件放进 app.page 的整页工作区；没写 page 的贡献不算，启动失败的也不出入口。 |
| `PageSlot({…})` | 函数 | 301 | 只画 app.page 里的那一页；那页的插件卸掉了就什么也不画，由调用方关掉。 |
| `Slot({…})` | 函数 | 312 | 插槽：按先后画出各插件放进来的组件；separator 夹在相邻两份中间。 only / except 按插件编号只画、不画哪几家（插件中心详情只画这一家的设置那节，设置页就不再画它）。 |
| `RegionBadge({…})` | 函数 | 353 | 某一栏的件数：由给这一栏起名的插件报；没人报或报的时候出错，就当没有件数。 |
| `PageBadge({…})` | 函数 | 384 | 一张插件整页的件数：左栏底入口上显示；那页没报件数或报的时候出错，就当没有。 |
| `RootBoundary` | 类 | 417 | 整个界面的最后一道：宿主自己画崩了才到这里，给一个重新加载。 |

### `src/host/runtime.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HostBridge` | 接口 | 23 | 宿主用到的预加载接口；单测里换成假的。 |
| `PluginStatus` | 类型 | 54 |  |
| `SlotEntry` | 类型 | 56 |  |
| `ActiveEntry` | 类型 | 73 |  |
| `RegionView` | 接口 | 75 |  |
| `CommandView` | 接口 | 82 | 命令面板照这份清单列命令：编号、谁登记的、显示什么、右边写哪个键。 |
| `RuntimeState` | 接口 | 94 |  |
| `HostRuntime` | 接口 | 117 |  |
| `RuntimeOptions` | 接口 | 142 |  |
| `PAGE_OPENING_EVENT` | 常量 | 154 | 中栏要换页（开设置、插件页，或跳回对话）时宿主发的窗口事件：自己管页的插件（记忆页）收到就让位。 |
| `fetchJson(url)` | 函数 | 227 | 取基座的一个只读地址，按 JSON 读回来。 |
| `createHostRuntime(options)` | 函数 | 236 |  |

### `src/layout.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LayoutMode` | 类型 | 1 |  |
| `WIDE_MIN` | 常量 | 3 |  |
| `MEDIUM_MIN` | 常量 | 4 |  |
| `effectiveLayoutWidth(cssWidth, textScale)` | 函数 | 7 | 等效布局宽度只按文字缩放折算，系统 DPI 不进这条公式（规范 3.4）。 |
| `layoutForWidth(cssWidth, textScale)` | 函数 | 11 |  |
| `MeasuredText` | 接口 | 20 | 量截断用的几样：页面上的元素都有，单测里给假的。 |
| `truncatedTitle(element)` | 函数 | 29 | 文字被截断（一行省略号、或溢出被藏起）时悬停要显示的全文；没截断、没字回 null。差 1 像素以内算没截断。 |
| `attachTruncationTitles(root, selector)` | 函数 | 42 | 给一块区域里会被截断的文字补悬停全文：指针移到 selector 命中的元素上时量一次，截断了写 title，窗口放宽后不再截断就撤掉。自己带 title 的元素不动。返回解绑函数。 |

### `src/lib/utils.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `cn` | 转出 | 1 | 从 cn |

### `src/main.tsx`

### `src/panel-lifecycle.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HiddenPanelRetainer` | 接口 | 1 |  |
| `createHiddenPanelRetainer(options)` | 函数 | 8 | 面板切走先保活（滚动位置和表单状态还在），超过约定时间才真正销毁。 |

### `src/plugin-sizing.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ResizeSize` | 接口 | 1 |  |
| `resizeParams(w, h)` | 函数 | 6 |  |
| `applyResizeHeight(current, params, maxHeight)` | 函数 | 10 |  |
| `ResizeReporterOptions` | 接口 | 17 |  |
| `createResizeReporter(options)` | 函数 | 24 | ResizeObserver 的回调节流：只把最后一次尺寸放进消息，不回读接收方布局。 |

### `src/states.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `EmptyKind` | 类型 | 1 |  |
| `ErrorLevel` | 类型 | 3 |  |
| `EmptyView` | 接口 | 5 |  |
| `ErrorView` | 接口 | 12 |  |
| `loadingLabel(elapsedMs)` | 函数 | 18 |  |
| `emptyState(kind, keyword)` | 函数 | 31 |  |
| `errorLayer(level, code, message)` | 函数 | 79 | 界面只显示错误码与一句人话，不显示堆栈（工程约定 02-11）。 |

### `src/theme-injection.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `InjectedTheme` | 类型 | 8 |  |
| `themeTokensFor(css, theme, packageId, overrides)` | 函数 | 52 | 宿主是令牌的唯一来源：把本主题包的值挑出来换成 --pa-* 交给插件。 overrides 是设置里「实时改设计」的原文，和宿主页面同一份换算，插件面板跟着一起变。 |
| `buildTokenStyle(css, theme, packageId, overrides)` | 函数 | 89 | 整份令牌只挂在 :root 上：插件不用先对上 data-theme 之类的属性，收到就生效。 |
| `ThemeReporterOptions` | 接口 | 101 |  |
| `createThemeReporter(options)` | 函数 | 108 | 切主题只发新消息，不重载 iframe；targetOrigin 永远显式写插件自己的 origin。 |

### `vite.config.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 6 |  |
