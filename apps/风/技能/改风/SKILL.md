---
name: 改风
description: 要改风自己时用：加功能、做插件、换颜色。先按有没有源码选路，再照这里写清的位置、写法和验法做，改完说清改了什么、验了什么。
---

# 改风

风能改自己，有两条路。先选路，再动手。

## 选路

- 任务卡写了 Feng 源码文件夹，或者要动程序里已有的东西（设置项、页面、成员、派活）：改源码。
- 没有源码，只是加一个小面板、换一套颜色：做数据文件夹里的插件或主题，放进去马上生效。

## 改源码

1. 只在任务给的工作副本里改，只改写范围里的文件。开工先读源码根的 `AGENTS.md`、`docs/代码结构/README.md`，要改哪块再读那块的 `README.md`。
2. 写完照 `AGENTS.md` 的开发规矩验：
   - 类型：`npx pnpm typecheck`
   - 代码和格式：`npx pnpm lint`
   - 改了样式：`npx pnpm lint:tokens`
   - 单测：`npx vitest run --config config/vitest.config.ts --coverage=false`
   - 端到端只跑受影响的几份：`npx playwright test --config config/playwright.config.ts <用例文件>`，跑之前先 `npx pnpm build`
3. 交的时候写清改了哪些文件、跑了哪些检查、各是什么结果，没跑的写原因。
4. 验收通过、并回主线以后，风自己排队出新版，用户在「设置 · 关于与更新」点一下换上；你不用自己出包。
5. 不碰：`发布`、`dist`、数据文件夹；不把本机路径、密钥、令牌写进源码。

## 做插件

放进数据文件夹的「设置\插件\<编号>\」。编号用小写字母、数字和横线，文件夹名和编号一样。照本技能文件夹里的 `插件模板` 复制一份改：

- `package.json` 里的 `fengApp`：`id` 是编号，`title` 是给人看的名字；`panels` 写面板放哪（`sidebar.panel` 左栏、`settings.section` 右栏、`chat.card` 对话末尾）和页面文件。
- `server/index.mjs`：默认导出 `apply(ctx, resources)`。只能用 Node 自带的模块和本文件夹里的文件，不能 import 风自己的包。定时器、文件、端口都走 `resources`（`resources.timer`、`resources.file`、`resources.net`），插件卸下时风会收回。
- `client/`：面板是一个独立的页面，跑在沙箱里：脚本放 `.js` 文件，HTML 里只写外链、不写内联脚本；拿不到网络和本地存储。模板里的 `main.js` 已接好和风的握手、主题颜色和高度，往后加自己的逻辑。

放好以后，风在设置的「插件」里列出来，用户打开开关才装上；装上后改了文件会自己重载，不用重启。装不上的，设置里会写原因（清单不对、编号撞了、入口加载失败）。

## 换颜色

放进数据文件夹的「设置\主题\<名字>.css」。照本技能文件夹里的 `主题模板.css` 改：

- 选择器必须带上自己的名字：`:root[data-theme-custom='<名字>'][data-theme='light']` 和 `…[data-theme='dark']` 各一份。
- 只写要改的颜色变量，没写的用用户选的那套主题的；浅色、深色分开写，同一个背景色放进深色会把字盖住。
- 不能用 `@import`，不能从网上拿图片和字体；文件 64 KB 以内。
- 正文和背景的对比度至少 4.5:1。

放好以后，用户在「设置 · 外观 · 自己的主题」里选；改了文件几秒内换上。

## 常用的颜色变量

| 变量 | 管什么 |
| --- | --- |
| `--c-canvas` | 整个窗口的底色 |
| `--c-surface`、`--c-surface-raised` | 面板、卡片、弹窗的底色 |
| `--c-fg`、`--c-fg-muted`、`--c-fg-subtle` | 正文、次要文字、更弱的文字 |
| `--c-accent`、`--c-accent-hover`、`--c-accent-soft` | 主按钮和强调色、悬停、浅底 |
| `--c-line`、`--c-line-subtle`、`--c-border` | 分隔线、细线、输入框边框 |
| `--c-danger`、`--c-success`、`--c-warning`、`--c-info` | 出错、成功、提醒、链接和焦点 |
