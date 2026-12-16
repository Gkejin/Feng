# health

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/health`（包名 `@feng/plugin-health`）

按需检查应用、数据目录、Git、注册表中的已知成员和主会话的模型，逐行返回结论、修法与原始输出。

## 功能

出处：[docs/功能/health.json](../../功能/health.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 一键体检：检查各成员命令行装没装、登没登录、能不能用并给出修复指引，支持重新检查 | 设置页「体检」一节、顶栏健康状态 | `m13-health.spec.ts`、`o6d-first-run.spec.ts` | 无 |

## 要点

- 提供 `health:report` 服务、`health/command` 的 `runHealthCheck`，以及 `health/progress` 逐行进度和 `health/report` 最终报告。
- 只检查成员注册表名单中且 `HEALTH_TARGETS` 收录的成员；未收录或重复的 Git 成员会跳过。注册表通过事件提供名单，体检不直接读取其内部数据。
- 按 `PATH`、`PATHEXT` 和受控文件接口找可执行文件，不运行 `where`；命令执行统一经基座接口，超时 10 秒，Windows 脚本按 `cmd.exe` 方式处理。
- 成员检查安装、版本、登录和额度；目前只有 Codex 有登录查询，所有额度均标“查不了”。Claude、Codex 的版本命令标为未核实。
- Antigravity 命令行（agy）只查安装，不启动它，桌面版不在体检范围；风作为内置成员只判可用；Marvis 只查常见安装位置，不连 9222 端口，并尝试从安装目录名读取版本。
- Git 同时查 `PATH` 和 HKLM/HKCU 安装位置，识别“已装但不在 PATH”；应用和数据目录为必需项，数据目录通过临时文件探测读写能力。
- 每行按可得出结论的项目取最差状态，命令、路径和原始输出放在明细中；超时单独标记，不误报成未安装。
- 体检卡平时在设置页「体检」一块里看；顶栏只在体检没跑成、或有成员装了却登录失效出错时出现，没装的可选成员不算问题。体检卡和首次启动消息共用状态；外壳合并重复检测并保存最近一份，界面打开或重连时可补取。
- 每次体检（启动自动跑、手动重检、主会话里的风调用）都把报告写一份到插件自己的数据目录（`设置/插件数据/health`）：文件名带时刻，内容是各项结论和修法，令牌、密钥、邮箱样子的话写前统一隐去；只留最近 30 份，超出的按时间删最旧的。服务上的 `recentReports` 按时间倒序取最近几次（默认 5 份），给设置页显示「上次体检：几点、几项有问题」。
- 没装的成员那句和设置「成员」卡同一种说法：「这台电脑上没装 X，装好后才能干活」（走查 27，成员状态说法统一）

## 计划开发

- 接入可靠官方渠道可查的登录、额度和主会话的模型信息，逐步减少“查不了”。
- 核实 Claude、Codex 版本命令的官方依据。
- 增加可配置的定时复检；当前只自动跑启动体检和手动重检。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 体检 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `report` |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `member-registry/command`（`server/index.mjs:356`）：比体检先装好的注册表已经报过一次名单，这里再要一份；注册表后装好时会自己报。
- `health/report`（`server/index.mjs:361`）
- `HEALTH_PROGRESS_EVENT`（`server/index.mjs:369`）

订阅的事件（`ctx.on`）：

- `member-registry/state`（`server/index.mjs:352`）
- `health/command`（`server/index.mjs:426`）

## 文件

### `check.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HEALTH_SERVICE_NAME` | 常量 | 11 |  |
| `HEALTH_COMMAND_EVENT` | 常量 | 12 |  |
| `HEALTH_REPORT_EVENT` | 常量 | 13 |  |
| `HEALTH_PROGRESS_EVENT` | 常量 | 15 | 每查完一行广播一次，字段为 done/total/row；报告仍在全部查完后广播一次。 |
| `RUN_HEALTH_CHECK_OP` | 常量 | 16 |  |
| `VERSION_TIMEOUT_MS` | 常量 | 18 | 版本命令的等待上限：10 秒，超时按跑不通处理。 |
| `STATUS_OK` | 常量 | 20 |  |
| `STATUS_PROBLEM` | 常量 | 21 |  |
| `STATUS_UNKNOWN` | 常量 | 22 |  |
| `LEVEL_REQUIRED` | 常量 | 25 | 级别按规格 L56-103 与施工底稿 §4.1 定，放在后端，前端不再按 id 猜。 |
| `LEVEL_SUGGESTED` | 常量 | 26 |  |
| `LEVEL_OPTIONAL` | 常量 | 27 |  |
| `memberCommandsOf(members)` | 函数 | 128 | 取一批成员在体检表里的查询命令，去重后按传入先后排列；体检表没收录的成员跳过。预热等只探「这次要查的成员」命令的场合用它，不取整张表，名册里没有的成员不探。 |
| `MEMBER_COMMANDS` | 常量 | 149 | 成员体检表里全部成员的命令清单，去重后按表里的先后排列；不另写一份。要「这次要查的成员」的命令用 memberCommandsOf，不从这里取。 |
| `findExecutable({…})` | 函数 | 280 | 按 PATH 和 PATHEXT 自己拼路径找可执行文件，不运行 where。 |
| `parseRegQueryInstallPath(stdout)` | 函数 | 293 | 从 `reg query ... /v InstallPath` 的输出里取安装路径，读不到返回 null。 |
| `dataDirFailureSummary(error)` | 函数 | 529 | 文件系统错误只翻译成后果；原始 message 留给 checks[].detail 的原始输出。 |
| `runHealthCheck(dependencies)` | 函数 | 760 | 跑一遍体检。成员列表由调用方从成员注册表读来，体检只认收录了官方查询办法的成员，注册表里没有的不查；Git 不是成员，但工作副本靠它，单独查一项。 |

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 转出 | 2 | 从 ./ui/index.ts |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 68 |  |

### `data-dir.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createDataDirProbe(ctx, resources)` | 函数 | 11 |  |

### `exec.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `bindControlledFs(fs)` | 函数 | 18 | 供插件入口在 apply 时绑定：之后本模块的默认 fs 读取一律走它，不再碰内建 fs。 |
| `readEnvironmentFromProcess()` | 函数 | 27 | 只是读 PATH / PATHEXT，不读任何登录文件或配置。 |
| `fileExists(path, fs)` | 函数 | 39 | 判文件存在：敏感路径只读取自注入的 `fs.exists`。 |
| `resolveWindowsExecutable(command, env, isFile)` | 函数 | 94 | 把命令名换成磁盘上的真文件：裸名按 PATH × PATHEXT 找（`codex` → `...\codex.cmd`），带路径的按 PATHEXT 补扩展名；找不到原样返回，交给执行器照常报「没装」。 isFile 可以是同步或异步判定，保留原有 PATH 匹配行为。 |
| `planWindowsCommand(argv, options)` | 函数 | 139 | 纯函数：算出真正要交给执行器的命令形态。找到的是 .cmd/.bat 就走 `cmd.exe /d /s /c "<路径>" <参数>`，参数按 quoteCommandPart 加引号。最外层那对引号是 /s 的硬要求（cmd 去掉首尾引号后才是真命令行），少了会报「'C:\Program' 不是内部或外部命令」——真机实测过。 |
| `createProcessExecutor(options)` | 函数 | 158 | 执行器：不经过 shell（.cmd/.bat 例外，按 planWindowsCommand 套 cmd.exe），超时到点终止，超时与退出码都如实回报。只在体检被调用时执行命令，且不追加任何写操作参数。真机走基座 exec.run；只有测试显式传 spawn 时保留旧适配，不在本模块顶层导入子进程模块。 |
| `compareVersionNames(left, right)` | 函数 | 238 | 版本号文件夹名比较：按数字段比，1.10.0 排在 1.2.0 后面（不按字符串比）。 |
| `readDirectoryNames(path, options)` | 函数 | 252 | 列目录里的子文件夹名；目录不存在或读不了都当空。 |
| `marvisInstallCandidates(env, options)` | 函数 | 293 | Marvis 本体装在哪：`%ProgramFiles%\Tencent\Marvis\Application\<版本号>\Marvis.exe` （真机核实位置，版本号是 Application 下的子文件夹名，`PROGRAMFILES(X86)` 也试一遍）。版本号从大到小排，调用方取第一个存在的那份就是最新版本。 |
| `createMarvisFinder(dependencies)` | 函数 | 316 | 找 Marvis.exe：只看 `Application\<版本号>\Marvis.exe`，按版本号从大到小取第一个存在的。只看文件，不跑 tasklist、不连 9222 端口，也不碰 Marvis 本体。 |
| `createHealthDependencies(overrides)` | 函数 | 357 | 组装体检用的整套真机依赖。插件入口传 fs/exe 时走基座受控接口；单测仍可只传 executor/readEnvironment/isFile/findMarvis 等假件，不跑真实命令。 |

