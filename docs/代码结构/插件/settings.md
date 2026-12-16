# settings

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/settings`（包名 `@feng/plugin-settings`）

settings 只把设置项的分组、schema 和深链声明给宿主。它不存设置值，不画控件；值由 `packages/store` 与宿主接口负责，设置页读 `/settings/declarations` 后自行渲染和搜索。

## 功能

出处：[docs/功能/settings.json](../../功能/settings.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 设置页搜索（搜索时只留命中的项和所在小节、别的收起，清空恢复全部）、别名定位、深链、已改筛选、坏值拦截与三级恢复默认（含快照还原） | 左栏必备组「设置」、命令面板「打开设置」、快捷键 Ctrl+, / Ctrl+F | `settings-skeleton.spec.ts`、`settings-restore.spec.ts`、`settings-bad.spec.ts`、`settings.spec.ts` | M-设置搜索与主题 |
| 设置自动备份策略：在设置页配置设置数据库的自动备份频率 | 设置页「备份」一节 | `shell-prefs-and-order.spec.ts` | 无 |
| 提示词模板管理：在设置页新增、编辑与删除自定义提示词模板 | 设置页「提示词模板」一节 | `chat-entries.spec.ts` | 无 |

## 要点

- 十四组声明：按使用频率声明成员、记忆、记忆同步、远程同步、技能同步、对话复查、会话、外观、阅读、通知、安全、通用、任务日记、知识十四组；组名用名词，不带「设置」后缀
- 别名与说明：每组至少一个别名（如「看不清」→阅读、「记性」→记忆），并有一句不超过 20 字的说明；搜索按别名和说明全文命中，不要求用户知道设置 id
- schema 生成：从 `SETTING_DEFINITIONS` 按组生成 JSON Schema，带 enum、最小值和最大值；由专门界面管的两项（`concurrency.marvis`、`theme.overrides`）由 `HIDDEN_KEYS` 挡在通用表单外
- 深链索引：每个可见设置项给 `#/settings/<id>`；另补 `feng`、`marvis` 的并发上限与休息，以及 `dispatch.feng.rules`，供搜索结果和错误提示直达字段
- 声明守卫：装载时用 `parseSettingsDeclarations`、`parseSettingsIndex` 校验，不合法就报错不启动，避免坏声明变成空白设置页
- 服务提供：`provides: ["declarations"]`，宿主拿到 `{ groups, index }`；成员组与实时改设计分别由设置页的专门界面读写 `派活配置.json` 和 `theme.overrides`，不进通用 schema
- 客户端入口：`client/index.mjs` 只占插件入口的位置，导出空的描述表；分组、说明和深链索引都以服务端声明为准，不写第二份
- 「安全」组的 `security.defaultPermissionTier`（新会话默认权限档，三档，默认工作区内修改）：下拉中文名直接用契约的 `PERMISSION_TIER_LABELS`，和会话里换档的叫法一致，设置表单不再自己写一份
- 新会话默认接谁（G3）：`sessions.defaultMember`（默认 `feng`）放在新的「会话」组，设置页画成成员单选：只列这台电脑上装好的成员（风排第一，带头像和名字，键盘左右键切换）；存的成员现在用不了（没装好或插件关了）就按风显示，并在名单读到后改存回 `feng`、提示一次原因，免得新会话落到装不上的成员。`butler.model` 的名字和说明改叫「主会话」，旧叫法「主助手」「管家」留在别名里照样搜得到
- 会话模式和问答卡（G8）：`chat.goalMaxRounds`（目标模式默认最多几轮，1–100，默认 20）、`questions.silentSkipSeconds`（问答卡多少秒没人答就跳过，0 表示一直等，最多 86400）都挪到「会话」组，不再藏在「高级」里；说明写的是到点会怎样，不重复名字
- 思考程度（`feng.thinkingLevel`）：取值和顺序就是 `THINKING_LEVELS`，中文名统一用契约的 `THINKING_LEVEL_LABELS`：自动、不思考、最少、少、中、多、很多、最多；存英文原值，认不出的按 `auto`（`normalizeThinkingLevel`）。「模型服务」组不走通用表单，下拉画在模型服务一节里主会话模型上方，搜「思考程度」「推理强度」能直达；分工规则里规则和成员的思考程度也改成同一套八档下拉（多一个「不指定」）。派给别的成员时同一套八档经成员注册表换成各家的写法（`memberThinkingValue`）
- 随手问、随手记快捷键在设置页按按键帽显示、点一下录键（`ShortcutInput`），存回去的值仍是 Electron 加速键写法，旧值照读；其余设置项的说明在名字的悬停提示里，不再挂一行灰字。
- 开着的设置页跟上别处改的值：外观面板拖「界面缩放」、另一个窗口或快捷键改了设置，后端推回新值时表单按项换成新值（`settings/form-sync.ts`），不然下次改别的项会把旧值整份写回去；表单自己改的值推回来算回声不写回，打字不被打断。搜不到时的三个建议词是设置页上看得到的名字（界面缩放、主题、免打扰），单测查它们还在

## 计划开发

- 成员组和实时改设计还在宿主界面里单独实现，尚未收进本插件的统一声明；新增设置项时要同步改契约定义、这里的 schema 和深链索引。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 设置 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `declarations` |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

无。

订阅的事件（`ctx.on`）：

无。

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CLIENT_DESCRIPTIONS` | 常量 | 3 |  |
| `default` | 默认导出 | 5 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SETTING_GROUPS` | 常量 | 8 | 分组按使用频率排；组名用名词，不带「设置」后缀。 |
| `SETTINGS_DECLARATIONS` | 常量 | 128 |  |
| `SETTINGS_INDEX` | 常量 | 137 | 深链只指向设置项 id；界面拿到 `#/settings/<id>` 后自行滚动定位。 |
| `SETTINGS_DECLARATIONS_VIEW` | 常量 | 148 |  |
| `default(_ctx, resources)` | 函数 | 153 |  |
