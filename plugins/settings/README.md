# 设置插件（settings）

settings 只把设置项的分组、schema 和深链声明给宿主。它不存设置值，不画控件；值由 `packages/store` 与宿主接口负责，设置页读 `/settings/declarations` 后自行渲染和搜索。

## 已实现

| 功能 | 现状与为什么 |
| --- | --- |
| 十三组声明 | 按使用频率声明成员、记忆、记忆同步、远程同步、技能同步、会话复盘、外观、阅读、通知、安全、通用、任务中心、知识十三组；组名用名词，不带「设置」后缀 |
| 别名与说明 | 每组至少一个别名（如「看不清」→阅读、「记性」→记忆），并有一句不超过 20 字的说明；搜索按别名和说明全文命中，不要求用户知道设置 id |
| schema 生成 | 从 `SETTING_DEFINITIONS` 按组生成 JSON Schema，带 enum、最小值和最大值；由专门界面管的两项（`concurrency.marvis`、`theme.overrides`）由 `HIDDEN_KEYS` 挡在通用表单外 |
| 深链索引 | 每个可见设置项给 `#/settings/<id>`；另补 `feng`、`marvis` 的并发上限与休息，以及 `dispatch.feng.rules`，供搜索结果和错误提示直达字段 |
| 声明守卫 | 装载时用 `parseSettingsDeclarations`、`parseSettingsIndex` 校验，不合法就报错不启动，避免坏声明变成空白设置页 |
| 服务提供 | `provides: ["declarations"]`，宿主拿到 `{ groups, index }`；成员组与实时改设计分别由设置页的专门界面读写 `派活配置.json` 和 `theme.overrides`，不进通用 schema |
| 客户端入口 | `client/index.mjs` 只占插件入口的位置，导出空的描述表；分组、说明和深链索引都以服务端声明为准，不写第二份 |

## 计划开发

- 成员组和实时改设计还在宿主界面里单独实现，尚未收进本插件的统一声明；新增设置项时要同步改契约定义、这里的 schema 和深链索引。