### `reports.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `REPORT_FILE_PREFIX` | 常量 | 12 |  |
| `REPORT_FILE_SUFFIX` | 常量 | 13 |  |
| `KEEP_REPORT_COUNT` | 常量 | 15 | 磁盘上最多留几份；超出的按时间删最旧的。 |
| `DEFAULT_RECENT_REPORT_LIMIT` | 常量 | 17 | 服务读法默认取几份。 |
| `REDACTED` | 常量 | 19 | 脱敏后留下的占位话术。 |
| `reportFileName(checkedAt, duplicate)` | 函数 | 34 | 文件名里的时刻，本地时间；同一毫秒跑两次时用 duplicate 加序号，不覆盖上一份。 |
| `reportTimeOf(name)` | 函数 | 58 | 从报告文件名取回时刻；不是报告文件名返回 null。 |
| `formatTimeText(checkedAt)` | 函数 | 74 | 给人看的时刻：2026-12-12 23:23:03。 |
| `redactText(value)` | 函数 | 112 | 一句话里的令牌、密钥、邮箱换成占位话术；其余原样保留。 |
| `redactValue(value)` | 函数 | 122 | 递归脱敏：报告里的每个字符串都过一遍，结构原样保留。 |
| `reportDocument(report)` | 函数 | 165 | 落盘的那份内容：各项结论和修法、出问题的行单列一份，方便直接翻文件。 |
| `saveHealthReport({…})` | 函数 | 267 | 写一份报告：文件名带时刻，写完只留最近 keep 份。没有插件数据目录或受控文件口时如实返回 saved:false，不假装写过；写盘失败也不抛，交给调用方照常交报告。 |
| `summarizeSavedReport(document, file)` | 函数 | 317 | 一份报告的摘要：给设置页「上次体检：几点、几项有问题」用，也带出出问题的行。 |
| `readRecentReports({…})` | 函数 | 345 | 取最近几次报告，按时间倒序；没有插件数据目录、文件坏了都跳过，不让读法炸。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `prewarmCommands(members)` | 函数 | 79 | 预热要探的命令：这次体检要查的成员（成员名册里的）在体检表里的命令，外加 Git。 Git 不是成员、表里没有，单独补上；成员命令按名册取，名册里没有的成员（Qoder、CodeBuddy、DSH 已从名册拿掉）照旧不找，名册里加新成员不会再漏。 |
| `failedPluginRows(status)` | 函数 | 85 | 纯函数：只认 status.failures 里的编号、原因、时间，坏数据不会让体检炸。 |
| `pluginStatusRows(status)` | 函数 | 99 | 没装上的插件排在最前面；失败时间进原文，修法只给一般性提示。 |
| `prewarmInstallDirectories(fs, env, members)` | 函数 | 116 | 预热安装目录列表和 PATH 候选文件，让同步的 PATH 解析、Marvis 版本比较保持原行为。 |
| `default(ctx, resources)` | 函数 | 339 |  |
